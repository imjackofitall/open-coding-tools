// The generic `invariants` module: every requirement the kitchen states, whether a test relies on it,
// and whether Bend 2 proves its laws. It reads `invariants.py --json` (the CLI envelope) through one
// allowlisted command, and shows what needs a test first. From makersketch's Invariants tab.
// See README.md.
//
// Requirement: INV-1 What owes a test is counted first and loud
// The module SHALL count requirements by status, and those proved, before it lists them, and MUST put
// requirements that name no test, are not linked to their test, or whose proof fails first and drawn loud.
// The tile's number SHALL be the requirements that name no test.
// Scenario: WHEN the check reports every status THEN the counts come first, and missing and unmarked rows lead the list.
// Relied on: INV-1 counts every status, puts what owes a test first, and the tile counts those missing a test
//
// Requirement: INV-3 A failed check shows as failed, never as no requirements
// Output that is not the envelope, or an envelope with no requirements list, MUST show as Missing
// with the check's own error and fix, never as an empty list.
// Scenario: WHEN invariants.py prints no JSON or exits 2 THEN the page names the command and why.
// Relied on: INV-3 a check that prints no envelope or no requirements shows as failed, naming the command
import { ShieldCheck } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Ran } from "../../core/contract";
import { defineModule } from "../../core/contract";
import type { Point } from "../../core/history";

export type Status = "ok" | "missing" | "unmarked" | "planned" | "stated";
/** One law a Bend 2 proof file states, and whether it was proved. */
export type Proof = { file: string; law: string; result: "proved" | "failed" | "unknown" };
export type Requirement = { id: string; name: string; file: string; line: number; status: Status; tests: string[]; proved: Proof[] };

export type Invariants =
  | { ok: true; requirements: Requirement[]; counts: Record<Status | "proved", number>; trend: Point[] }
  | { ok: false; pending: boolean; file: string; why: string };

/** Each status in the order the page counts and sorts them: what owes a test first. */
export const STATUSES: Status[] = ["missing", "unmarked", "planned", "ok", "stated"];

/** Proved: it has a proof, and Bend 2 proved every law in it. */
export const proved = (r: Requirement) => r.proved.length > 0 && r.proved.every((p) => p.result === "proved");
const failing = (r: Requirement) => r.proved.some((p) => p.result === "failed");

/** Needs the chef: names no test, has a test it does not link, or its proof fails. */
export const loud = (r: Requirement) => r.status === "missing" || r.status === "unmarked" || failing(r);

export type InvariantsAdapter = {
  /** The check, run from the repo root. It must print the CLI envelope with `data.requirements`. */
  argv?: readonly string[];
};

/** Where `jstack sync` puts jstack's tools in a kitchen: `kitchen/`. */
export const ARGV = ["python3", "kitchen/invariants/invariants.py", "--json"] as const;

const ids = new Intl.Collator(undefined, { numeric: true });
const str = (v: unknown): v is string => typeof v === "string";
/** A JSON object's fields, or an empty record for anything else. */
const fields = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** One requirement from the envelope, or null when it is not in the seam's shape. */
function requirement(v: unknown): Requirement | null {
  const x = fields(v);
  const status = STATUSES.find((s) => s === x.status);
  if (!str(x.id) || !str(x.name) || !str(x.file) || !status) return null;
  const tests: string[] = [];
  for (const t of Array.isArray(x.tests) ? x.tests : []) {
    const name = str(t) ? t : fields(t).name;
    if (!str(name)) return null;
    tests.push(name);
  }
  const proofs: Proof[] = [];
  for (const p of Array.isArray(x.proved) ? x.proved : []) {
    const { file, law, result } = fields(p);
    if (!str(file) || !str(law) || (result !== "proved" && result !== "failed" && result !== "unknown")) return null;
    proofs.push({ file, law, result });
  }
  return { id: x.id, name: x.name, file: x.file, line: Number.isInteger(x.line) ? Number(x.line) : 0, status, tests, proved: proofs };
}

/** The check's output to the section. invariants.py exits 1 when something owes a test; its output is
 *  still the data. No JSON, or no requirements list, is a failure that names the command. Pure. */
export function read(r: Ran, command: string, trend: Point[] = []): Invariants {
  if (!r.done) return { ok: false, pending: true, file: command, why: "Reading the requirements…" };
  const failed = (why: string): Invariants => ({ ok: false, pending: false, file: command, why });
  let env: Record<string, unknown>;
  try {
    env = fields(JSON.parse(r.stdout));
  } catch {
    return failed(`printed no JSON (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 200) || "no output"}`);
  }
  const list = fields(env.data).requirements;
  if (!Array.isArray(list)) {
    const e = fields(Array.isArray(env.errors) ? env.errors[0] : null);
    return failed(str(e.message) ? `${e.message}${str(e.fix) ? ` Fix: ${e.fix}` : ""}` : `exited ${r.code} with no requirements list.`);
  }
  const requirements: Requirement[] = [];
  for (const [n, x] of list.entries()) {
    const q = requirement(x);
    const id = fields(x).id;
    if (!q) return failed(`requirement ${n + 1} (${str(id) ? id : "no id"}) is not in the shape the display reads.`);
    requirements.push(q);
  }
  const rank = (q: Requirement) => (loud(q) ? 0 : 10) + STATUSES.indexOf(q.status);
  requirements.sort((a, b) => rank(a) - rank(b) || ids.compare(a.id, b.id));
  const counts = Object.fromEntries([...STATUSES, "proved"].map((s) => [s, 0])) as Record<Status | "proved", number>;
  for (const q of requirements) {
    counts[q.status]++;
    if (proved(q)) counts.proved++;
  }
  return { ok: true, requirements, counts, trend };
}

export function invariants({ argv = ARGV }: InvariantsAdapter = {}) {
  const command = argv.join(" ");
  // invariants.py reads every source file, so it runs at most once a minute.
  const commands: Record<string, CommandSpec> = { invariants: { argv, ttl: 60_000 } };
  const module = defineModule({
    id: "invariants",
    title: "Invariants",
    icon: ShieldCheck,
    summary: "Every requirement the kitchen states, the test that relies on it and its proof, with what owes a test first.",
    sources: { check: { kind: "command" as const, name: "invariants" }, history: { kind: "history" as const, keys: ["invariants.missing"], days: 30 } },
    tick: 15_000,
    // derive runs on the server only, so the browser build leaves `read` out of the page's JS.
    derive:
      typeof window === "undefined"
        ? (s): Invariants => read(s.check, command, s.history["invariants.missing"] ?? [])
        : () => {
            throw new Error("invariants: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? s.requirements.filter(loud).length || null : s.pending ? null : "failed"),
    tile: (s) =>
      s.ok
        ? {
            label: "Missing a test",
            value: s.counts.missing,
            tone: s.requirements.some(failing) ? "bad" : s.requirements.some(loud) ? "warn" : "ok",
            metric: { value: s.counts.missing, unit: `of ${s.requirements.length}`, trend: s.trend, good: "down" },
          }
        : { label: "Missing a test", value: s.pending ? "…" : "failed", tone: s.pending ? "run" : "bad" },
    record: (s): Record<string, number> =>
      s.ok ? { "invariants.missing": s.counts.missing, "invariants.unmarked": s.counts.unmarked, "invariants.proved": s.counts.proved } : {},
    text: (s) =>
      s.ok
        ? s.requirements.map((r) => [r.status, r.id, r.name, `${r.file}:${r.line}`, r.tests[0] ?? ""])
        : [[s.pending ? "reading" : "failed", s.file, s.why]],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
