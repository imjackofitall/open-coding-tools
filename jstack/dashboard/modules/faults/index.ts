// The generic `faults` module: the sous chef's fault log ([paths.shared] faults in kitchen.config), one TSV row
// per fault, grouped by cause. Each cause shows how many faults it caused and the kitchen change that removed it,
// causes no change has removed yet first. See README.md.
//
// Requirement: FAULTS-1 Faults group by cause, with the change that removed each
// The module SHALL group every fault by its cause, give each cause its count, its faults and every kitchen change
// its rows name, and SHALL put causes with a fault no change names first, then by count. A row without every
// column, an id or a cause MUST show as a problem naming the file and line, never be dropped in silence.
// Scenario: WHEN two faults share a cause and one names a change THEN the cause counts 2, 1 still open, and names that change.
// Relied on: FAULTS-1 groups faults by cause with each cause's count and change, open causes first
//
// Requirement: FAULTS-2 A fault log that cannot be read shows as missing, never as no faults
// No faults in kitchen.config's [paths.shared], a path outside the repo, a missing file or one without the fault
// log header MUST show as Missing, naming kitchen.config or the file and why.
// Relied on: FAULTS-2 a fault log it cannot read shows as missing, naming the file
//
// Requirement: FAULTS-3 Each fault reads as plainly as the rest of its row
// The page SHALL draw each fault's id as a plain cell, never in the column-header style, and SHALL draw "none
// yet" strong for a fault no change names.
// Scenario: WHEN a cause has faults THEN each id reads as a cell beside its date and source.
// Relied on: FAULTS-3 draws each id as a plain cell and a fault no change names strong
//
// Requirement: FAULTS-4 The fault log is checked data
// Every fault's source MUST be one of SOURCES and its cause one of CAUSES, a short list, so faults that share a
// cause show as sharing it, and a trail row MUST name each fault by its id. `check` reads a kitchen's log against
// every row of its trail folder, both as kitchen.config's [paths.shared] names them.
// Scenario: WHEN a fault's source is "self", its cause is one of its own, or no trail row names it THEN each is a problem naming its line.
// Relied on: FAULTS-4 a source or cause off its list, or a fault no trail row names, is a problem naming its line
// Relied on: FAULTS-4 a kitchen's fault log is checked against every trail row, both found through kitchen.config
import { Bug } from "lucide-react";
import { lazy } from "react";
import type { SharedPaths } from "../../core/config";
import type { Read, SourceSpec } from "../../core/contract";
import { defineModule } from "../../core/contract";

/** The fault log's columns. `change`: the kitchen change that removed the cause, empty until one does. */
export const COLUMNS = ["id", "date", "source", "cause", "station", "fault", "change"] as const;
export type Fault = Record<(typeof COLUMNS)[number], string> & { line: number };
/** `open`: its faults no change names yet. `changes`: each change its faults name, once, in id order. */
export type Cause = { cause: string; faults: Fault[]; open: number; changes: string[] };
export type Problem = { file: string; why: string };

export type Faults = { ok: true; file: string; causes: Cause[]; problems: Problem[] } | { ok: false; file: string; why: string };

const HEADER = COLUMNS.join("\t");
const ids = new Intl.Collator(undefined, { numeric: true });

/** Who found a fault: the chef, a lane, a review that found it again, or the coordinator itself. */
export const SOURCES = ["chef", "lane", "rediscovered", "coordinator"];

/** The causes a fault is filed under, each with what it means. Few, so that faults sharing a cause show: on
 *  1 December 35 faults carried 27 causes, and the shared ones were hidden. */
export const CAUSES: Record<string, string> = {
  "built-before-research": "built before reading what already exists",
  "guessed-the-chef": "acted on a guess about what the chef wants instead of his words",
  "claimed-before-reading": "said a state (passed, landed, pushed) before a command showed it",
  "two-on-one-thing": "two actors on one file, checkout or station",
  "cook-unseen": "a cook's state (idle, stuck, retired, spending) went unseen",
  "rule-only-in-prose": "a rule lived in a plan, a doc or a skill line, not in code or a test",
  "check-missed-it": "a check or lane passed what it should have failed",
  "done-by-hand": "a step done by hand instead of by the script that does it",
  "cost-the-chef-attention": "took the chef's attention he had not offered: a prompt, a question, a reminder",
};

/** Each way the log breaks its rules: a source or cause off its list, or a fault no trail row names. `trail` is
 *  every trail row's text; a row names a fault by its id as a word. Pure. */
export function check(log: Extract<Faults, { ok: true }>, trail: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  for (const f of log.causes.flatMap((c) => c.faults).sort((a, b) => a.line - b.line)) {
    const where = `${log.file}:${f.line}`;
    if (!SOURCES.includes(f.source)) problems.push({ file: where, why: `${f.id}: source "${f.source}" is not one of ${SOURCES.join(", ")}` });
    if (!Object.hasOwn(CAUSES, f.cause)) problems.push({ file: where, why: `${f.id}: cause "${f.cause}" is not one of ${Object.keys(CAUSES).join(", ")}` });
    const named = new RegExp(`(?<![\\w-])${f.id.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`);
    if (!trail.some((row) => named.test(row))) problems.push({ file: where, why: `${f.id}: no trail row names it` });
  }
  return problems;
}

/** The fault log's text to causes. Pure. */
export function read(log: Read<string>): Faults {
  if (!log.ok) return log;
  const lines = log.value.split("\n");
  if (lines[0] !== HEADER) return { ok: false, file: log.file, why: `has no fault log header (${COLUMNS.join(", ")})` };
  const problems: Problem[] = [];
  const by = new Map<string, Fault[]>();
  for (const [n, text] of lines.entries()) {
    if (n === 0 || !text) continue;
    const cells = text.split("\t");
    const where = `${log.file}:${n + 1}`;
    if (cells.length !== COLUMNS.length) {
      problems.push({ file: where, why: `has ${cells.length} columns, not ${COLUMNS.length}` });
      continue;
    }
    const [id, date, source, cause, station, fault, change] = cells as [string, string, string, string, string, string, string];
    if (!id || !cause) {
      problems.push({ file: where, why: "needs an id and a cause" });
      continue;
    }
    const faults = by.get(cause) ?? [];
    by.set(cause, faults);
    const wording = fault.match(/^"((?:[^"]|"")*)"$/)?.[1];
    faults.push({ id, date, source, cause, station, fault: wording === undefined ? fault : wording.replaceAll('""', '"'), change, line: n + 1 });
  }
  const causes = [...by].map(([cause, faults]): Cause => {
    faults.sort((a, b) => ids.compare(a.id, b.id));
    return { cause, faults, open: faults.filter((f) => !f.change).length, changes: [...new Set(faults.map((f) => f.change).filter(Boolean))] };
  });
  causes.sort((a, b) => Number(!a.open) - Number(!b.open) || b.faults.length - a.faults.length || ids.compare(a.cause, b.cause));
  return { ok: true, file: log.file, causes, problems };
}

/** The log's path from [paths.shared], or why there is none to read. */
function logFile(paths: Read<SharedPaths>): { path: string } | { why: string } {
  if (!paths.ok) return { why: paths.why };
  const given = paths.value.faults;
  if (given === undefined) return { why: "names no fault log in [paths.shared] (faults)" };
  if (!/^[\w.][\w./-]*$/.test(given) || given.split("/").includes("..")) return { why: `[paths.shared] faults must be a file inside the repo, not "${given}"` };
  return { path: given };
}

/** Causes with a fault no change names yet. */
const standing = (s: Extract<Faults, { ok: true }>) => s.causes.filter((c) => c.open).length;

/** The module, reading the file kitchen.config's [paths.shared] names as `faults`. */
export function faults(paths: Read<SharedPaths>) {
  const at = logFile(paths);
  const sources: Record<string, SourceSpec> = "path" in at ? { log: { kind: "text", path: at.path } } : {};
  return defineModule({
    id: "faults",
    title: "Faults",
    icon: Bug,
    summary: "The sous chef's fault log grouped by cause: how often each cause struck, and the kitchen change that removed it.",
    sources,
    tick: 5_000,
    // derive runs on the server only, so the browser build leaves `read` out of the page's JS.
    derive:
      typeof window === "undefined"
        ? (s): Faults => read("path" in at ? (s.log as Read<string>) : { ok: false, file: paths.file, why: at.why })
        : () => {
            throw new Error("faults: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? standing(s) || null : "missing"),
    tile: (s) =>
      s.ok
        ? { label: "Causes not removed", value: standing(s), tone: standing(s) ? "warn" : "ok" }
        : { label: "Causes not removed", value: "missing", tone: "bad" },
    text: (s) =>
      s.ok
        ? [
            ...s.problems.map((p) => ["missing", p.file, p.why]),
            ...s.causes.map((c) => [c.cause, `${c.faults.length} faults`, c.open ? `${c.open} open` : "removed", c.changes.join("; ")]),
          ]
        : [["missing", s.file, s.why]],
    View: lazy(() => import("./view")),
  });
}
