#!/usr/bin/env node
// Opens one cook in its own station, wired to the kitchen: the station, the canvas frame, the cook's command and
// its name, in one step instead of a launch line typed by hand. A station is a separate copy of the repo, so every
// path the cook's tools write to points back at the main checkout. Run with --help for the whole story.
//
// plan() and the readers are pure; main() is the only part that touches git, the station or nodeterm.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { station } from "../cli/jstack.ts";
import { q } from "../cli/quote.ts";
import { areaName, type Call, nextSlot, nodeterm, parseList, SHIM, tidy } from "./canvas.ts";
import { EVENTS, mainRoot, NODES, ORCH, overlaps, SENT, stationChanges } from "./kitchen.ts";
import { sharedPaths } from "./measure.ts";

const STATIONS = ".stations";
// Where each order keeps its records: the briefs as sent and the checks, beside its plan in plans/<order>-order.md.
const ORDERS = "work/orders";
// A slice's or an order's name: it becomes a folder, a branch and a file name.
const NAME = /^[A-Za-z0-9][\w.-]*$/;
// jstack's own folder, or kitchen/ in a kitchen: where worker.md and craft.md sit beside executive-chef/.
const PARTS = path.basename(fileURLToPath(new URL("..", import.meta.url)));
// A launch line typed into a pane is cut at the terminal's line limit (1024 bytes on macOS), dropping the brief.
const LINE = 1024;
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));

const USAGE = `usage: node jstack/executive-chef/open-cook.ts <slice> --brief <file> --check <file> --area "<frame title>" --title "<plain words>" [--order <order>] [--holder <cook>] [--cost N] [--dry-run]`;
export const HELP = `${USAGE}

Opens one cook in its own station, wired to the kitchen:
  0. reads the files the brief owns, from its \`Owns: <paths>\` line, and refuses when another station has changed
     one (committed ahead of main, or uncommitted), naming the station and the files. No such line: a warning.
     A brief whose job is to merge a station says so with \`Merges: slice/<X>\`: X's files are its to take.
  1. station new <slice> --holder <cook>: a worktree at .stations/<slice> on slice/<slice>, leased to the cook.
  2. writes the brief with the standard footer to ${SENT}/<slice>.md: read worker.md and craft.md first, keep
     the to-do list current, commit in the station and never push, write anything for the executive chef under
     $COOK_ORCH, finish when the check passes. Copies that brief and the check into the order's records,
     ${ORDERS}/<order>/briefs/<slice>.md and checks/<slice>.<ext>, for the executive chef to commit.
  3. finds the top-level canvas frame titled <area>, or makes one around the new cook at the top level, never
     inside the executive chef's frame. <area> is two or three plain words, 20 characters at most.
  4. opens a nodeterm terminal in that frame, in the station, running kitchen.config's [team] cook with that brief.
  5. names the terminal <title>, records its node in ${NODES}/<slice>.json (integrate closes it from there),
     then snaps the canvas to its layout (jstack canvas tidy): the executive chef top left at the size the chef
     gave it, the chef's view to its right, the areas in one row below both, 48 px apart, their windows 1028 by
     1100 and 24 px apart.
     Framing, naming and tidying each run whatever the one before did; any that failed are named at the end.

The station is a separate copy, so the cook's environment points back at the main checkout:
  COOK_SLICE   <slice>
  COOK_CHECK   cd <station> && bash <main checkout>/<check>
  COOK_ORCH    <main checkout>/${ORCH}: verdicts and reports for the executive chef, kept when the station goes
  COOK_EVENTS  <main checkout>/${EVENTS}
  COOK_TODOS   <main checkout>/<kitchen.config [paths.shared] todos>

The check runs from the station's root: COOK_CHECK changes into the station first, so a check's relative paths
(git diff, jstack/test.sh, ...) test the cook's work, wherever the cook's session happens to be. The check file
itself is read from the main checkout, so the cook can't change the bar it is held to.

--brief and --check are relative to the main checkout's root, wherever you run this.
  --holder   the cook's lease name, as its brief gives it (default: the slice). A reclaimed station needs a new one.
  --order    the order whose records keep the brief and check (default: the one <order>-order.md in plans/; with
             none or several there, a warning, and nothing kept).
  --cost     the cook's spending cap, in place of the cook command's --max-cost.
  --dry-run  print each step and the cook's command, after the ownership check; make nothing, open nothing and
             never call nodeterm.

Run it in a nodeterm agent node, from the main checkout or any of its stations.`;

/** kitchen.config's [team] cook: the command that starts a cook. */
export function teamCook(text: string): string {
  let team = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      team = /^\[\s*team\s*\]\s*(#.*)?$/.test(line);
      continue;
    }
    const m = team && /^cook\s*=\s*"([^"\\]*)"\s*(#.*)?$/.exec(line);
    if (m) return m[1];
  }
  throw new Error('kitchen.config: [team] has no cook = "<command>" line');
}

export type Want = { root: string; slice: string; brief: string; check: string; cook: string; todos: string; cost?: number };
export type Plan = { station: string; env: [string, string][]; cmd: string; sent: string };

/** The lines every cook's brief ends with, so the coordinator never has to remember them. */
export function footer(check: string): string {
  return `
---

Every cook, every slice:

- Read ${PARTS}/worker.md and ${PARTS}/craft.md first.
- Keep your to-do list current with the todo tool.
- Commit in your station and do not push: the coordinator lands your work on main.
- Write anything for the executive chef (verdicts, reports) under $COOK_ORCH, not in your station, which is removed when you finish.
- You finish when your check passes: \`bash -c "$COOK_CHECK"\` runs ${check} from your station's root.
`;
}

/** The brief as the cook gets it: the coordinator's words, then the footer. */
export const sentBrief = (brief: string, check: string) => `${brief.trimEnd()}\n${footer(check)}`;

/** The paths a brief owns, from its `Owns:` lines: comma separated up to the line's first full stop, a note in
 *  brackets dropped (`Owns: jstack/cli/jstack.ts (the verbs), .omp/. Tests...`). Null when the brief names none. */
export function owns(brief: string): string[] | null {
  const lines = [...brief.matchAll(/^\s*Owns:\s*(.*)$/gm)].map((m) => m[1]);
  if (!lines.length) return null;
  return lines
    .flatMap((l) => l.replace(/\([^)]*\)/g, "").split(/\.(?:\s|$)/)[0].split(","))
    .map((p) => p.trim().replace(/`/g, "").split(/\s+/)[0])
    .filter(Boolean);
}

/** The stations a brief merges, from its `Merges: slice/<X>` lines: their changes are the brief's to take. */
export function merges(brief: string): string[] {
  return [...brief.matchAll(/^\s*Merges:\s*(.*)$/gm)].flatMap((m) => [...m[1].matchAll(/\bslice\/([A-Za-z0-9](?:[\w.-]*[\w-])?)/g)].map((x) => x[1]));
}

/** The first station, other than those in `mine`, that has changed a file in `owned`, with those files; null if none. */
export function clash<S extends { slice: string }>(owned: string[], mine: string[], stations: S[], changed: (s: S) => string[]) {
  for (const s of stations) {
    if (mine.includes(s.slice)) continue;
    const files = overlaps(owned, changed(s));
    if (files.length) return { slice: s.slice, files };
  }
  return null;
}

/** The station and the line that starts the cook in it. `root` is the main checkout; every other path is
 *  relative to it, and comes out absolute. */
export function plan(w: Want): Plan {
  if (!NAME.test(w.slice)) throw new Error(`${w.slice} is not a slice name: letters, digits, '.', '_' and '-'`);
  const at = (p: string) => path.resolve(w.root, p);
  const dir = path.join(w.root, STATIONS, w.slice);
  const env: [string, string][] = [
    ["COOK_SLICE", w.slice],
    ["COOK_CHECK", `cd ${q(dir)} && bash ${q(at(w.check))}`],
    ["COOK_ORCH", at(ORCH)],
    ["COOK_EVENTS", at(EVENTS)],
    ["COOK_TODOS", at(w.todos)],
  ];
  const cap = /--max-cost\s+\S+/;
  const cook = w.cost === undefined ? w.cook : cap.test(w.cook) ? w.cook.replace(cap, `--max-cost ${w.cost}`) : `${w.cook} --max-cost ${w.cost}`;
  const sent = at(path.join(SENT, `${w.slice}.md`));
  const cmd = `exec env ${env.map(([k, v]) => `${k}=${q(v)}`).join(" ")} ${cook} ${q(`@${sent}`)}`;
  const bytes = Buffer.byteLength(cmd);
  if (bytes > LINE) throw new Error(`the cook's launch line is ${bytes} bytes, over the terminal's ${LINE}: move the kitchen to a shorter path`);
  return { station: dir, env, cmd, sent };
}

/** The kitchen's active orders, from the names of the files in plans/: each `<order>-order.md`. */
export const activeOrders = (names: string[]) => names.flatMap((n) => /^(.+)-order\.md$/.exec(n)?.[1] ?? []).sort();

/** Copies the brief as sent and the check into the order's records in the main checkout `root`, where the
 *  executive chef commits them. Writes only; returns the two files, relative to `root`. */
export function keepWithOrder(root: string, order: string, slice: string, sent: string, check: string): string[] {
  const files: [string, string | Buffer][] = [
    [path.join(ORDERS, order, "briefs", `${slice}.md`), sent],
    [path.join(ORDERS, order, "checks", `${slice}${path.extname(check)}`), fs.readFileSync(path.resolve(root, check))],
  ];
  for (const [rel, body] of files) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return files.map(([rel]) => rel);
}

/** The first terminal or frame id in a nodeterm reply: `opened 1 terminal(s): term-…`, `grouped 1 node(s) into group-…`. */
export const nodeId = (reply: string) => /\bterm-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;
export const groupId = (reply: string) => /\bgroup-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;

/** Steps 3 and 5 once the terminal is open: a new area frame at the end of the row when the area has none, the
 *  name, the tidy. Each runs whatever the one before did; returns the frame and the failures, in order. */
export function settle(run: (c: Call) => string, node: string, frame: string | null, area: string, title: string) {
  const failed: string[] = [];
  const step = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      failed.push((e as Error).message);
    }
  };
  if (!frame)
    step(() => {
      // A terminal opens beside its opener, which may be inside the executive chef's frame: take it out first. One
      // already at the top level stays put: nodeterm refuses a move that moves nothing.
      if (parseList(run(["list", "--geometry=on"])).find((n) => n.id === node)?.parent) run(["move", `--nodes=${node}`, "--group=top"]);
      frame = groupId(run(["group", `--nodes=${node}`, `--label=${area}`]));
      // At the end of the area row, so tidy keeps the row's order and puts the new area last.
      if (frame) run(nextSlot(parseList(run(["list", "--geometry=on"])), frame));
    });
  step(() => run(["rename", `--node=${node}`, `--title=${title}`]));
  step(() => tidy(run));
  return { frame, failed };
}

// --- the shell -------------------------------------------------------------------------------------------

const shim = (args: string[]) => `sh ${q(SHIM)} ${args.map(q).join(" ")}`;

type Args = { slice: string; brief: string; check: string; area: string; title: string; order?: string; holder: string; cost?: number; dryRun: boolean };

/** The command line, checked; null for --help. Whatever it throws is an argument error, the only kind that
 *  prints the usage: a failure after the arguments are good, even after the cook opened, prints only itself. */
function args(argv: string[]): Args | null {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      brief: { type: "string" },
      check: { type: "string" },
      area: { type: "string" },
      title: { type: "string" },
      holder: { type: "string" },
      order: { type: "string" },
      cost: { type: "string" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) return null;
  const [slice, ...extra] = positionals;
  const missing = [...(slice ? [] : ["<slice>"]), ...(["brief", "check", "area", "title"] as const).filter((k) => !v[k]).map((k) => `--${k}`)];
  if (missing.length || extra.length) throw new Error(missing.length ? `missing ${missing.join(", ")}` : `unexpected ${extra.join(" ")}`);
  const cost = v.cost === undefined ? undefined : Number(v.cost);
  if (cost !== undefined && !(cost > 0)) throw new Error(`--cost must be a number above 0, got ${v.cost}`);
  if (v.order !== undefined && !NAME.test(v.order)) throw new Error(`--order ${v.order} is not an order name: letters, digits, '.', '_' and '-'`);
  const { brief, check, title } = v as Record<"brief" | "check" | "title", string>;
  return { slice, brief, check, area: areaName(v.area as string), title, order: v.order, holder: v.holder ?? slice, cost, dryRun: !!v["dry-run"] };
}

function run({ slice, brief, check, area, title, order, holder, cost, dryRun }: Args): number {
  const root = mainRoot(process.cwd());
  const config = fs.readFileSync(path.join(root, "kitchen.config"), "utf8");
  const todos = sharedPaths(config).todos;
  if (!todos) throw new Error('kitchen.config: [paths.shared] has no todos = "<folder>"');
  for (const f of [brief, check]) if (!fs.statSync(path.resolve(root, f), { throwIfNoEntry: false })?.isFile()) throw new Error(`${f} is not a file in ${root}`);
  const text = fs.readFileSync(path.resolve(root, brief), "utf8");
  const owned = owns(text);
  if (!owned) console.error(`open-cook: warning: ${brief} has no "Owns: <paths>" line, so no other station's changes are checked against it`);
  const merged = merges(text);
  const stations = owned ? (station("list", { cwd: root }).data?.stations ?? []) : [];
  const hit = owned && clash(owned, [slice, ...merged], stations, (s: { slice: string; path: string; head: string }) => stationChanges(root, path.join(root, s.path), s.head));
  if (hit) throw new Error(`station ${hit.slice} has changed ${hit.files.join(", ")}, which ${brief} owns: land or finish ${hit.slice} first, or give this slice other files (a brief that merges it says so: Merges: slice/${hit.slice})`);
  const p = plan({ root, slice, brief, check, cook: teamCook(config), todos, cost });
  const plans = path.join(root, "plans");
  const orders = order ? [order] : activeOrders(fs.existsSync(plans) ? fs.readdirSync(plans) : []);
  const kept = orders.length === 1 ? orders[0] : null;
  if (!kept) console.error(`open-cook: warning: no --order, and plans/ has ${orders.length ? `several orders (${orders.join(", ")})` : "no <order>-order.md"}, so the brief and check are kept in no order's records`);
  const requestId = `cook-${slice}-${randomBytes(4).toString("hex")}`;
  const open = (frame: string | null) => [
    "open-terminal",
    `--cwd=${p.station}`,
    `--cmd=${p.cmd}`,
    ...(frame ? [`--group=${frame}`] : []),
    `--request-id=${requestId}`,
    "--run-now", // last: an older shim takes the token after a flag as its value
  ];

  if (dryRun) {
    console.log(`dry run: nothing made, nothing opened
0. owns     ${owned ? `${owned.join(", ")}: no other station has changed them${merged.length ? ` (but ${merged.join(", ")}, which it merges)` : ""}` : "(none named)"}
1. station  node ${q(path.relative(root, JSTACK))} station new ${q(slice)} --holder ${q(holder)}
            at ${p.station}
2. brief    ${path.relative(root, p.sent)}: ${brief}, then the footer every cook gets:${footer(check).replace(/\n(?=.)/g, "\n            ")}
   order    ${kept ? `${ORDERS}/${kept}/briefs/${slice}.md and checks/${slice}${path.extname(check)}` : "(none: kept in no order's records)"}
3. frame    the top-level frame titled ${JSON.stringify(area)}, or a new one made around the cook at the top level
4. open     ${shim(open("<frame>"))}
5. name     ${shim(["rename", "--node=<node>", `--title=${title}`])}, recorded in ${NODES}/${slice}.json
6. layout   jstack canvas tidy
the cook, in ${p.station}:
  ${p.cmd}`);
    return 0;
  }

  const made = station("new", { slice, holder, cwd: root });
  for (const e of made.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
  if (!made.data) return made.exit;
  fs.mkdirSync(path.dirname(p.sent), { recursive: true });
  const sent = sentBrief(text, check);
  fs.writeFileSync(p.sent, sent);
  const records = kept ? keepWithOrder(root, kept, slice, sent, check) : [];
  const frame = parseList(nodeterm(["list", "--geometry=on"])).find((n) => n.kind === "group" && !n.parent && n.title === area)?.id ?? null;
  let reply: string;
  try {
    reply = nodeterm(open(frame));
  } catch (e) {
    throw new Error(`${(e as Error).message}\nThe station is made and held by ${holder}. If the reply was lost, retry with the same request id:\n  ${shim(open(frame))}`);
  }
  const node = nodeId(reply);
  if (!node) throw new Error(`nodeterm opened no terminal: ${reply.trim()}`);
  const record = path.join(root, NODES, `${slice}.json`);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, `${JSON.stringify({ slice, node, title })}\n`);
  const done = settle(nodeterm, node, frame, area, title);
  console.log(`node     ${node} ${JSON.stringify(title)}, in frame ${done.frame ?? "(none made)"} ${JSON.stringify(area)}
station  ${p.station}, held by ${holder}${records.length ? `\nrecords  ${records.join(", ")}` : ""}
${reply.trim()}`);
  if (done.failed.length) throw new Error(`${done.failed.join("\n")}\nThe cook is open in ${node}; only the canvas steps above failed, and every other step ran.`);
  return 0;
}

export function main(argv: string[]): number {
  let a: Args | null;
  try {
    a = args(argv);
  } catch (e) {
    console.error(`open-cook: ${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  if (!a) {
    console.log(HELP);
    return 0;
  }
  try {
    return run(a);
  } catch (e) {
    console.error(`open-cook: ${(e as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
