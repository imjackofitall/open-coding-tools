// The generic `trail` module: the decision trail. One TSV per order under the kitchen's trail folder
// ([paths.shared] trail in kitchen.config), one row per decision, as jstack/trail/trail.ts writes it. Shown
// grouped by order, newest first, each result as written. One allowlisted command reads every file: find runs
// grep on them, never a shell, and grep's --null puts a NUL after each file name. See README.md.
//
// Requirement: TRAILS-1 Every decision shows, grouped by order, newest first
// The module SHALL show every row of every .tsv under the trail folder, grouped by the order its file names: the
// order with the newest decision first, and each order's rows newest first (at the same second, the later line
// first), each with its result as written. A file without the trail
// header, with or without the slice and operation columns, or a row with neither the six older fields, all seven
// nor all eight, MUST show as a problem naming the file and line, never be dropped in silence.
// Scenario: WHEN two orders' files hold rows THEN the order with the newer row comes first, and its rows newest first.
// Scenario: WHEN a file has no trail header THEN it shows as a problem naming it.
// Relied on: TRAILS-1 shows every row grouped by order, newest first, and names a file or row it cannot read
//
// Requirement: TRAILS-2 A trail that cannot be read shows as missing, never as no decisions
// No trail in kitchen.config's [paths.shared], a trail path outside the repo, or a folder find cannot read MUST
// show as Missing, naming kitchen.config or the folder and why.
// Scenario: WHEN [paths.shared] names no trail THEN the page says kitchen.config names none.
// Relied on: TRAILS-2 a trail it cannot read shows as missing, naming the file
//
// Requirement: TRAILS-3 A decision reads as written
// The page SHALL draw ISSUES and BLOCKED strong, explain untasted, and show a row's slice or card code beside
// its decision. It SHALL show the time on one line in the reader's local zone, naming the zone, and show a tab
// or line break in a value as one, not as a space.
// Scenario: WHEN a BLOCKED row's evidence holds a tab THEN BLOCKED is strong and the tab shows.
// Scenario: WHEN a row names slice S1 THEN S1 shows as a label beside its decision, and a row without one shows none.
// Scenario: WHEN the reader is in Sydney THEN a row at 10:00 UTC on 1 Nov shows 21:00 AEDT.
// Relied on: TRAILS-3 draws ISSUES and BLOCKED strong and keeps a value's tabs and line breaks
//
// Requirement: TRAILS-4 An order whose newest decision is BLOCKED waits on the chef
// An order whose newest decision is BLOCKED SHALL count on the module's badge, beside the files and rows it cannot
// read, and the page SHALL say first which orders are blocked; with none, it SHALL say nothing here waits.
// Scenario: WHEN second-order's newest row is BLOCKED THEN the badge is 1 and the page names its decision.
// Relied on: TRAILS-4 an order blocked at its newest decision waits on the chef
import { ScrollText } from "lucide-react";
import { lazy } from "react";
import { cardsCommand, readDeck } from "../../core/cards";
import type { SharedPaths } from "../../core/config";
import type { CommandSpec, Ran, Read, SourceSpec } from "../../core/contract";
import { defineModule } from "../../core/contract";

/** A trail file's columns, as jstack/trail/trail.ts writes them. `slice` came last, so a file or row from before it
 *  has the other six: such a row's slice is "". The page does not show the eighth and ninth, `operation` and
 *  `request`, which came after: jstack's broker writes both for Chiperus's rows. */
export const FIELDS = ["ts", "phase", "decision", "why", "evidence", "result", "slice"] as const;
type CardLabel = { id: string; title: string };
export type Row = Record<(typeof FIELDS)[number], string> & { line: number; card?: CardLabel };
export type Order = { order: string; file: string; rows: Row[] };
export type Problem = { file: string; why: string };

export type Trail =
  | { ok: true; dir: string; orders: Order[]; problems: Problem[] }
  | { ok: false; pending: boolean; file: string; why: string };

/** The orders whose newest decision is BLOCKED: each waits on a human to unblock it. Pure. */
export const blocked = (s: Extract<Trail, { ok: true }>) => s.orders.filter((o) => o.rows[0]?.result === "BLOCKED");

const HEADERS = [[...FIELDS, "operation", "request"].join("\t"), [...FIELDS, "operation"].join("\t"), FIELDS.join("\t"), FIELDS.slice(0, -1).join("\t")];
const UNESC: Record<string, string> = { "\\": "\\", t: "\t", n: "\n", r: "\r" };
const names = new Intl.Collator(undefined, { numeric: true });
/** ms since the epoch; a ts that does not parse sorts oldest. */
const time = (ts: string | undefined) => Date.parse(ts ?? "") || -Infinity;
/** Newer first; at the same second, the later line. */
const newest = (a: Row, b: Row) => time(b.ts) - time(a.ts) || b.line - a.line;

function cardFor(cards: ReadonlyMap<string, CardLabel>, slice: string, decision: string) {
  const named = cards.get(slice);
  if (named) return named;
  for (const [id] of decision.matchAll(/\b[A-Z][A-Z0-9]*-?[1-9]\d*\b/g)) {
    const mentioned = cards.get(id);
    if (mentioned) return mentioned;
  }
}

/** The trail from the command's output, `<file>\0<line>` per line. Pure. */
export function read(dir: string, r: Ran, cards?: ReadonlyMap<string, CardLabel>): Trail {
  if (!r.done) return { ok: false, pending: true, file: `${dir}/`, why: `Reading ${dir}/…` };
  const err = r.stderr.trim().split("\n")[0] ?? "";
  // grep exits 1 when every file was empty: no lines is not a failure.
  if (r.code !== 0 && !r.stdout && err) return { ok: false, pending: false, file: `${dir}/`, why: err };
  const problems: Problem[] = err ? [{ file: `${dir}/`, why: err }] : [];

  const files = new Map<string, string[]>();
  for (const out of r.stdout.split("\n")) {
    const at = out.indexOf("\0");
    if (at < 0) continue;
    const file = out.slice(0, at);
    const lines = files.get(file) ?? [];
    files.set(file, lines);
    lines.push(out.slice(at + 1));
  }

  const orders: Order[] = [];
  for (const [file, lines] of files) {
    if (!HEADERS.includes(lines[0] ?? "")) {
      problems.push({ file, why: `has no trail header (${FIELDS.join(", ")}, operation, request, or the first six to eight)` });
      continue;
    }
    const rows: Row[] = [];
    for (const [n, text] of lines.entries()) {
      if (n === 0 || !text) continue;
      const cells = text.split("\t");
      if (cells.length < FIELDS.length - 1 || cells.length > FIELDS.length + 2) {
        problems.push({ file: `${file}:${n + 1}`, why: `has ${cells.length} fields, not ${FIELDS.length - 1} to ${FIELDS.length + 2}` });
        continue;
      }
      const [ts, phase, decision, why, evidence, result, slice = ""] = cells.map((v) => v.replace(/\\(.?)/gs, (_, c: string) => UNESC[c] ?? `\\${c}`)) as [string, string, string, string, string, string, string?];
      const card = cards && cardFor(cards, slice, decision);
      rows.push({ ts, phase, decision, why, evidence, result, slice, line: n + 1, ...(card && { card }) });
    }
    orders.push({ order: file.slice(dir.length + 1).replace(/\.tsv$/, ""), file, rows: rows.sort(newest) });
  }
  orders.sort((a, b) => time(b.rows[0]?.ts) - time(a.rows[0]?.ts) || names.compare(a.order, b.order));
  problems.sort((a, b) => names.compare(a.file, b.file));
  return { ok: true, dir, orders, problems };
}

/** The trail folder from [paths.shared], or why there is none to read. Refuses anything find could take as an
 *  option, or that leaves the repo. */
function folder(paths: Read<SharedPaths>): { dir: string } | { why: string } {
  if (!paths.ok) return { why: paths.why };
  const given = paths.value.trail;
  if (given === undefined) return { why: "names no trail folder in [paths.shared]" };
  const dir = given.replace(/\/+$/, "");
  if (!/^[\w.][\w./-]*$/.test(dir) || dir.split("/").includes("..")) return { why: `[paths.shared] trail must be a folder inside the repo, not "${given}"` };
  return { dir };
}

/** `plans` is the Board's cards folder. Pass null when only the recorded decisions are needed. */
export function trail(paths: Read<SharedPaths>, plans: string | null = ".plans") {
  const at = folder(paths);
  const commands: Record<string, CommandSpec> =
    "dir" in at ? { trail: { argv: ["find", at.dir, "-type", "f", "-name", "*.tsv", "-exec", "grep", "-H", "--null", "", "{}", "+"], ttl: 5_000 } } : {};
  const sources: Record<string, SourceSpec> = "dir" in at ? { trail: { kind: "command", name: "trail" } } : {};
  if ("dir" in at && plans !== null) {
    commands.cards = cardsCommand(plans);
    sources.cards = { kind: "command", name: "cards" };
  }
  const module = defineModule({
    id: "trail",
    title: "Trail",
    icon: ScrollText,
    summary: "Every decision the kitchen made, grouped by order, newest first: what was decided, why, on what evidence, and how it went.",
    sources,
    tick: 5_000,
    // derive runs on the server only, so the browser build leaves `read` out of the page's JS.
    derive:
      typeof window === "undefined"
        ? (s): Trail => {
            if (!("dir" in at)) return { ok: false, pending: false, file: paths.file, why: at.why };
            const log = s.trail as Ran;
            const deck = log.done && plans !== null && readDeck(s.cards as Ran, plans);
            if (!deck || !deck.ok || !deck.cards.length) return read(at.dir, log);
            const cards = new Map<string, CardLabel>();
            for (const { id, title } of deck.cards) {
              const card = { id, title };
              cards.set(id, card);
              cards.set(id.replace("-", ""), card);
            }
            return read(at.dir, log, cards);
          }
        : () => {
            throw new Error("trail: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? s.problems.length + blocked(s).length || null : s.pending ? null : "missing"),
    tile: (s) =>
      s.ok
        ? { label: "Decisions", value: s.orders.reduce((n, o) => n + o.rows.length, 0), tone: s.problems.length || blocked(s).length ? "warn" : "ok" }
        : { label: "Decisions", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
    text: (s) =>
      s.ok
        ? [...s.problems.map((p) => ["missing", p.file, p.why]), ...s.orders.flatMap((o) => o.rows.map((r) => [o.order, r.ts, r.phase, r.result, r.decision]))]
        : [[s.pending ? "reading" : "missing", s.file, s.why]],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
