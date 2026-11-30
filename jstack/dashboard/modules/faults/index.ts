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
    faults.push({ id, date, source, cause, station, fault, change, line: n + 1 });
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
