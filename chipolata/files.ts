import { createHash } from "node:crypto";
import type { DirectoryListing, ProjectRule, SourceSearch } from "./host.ts";
import { Refusal, type Excerpt } from "./refusal.ts";
import { lintTypeScript, type TypeScriptIssue } from "./typescript-lint.ts";

const anchor = (line: string) => createHash("sha256").update(line).digest("hex").slice(0, 4).toUpperCase();
const splitLines = (text: string) => text.match(/[^\n]*\n|[^\n]+/g) ?? [];
const maxLineBytes = 2048;
const pageBytes = 16 * 1024;

type View = { tag: number; snapshot: string; shown: Set<number> };
type InspectedFile = { view: View; lines: string[] };

export type EditPlan = Readonly<{
  path: string;
  snapshot: string | null;
  first: number;
  before: string;
  removed: string;
  after: string;
  eol: string;
  finalNewline: boolean;
}>;

export type FileChange = Readonly<{ removed: string; added: string; diagnostics?: readonly TypeScriptIssue[] }>;

type EditOptions = { insert?: boolean; firstHash?: string; lastHash?: string };
type RangeChange = EditOptions & { first: number; last: number; lines: readonly string[] };

export interface FileViews {
  rulesFor(path: string | undefined, seen: ReadonlySet<string>): ProjectRule[];
  list(path?: string): DirectoryListing;
  search(query: string, path?: string): { matches: Excerpt[]; truncated: boolean };
  readText(path: string): string;
  read(path: string, first?: number, last?: number): Excerpt;
  readRanges(path: string, ranges: readonly { first: number; last: number }[]): Excerpt;
  expose(page: Excerpt): void;
  prepare(path: string, tag: number, first: number, last: number, options?: EditOptions): EditPlan;
  create(path: string): EditPlan;
  createExact(path: string, text: string): FileChange;
  preview(plan: EditPlan, lines: readonly string[]): FileChange;
  preflight(plan: EditPlan, lines: readonly string[]): void;
  apply(plan: EditPlan, lines: readonly string[]): FileChange;
  editRanges(path: string, tag: number, ranges: readonly RangeChange[]): FileChange & { excerpts: Excerpt[] };
}

export function fileViews(host: {
  rulesFor: FileViews["rulesFor"];
  list: FileViews["list"];
  search(query: string, path?: string): SourceSearch;
  read(path: string): { text: string; snapshot: string };
  preflightWrite(path: string, text: string, snapshot: string): void;
  write(path: string, text: string, snapshot: string | null): void;
}): FileViews {
  const views = new Map<string, View>();
  const pages = new WeakSet<Excerpt>();
  let tag = 0;

  function viewFor(path: string, snapshot: string): View {
    let view = views.get(path);
    if (view?.snapshot !== snapshot) {
      view = { tag: ++tag, snapshot, shown: new Set() };
      views.set(path, view);
    }
    return view;
  }

  function inspect(path: string): InspectedFile {
    const { text, snapshot } = host.read(path);
    return { view: viewFor(path, snapshot), lines: splitLines(text) };
  }

  function issue(path: string, view: View, total: number, lines: Excerpt["lines"]): Excerpt {
    const page = { path, tag: view.tag, total, lines };
    pages.add(page);
    return page;
  }

  function excerptLines(lines: InspectedFile["lines"], first: number, end: number, budget: number, visible: Excerpt["lines"]): number {
    for (let line = first; line <= end; line++) {
      const text = lines[line - 1]!;
      if (text.length > maxLineBytes || Buffer.byteLength(text) > maxLineBytes) continue;
      const cost = Buffer.byteLength(JSON.stringify(text)) + 48;
      if (cost > budget) break;
      budget -= cost;
      visible.push({ line, anchor: anchor(text), text });
    }
    return budget;
  }

  function excerpt(path: string, file: InspectedFile, first = 1, last = Infinity, budget = pageBytes): Excerpt {
    const { view, lines } = file;
    const end = Math.min(first + 39, last, lines.length);
    if (lines.length && (!Number.isInteger(first) || first < 1 || first > end))
      throw new Refusal("range-invalid", `${path}#${view.tag} has ${lines.length} lines`, "Choose a range inside the file.");
    const visible: Excerpt["lines"] = [];
    excerptLines(lines, first, end, budget, visible);
    return issue(path, view, lines.length, visible);
  }

  function recovery(path: string, file: InspectedFile, first: number): Excerpt {
    return excerpt(path, file, Math.min(Math.max(Number.isSafeInteger(first) ? first : 1, 1), Math.max(file.lines.length, 1)));
  }

  function expose(page: Excerpt): void {
    const view = views.get(page.path);
    if (pages.delete(page) && view?.tag === page.tag)
      for (const { line } of page.lines) view.shown.add(line);
  }

  function readRanges(path: string, ranges: readonly { first: number; last: number }[]): Excerpt {
    const { view, lines } = inspect(path);
    const invalid = () => new Refusal("range-invalid", `${path}#${view.tag} has ${lines.length} lines`, "Choose 2–4 sorted, disjoint ranges inside the file, totaling at most 40 lines.");
    if (ranges.length < 2 || ranges.length > 4) throw invalid();
    let previous = 0;
    let count = 0;
    for (const { first, last } of ranges) {
      if (!Number.isInteger(first) || !Number.isInteger(last) || first <= previous || last < first || last > lines.length)
        throw invalid();
      count += last - first + 1;
      previous = last;
    }
    if (count > 40) throw invalid();

    const visible: Excerpt["lines"] = [];
    let budget = pageBytes;
    for (const { first, last } of ranges)
      budget = excerptLines(lines, first, last, budget, visible);
    return issue(path, view, lines.length, visible);
  }
  function read(path: string, first?: number, last?: number): Excerpt {
    const page = excerpt(path, inspect(path), first, last);
    if (page.total && !page.lines.length)
      throw new Refusal("line-too-large", "No complete lines in the requested page fit the display limit.", "Choose a different range.");
    return page;
  }

  function validate(path: string, file: InspectedFile, expected: number, first: number, last: number,
    { insert, firstHash, lastHash }: EditOptions) {
    const { view, lines } = file;
    if (view.tag !== expected)
      throw new Refusal("stale-snapshot", `Snapshot #${expected} is no longer current. Nothing written.`,
        `Review #${view.tag} and use that tag if the edit still applies.`, recovery(path, file, first));
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < (insert ? 0 : 1) ||
        last < first || last > lines.length || (insert && last !== first) || (first === 0 && (firstHash || lastHash)))
      throw new Refusal("range-invalid", `Invalid range for ${path}#${view.tag} (${lines.length} lines)`, "Select a displayed range inside the file.");
    for (let n = Math.max(1, first); n <= last; n++) {
      if (!view.shown.has(n)) {
        const evidence = excerpt(path, file, n, last);
        throw new Refusal("anchors-unseen", `Line ${n} was not displayed for #${view.tag}. Nothing written.`,
          evidence.lines.length ? "Review the returned lines, then retry the same edit." : "This line is too long to show. Choose a smaller change that does not replace it.",
          evidence.lines.length ? evidence : undefined);
      }
    }
    for (const [n, hash] of [[first, firstHash], [last, lastHash]] as const) {
      if (hash && anchor(lines[n - 1]!) !== hash.toUpperCase())
        throw new Refusal("anchor-mismatch", `Line ${n} does not match the supplied anchor. Nothing written.`,
          "Use the current anchor below.", excerpt(path, file, n, n));
    }
  }

  function prepare(path: string, expected: number, first: number, last: number,
    options: EditOptions = {}): EditPlan {
    const file = inspect(path);
    validate(path, file, expected, first, last, options);
    const { view, lines } = file;
    const { insert } = options;
    const sample = lines[Math.max(0, first - 1)] ?? "";
    return {
      path, snapshot: view.snapshot, first,
      before: lines.slice(0, insert ? first : first - 1).join(""),
      removed: insert ? "" : lines.slice(first - 1, last).join(""),
      after: lines.slice(insert ? first : last).join(""),
      eol: sample.endsWith("\r\n") ? "\r\n" : "\n",
      finalNewline: lines.at(-1)?.endsWith("\n") ?? true,
    };
  }

  function create(path: string): EditPlan {
    return { path, snapshot: null, first: 1, before: "", removed: "", after: "", eol: "\n", finalNewline: true };
  }

  function save(path: string, text: string, snapshot: string | null, first: number) {
    try {
      host.write(path, text, snapshot);
    } catch (e) {
      if (!(e instanceof Refusal) || e.code !== "stale-snapshot") throw e;
      const file = inspect(path);
      throw new Refusal("stale-snapshot", "File changed while you edited. Nothing written.",
        `Review #${file.view.tag} and start a new edit.`, recovery(path, file, first));
    }
  }

  function compose({ before, removed, after, eol, finalNewline }: EditPlan, lines: readonly string[]) {
    const added = lines.length ? `${lines.join(eol)}${after || finalNewline ? eol : ""}` : "";
    const separator = before && added && !before.endsWith("\n") ? eol : "";
    return { text: before + separator + added + after, removed, added };
  }

  function preview(plan: EditPlan, lines: readonly string[]): FileChange {
    const { removed, added } = compose(plan, lines);
    return { removed, added };
  }

  function preflight(plan: EditPlan, lines: readonly string[]): void {
    if (plan.snapshot !== null) host.preflightWrite(plan.path, compose(plan, lines).text, plan.snapshot);
  }

  function apply(plan: EditPlan, lines: readonly string[]): FileChange {
    const { path, snapshot, first } = plan;
    const { text, removed, added } = compose(plan, lines);
    save(path, text, snapshot, first);
    return { removed, added, diagnostics: lintTypeScript(path, text) };
  }

  function editRanges(path: string, expected: number, ranges: readonly RangeChange[]) {
    if (!ranges.length || ranges.length > 40)
      throw new Refusal("range-invalid", "Supply between 1 and 40 changes.", "Choose non-overlapping ranges in the current snapshot.");
    const file = inspect(path);
    const changes = ranges.map(range => {
      validate(path, file, expected, range.first, range.last, range);
      if (range.lines.some(line => /[\r\n]|\p{Surrogate}/u.test(line)))
        throw new Refusal("range-invalid", "Replacement lines must be valid Unicode without line endings.", "Pass each replacement line separately.");
      return { start: range.insert ? range.first : range.first - 1, end: range.last, lines: range.lines };
    }).sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < changes.length; i++) {
      const previous = changes[i - 1]!;
      const current = changes[i]!;
      if (current.start < previous.end || (current.start === previous.start && current.end === previous.end))
        throw new Refusal("range-invalid", "Changes overlap on the current snapshot. Nothing written.", "Choose non-overlapping ranges.");
    }

    const original = file.lines;
    const bom = original[0]?.startsWith("\uFEFF") ? "\uFEFF" : "";
    if (bom) original[0] = original[0]!.slice(1);
    const finalNewline = original.at(-1)?.endsWith("\n") ?? true;
    const defaultEnding = original.find(line => line.endsWith("\n"))?.endsWith("\r\n") ? "\r\n" : "\n";
    const next: string[] = [];
    const removed: string[] = [];
    const added: string[] = [];
    const affected: { first: number; last: number }[] = [];
    let cursor = 0;
    let lastAddedAt = 0;
    for (const change of changes) {
      while (cursor < change.start) next.push(original[cursor++]!);
      for (; cursor < change.end; cursor++) removed.push(original[cursor]!);
      const sample = change.start === change.end && change.start > 0 ? original[change.start - 1] : original[change.start];
      const eol = sample?.endsWith("\n") ? (sample.endsWith("\r\n") ? "\r\n" : "\n") : defaultEnding;
      const first = next.length + 1;
      if (change.lines.length && next.length && !next.at(-1)!.endsWith("\n")) next[next.length - 1] += eol;
      for (const line of change.lines) {
        const replacement = line + eol;
        next.push(replacement);
        added.push(replacement);
        lastAddedAt = next.length;
      }
      affected.push({ first, last: Math.max(first, next.length) });
    }
    while (cursor < original.length) next.push(original[cursor++]!);
    let text = next.join("");
    if (!finalNewline) {
      text = text.replace(/\r?\n$/, "");
      if (added.length && lastAddedAt === next.length) added[added.length - 1] = added.at(-1)!.replace(/\r?\n$/, "");
    }
    text = bom + text;
    const diagnostics = lintTypeScript(path, text);
    const freshLines = splitLines(text);
    const freshSnapshot = createHash("sha256").update(text).digest("hex");
    save(path, text, file.view.snapshot, ranges[0]!.first);
    const fresh = { view: viewFor(path, freshSnapshot), lines: freshLines };
    const excerpts: Excerpt[] = [];
    let budget = pageBytes;
    for (const { first, last } of affected) {
      const start = Math.min(first, Math.max(1, freshLines.length));
      const page = excerpt(path, fresh, start, last, budget);
      budget -= Buffer.byteLength(JSON.stringify(page));
      excerpts.push(page);
      if (budget <= 0 || !freshLines.length) break;
    }
    return { removed: removed.join(""), added: added.join(""), diagnostics, excerpts };
  }

  return {
    rulesFor: host.rulesFor, list: host.list, read, readRanges, expose, prepare, create, preview, preflight, apply, editRanges,
    readText(path) {
      return host.read(path).text;
    },
    search(query, path) {
      const { matches, truncated } = host.search(query, path);
      return { truncated, matches: matches.map(({ path, snapshot, total, lines }) =>
        issue(path, viewFor(path, snapshot), total, lines.map(({ line, text }) => ({ line, anchor: anchor(text), text })))) };
    },
    createExact(path, text) {
      host.write(path, text, null);
      return { removed: "", added: text, diagnostics: lintTypeScript(path, text) };
    },
  };
}
