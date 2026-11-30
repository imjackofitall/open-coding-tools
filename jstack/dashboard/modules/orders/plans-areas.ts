// The plans adapter for the `.plans/<area>/` shape, as plugin-studio-private uses it:
//   <dir>/<area>/README.md        frontmatter title, prefix, status; a "Next" list
//   <dir>/<area>/plans/*.md       frontmatter id, title, status, updated
//   <dir>/<area>/issues.md        a table with Id, Issue and State columns
// Two allowlisted commands read the files: find runs grep on them, never a shell. grep's --null
// puts a NUL after each file name, so a name with a colon or space still splits cleanly.
// Plans are read to their first PLAN_LINES lines only: the board needs their frontmatter, not their body.
import { parse as parseYaml } from "yaml";
import type { Ran } from "../../core/contract";
import type { Area, Board, Item, PlansAdapter, Problem } from "./index";

export type AreasOptions = {
  /** The plans folder, relative to the repo root, e.g. ".plans". */
  dir: string;
  /** A plan status or issue state that waits on the chef. Default: a Gate state. */
  waiting?: RegExp;
};

const PLAN_LINES = 30;
const PARKED = /^(deferred|parked|done|archived)$/i;
const BLOCKED = /^blocked\b/i;

const sources = {
  areas: { kind: "command", name: "orders-areas" },
  plans: { kind: "command", name: "orders-plans" },
} as const;

export default function plansAreas({ dir: given, waiting = /^gate\b/i }: AreasOptions): PlansAdapter<typeof sources> {
  const dir = given.replace(/\/+$/, "");
  // The folder is find's first argument: refuse anything find could take as an option, or that leaves the repo.
  if (!dir || dir.startsWith("-") || dir.startsWith("/") || dir.split("/").includes("..")) throw new Error(`orders: plans dir "${given}" must be a path inside the repo`);
  const grep = ["-exec", "grep", "-H", "--null"];
  return {
    sources,
    commands: {
      "orders-areas": { argv: ["find", dir, "-mindepth", "2", "-maxdepth", "2", "-type", "f", "(", "-name", "README.md", "-o", "-name", "issues.md", ")", ...grep, "", "{}", "+"], ttl: 5_000 },
      "orders-plans": { argv: ["find", dir, "-mindepth", "3", "-maxdepth", "3", "-type", "f", "-path", "*/plans/*.md", ...grep, "-m", String(PLAN_LINES), "", "{}", "+"], ttl: 5_000 },
    },
    // `read` runs only in derive, on the server. The browser build reads `typeof window` as "object", so
    // the parser below is left out of the page's initial JS (as app/browser-yaml.ts leaves out yaml).
    read:
      typeof window === "undefined"
        ? ({ areas, plans }) => board(dir, waiting, areas, plans)
        : () => {
            throw new Error("orders: plans are read on the server only: a derive ran in the browser");
          },
  };
}

/** The board from the two commands' output. Pure. */
export function board(dir: string, waiting: RegExp, areasRan: Ran, plansRan: Ran): Board {
  const problems: Problem[] = [];
  const texts: Map<string, string[]>[] = [];
  for (const r of [areasRan, plansRan]) {
    if (!r.done) return { ok: false, pending: true, file: `${dir}/`, why: `Reading ${dir}/…` };
    const err = r.stderr.trim().split("\n")[0] ?? "";
    // grep exits 1 when every file was empty: no lines is not a failure.
    if (r.code !== 0 && !r.stdout && err) return { ok: false, pending: false, file: `${dir}/`, why: err };
    if (err) problems.push({ file: `${dir}/`, why: err });
    texts.push(files(r.stdout, dir));
  }
  const [top, planFiles] = texts as [Map<string, string[]>, Map<string, string[]>];

  const areas = new Map<string, Area>();
  const area = (id: string) => {
    let a = areas.get(id);
    if (!a) areas.set(id, (a = { id, title: id, prefix: "", status: "", parked: false, file: `${dir}/${id}/README.md`, next: null, items: [] }));
    return a;
  };

  for (const [rel, lines] of top) {
    const [id, name] = rel.split("/") as [string, string];
    const a = area(id);
    const file = `${dir}/${rel}`;
    if (name === "issues.md") {
      a.items.push(...issues(lines, file, id, waiting));
      continue;
    }
    const fm = frontmatter(lines);
    if (typeof fm === "string") {
      problems.push({ file, why: fm });
      continue;
    }
    a.title = str(fm.title) || id;
    a.prefix = str(fm.prefix);
    a.status = str(fm.status).toLowerCase();
    a.parked = PARKED.test(a.status);
    a.next = next(lines);
    if (!a.prefix || !a.status) problems.push({ file, why: `the front matter has no ${!a.prefix ? "prefix" : "status"}` });
  }

  for (const [rel, lines] of planFiles) {
    const [id, folder, name] = rel.split("/") as [string, string, string];
    if (folder !== "plans") continue;
    const file = `${dir}/${rel}`;
    const fm = frontmatter(lines);
    if (typeof fm === "string") {
      problems.push({ file, why: fm });
      continue;
    }
    const status = str(fm.status).toLowerCase();
    if (!status) problems.push({ file, why: "the front matter has no status" });
    if (status === "done") continue;
    area(id).items.push({
      id: str(fm.id) || (/^[A-Z]+\d+/.exec(name)?.[0] ?? name),
      title: str(fm.title) || name.replace(/\.md$/, ""),
      kind: "plan",
      status: status || "unknown",
      area: id,
      file,
      needs: waiting.test(status) ? "chef" : BLOCKED.test(status) ? "blocked" : null,
      ...(str(fm.updated) ? { updated: str(fm.updated) } : {}),
    });
  }

  for (const a of areas.values()) if (!top.has(`${a.id}/README.md`)) problems.push({ file: a.file, why: "missing" });
  return { ok: true, areas: [...areas.values()], problems };
}

/** grep -H --null output by file, relative to `dir`: each line is `path\0text`. */
function files(stdout: string, dir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of stdout.split("\n")) {
    const at = line.indexOf("\0");
    if (at < 0) continue;
    const rel = line.slice(0, at).slice(dir.length + 1);
    const lines = out.get(rel) ?? [];
    lines.push(line.slice(at + 1).replace(/\r$/, ""));
    out.set(rel, lines);
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

/** The frontmatter as a map, or why it cannot be read. */
function frontmatter(lines: string[]): Record<string, unknown> | string {
  if (lines[0]?.trim() !== "---") return "has no frontmatter";
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return `the front matter is not closed in the ${lines.length} lines read`;
  try {
    const v: unknown = parseYaml(lines.slice(1, end).join("\n"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : "the front matter is not a list of fields";
  } catch (e) {
    return `the front matter does not parse: ${(e as Error).message.split("\n")[0]}`;
  }
}

/** The first list item under a "Next" heading. */
function next(lines: string[]): string | null {
  const at = lines.findIndex((l) => /^#{1,6}\s+next\s*$/i.test(l));
  if (at < 0) return null;
  for (const l of lines.slice(at + 1)) {
    if (/^#/.test(l)) break;
    const m = /^\s*(?:[-*]|\d+\.)\s+(.+)/.exec(l);
    if (m) return m[1]!.trim();
  }
  return null;
}

const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());

/** Rows of the issues table: the first table whose header has Id and State columns. */
function issues(lines: string[], file: string, area: string, waiting: RegExp): Item[] {
  const out: Item[] = [];
  let cols: { id: number; title: number; state: number } | null = null;
  for (const line of lines) {
    if (!line.trimStart().startsWith("|")) {
      if (cols) break;
      continue;
    }
    const row = cells(line);
    if (!cols) {
      const h = row.map((c) => c.toLowerCase());
      if (h.includes("id") && h.includes("state")) cols = { id: h.indexOf("id"), title: h.findIndex((c) => c === "issue" || c === "title"), state: h.indexOf("state") };
      continue;
    }
    if (row.every((c) => /^:?-+:?$/.test(c))) continue;
    const state = row[cols.state] ?? "";
    const status = /^[\w-]+/.exec(state)?.[0].toLowerCase() ?? "unknown";
    out.push({
      id: row[cols.id] ?? "",
      title: row[cols.title] ?? "",
      kind: "issue",
      status,
      ...(state.toLowerCase() !== status ? { note: state } : {}),
      area,
      file,
      needs: waiting.test(state) ? "chef" : BLOCKED.test(state) ? "blocked" : null,
    });
  }
  return out;
}
