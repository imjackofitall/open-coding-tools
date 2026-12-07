#!/usr/bin/env bun
// Opens one cook in its own station, wired to the kitchen: the station, the canvas frame, the cook's command and
// its name, in one step instead of a launch line typed by hand. A station is a separate copy of the repo, so every
// path the cook's tools write to points back at the main checkout. Run with --help for the whole story.
//
// plan() and the readers are pure; run() opens the station and start() launches the configured cook in it.
//
// Requirement: COOK-4 Non-Chipolata cooks open with or without a canvas; Chipolata needs a terminal.
// Without Nodeterm, other runtimes SHALL start in the background and log to the station's LOG.
// Scenario: WHEN there is no Nodeterm THEN a non-Chipolata cook runs in the background and writes its log.
// Relied on: COOK-4 with no nodeterm the cook runs in the background, its output logged in the station
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain, managedJstack, ownerJstack } from "../cli/entry.ts";
import { bindingLibrary, station } from "../cli/jstack.ts";
import { q } from "../cli/quote.ts";
import { leaseName } from "../cli/station-lock.ts";
import { areaFrame, areaName, type Call, groupId, guard, keep, list, NodetermError, nextSlot, nodeId, nodeterm, ours, record, recorded, type Run, SHIM, tidy } from "./canvas.ts";
import { EVENTS, mainRoot, NODES, ORCH, ORDERS, overlaps, owns, type Proc, processes, SENT, stationChanges } from "./kitchen.ts";
import { kitchenConfig } from "./measure.ts";
import { check as readyGate, take } from "./ready-gate.ts";

const STATIONS = ".stations";
const MENUS = ".plans/menus";
// A slice's or an order's name: it becomes a folder, a branch and a file name.
const NAME = /^[A-Za-z0-9][\w.-]*$/;
// jstack's own folder, or kitchen/ in a kitchen: where worker.md and craft.md sit beside executive-chef/.
const PARTS = path.basename(fileURLToPath(new URL("..", import.meta.url)));
const START_COMMAND = `${q(managedJstack())} launch cook`;
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
/** Where a cook started with no canvas writes its output, in its station: .scratch/ is git-ignored in every kitchen. */
export const LOG = ".scratch/cook.log";

const USAGE = `usage: bun jstack/executive-chef/open-cook.ts <slice> (--card <ID> | --serves <ID>) --brief <file> --check <file> --area "<frame title>" --title "<plain words>" [--order <order>] [--holder <cook>] [--cost N] [--keep-open] [--dry-run]`;
export const HELP = `${USAGE}
       ${START_COMMAND}   (from an open-cook station)

Opens one cook in its own station, wired to the kitchen:
  0. refuses a brief without its three lines: \`Owns: <paths>\` (the files it changes), \`Reader: <who the work is
     for>\` and \`Chef: "<his own words for what he asked>"\`, quoted. Reads the files it owns and refuses when
     another station has changed one (committed ahead of main, or uncommitted), naming the station and the files.
     A brief whose job is to merge a station says so with \`Merges: slice/<X>\`: X's files are its to take.
     Refuses too when the slice's cook is still running, even if station reclaim released its lease: a process
     running kitchen.config's [team] cook whose folder is the station or whose line names ${SENT}/<slice>.md.
     Refuses unless --card names a card in Ready, saying its title and lane and what to do; a taster, or a fix a
     taster found, names instead with --serves the card it serves, in Doing or Review (executive-chef/ready-gate.ts).
  1. station new <slice> --holder <cook>: a worktree at .stations/<slice> on slice/<slice>, leased to the cook.
     Then takes the --card for the cook, Ready to Doing, by the board's own card write, so the chef's History
     shows it; a --serves card moves nowhere.
  2. writes the brief with the standard footer to ${SENT}/<slice>.md: read worker.md and craft.md first, use the
     ponytail skill at full, keep the to-do list current, commit in the station and never push, write anything for
     the executive chef under $COOK_ORCH, finish when the check passes. Copies that brief and the check into the
     order's records, ${ORDERS}/<order>/briefs/<slice>.md and checks/<slice>.<ext>, for the executive chef to commit.
  3. finds the top-level canvas frame titled <area> that open-cook made (one its records name, or one holding only
     windows they name), or makes one around the new cook at the top level, never inside the executive chef's
     frame. <area> is two or three plain words, 20 characters at most.
  4. opens a Nodeterm terminal with \`${START_COMMAND}\`. The approved launcher runs Chipolata or the
     configured VM runtime. If no cook starts within 30 s, keep the pane for diagnosis. Do not open another.
     Chipolata requires Nodeterm; other runtimes run in the background and log to <station>/${LOG} without it.
  5. names the terminal <title>, records it and its area frame in ${NODES}/<slice>.json (integrate closes the
     window from there, with its frame when it was the last one), then snaps what open-cook made to its layout
     (jstack canvas tidy): one frame to an area, areas in one row below the executive chef and the chef's view,
     48 px apart, with windows 1028 by 1100 and 24 px apart. The automatic layout never closes a pane or frame.
     Nothing open-cook did not make is moved: each canvas call runs between two lists of the canvas, and one that
     moved anything else fails, naming it, and no call follows it.
     Framing, naming and tidying each run whatever the one before did; any that failed are named at the end.

Open-cook saves the brief and the independent check for the station. The VM gets the brief and a committed source
snapshot, not the main checkout, to-do paths, credentials or shell command. Its changes are handed back as a patch
for review. The approved image supplies the agent and model configuration.

--brief and --check are relative to the main checkout's root, wherever you run this.
  --card     the Ready card the cook works: bun jstack/cli/jstack.ts card list --ready.
  --serves   the card a taster, or a fix a taster found, serves: in Doing or Review.
  --holder   the cook's lease name, as its brief gives it (default: the slice). A reclaimed station needs a new one.
  --order    the order whose records keep the brief and check (default: the one <ID>-<order>-order.md in ${MENUS}/; with
             none or several there, a warning, and nothing kept).
  --keep-open  keep the finished Chipolata screen open until Ctrl+C.
  Set the spending cap in the owner-approved runner image.
  --dry-run  print each step and the cook's command, after the ownership check; make nothing, open nothing and
             never call nodeterm.

Run it from the main checkout or any of its stations. In a nodeterm agent node the cook opens on the canvas.`;

type Launch = { check: string; cost?: number };
export type Want = Launch & { root: string; slice: string; cook: string; todos: string; cookEnv?: string[] };
export type Plan = { station: string; env: [string, string][]; cmd: string; sent: string };

// Requirement: PONYTAIL-1 OMP cooks use ponytail at full; Chipolata has built-in dev-guidance.
// Relied on: PONYTAIL-1 PONYTAIL-1 the OMP brief tells the cook to use the ponytail skill at full
/** The lines every cook's brief ends with, so the coordinator never has to remember them. */
export function footer(check: string, chipolata = false, parts = PARTS): string {
  const handIn = chipolata ? `- Run the assigned check with \`run_check\`. Your work ends when the requested result and that check are complete.
- Finish the checklist and report what changed and what the check found. After your turn, jstack creates the station commit, checks it again and hands it in. Committing, pushing and landing are not tasks for you or your checklist.` :
    `- Commit in your station and do not push: the coordinator lands your work on main.
- Write anything for the executive chef (verdicts, reports) under $COOK_ORCH, not in your station, which is removed when you finish.
- You finish when your check passes: \`bash -c "$COOK_CHECK"\` runs ${check} from your station's root.`;
  const guidance = chipolata ? "" : "\n- Use the ponytail skill at full on all your code: the smallest change that fully does the job.";
  return `
---

Every cook, every slice:

- Read ${parts}/worker.md and ${parts}/craft.md first.${guidance}
${handIn}
- Your brief's Reader: line is who the work is for, and its Chef: line is what the chef asked, in his own words. Build for that reader and those words: where they leave a choice open, make the one you can undo and say so, never a guess at what he meant.
- Never stop to wait for a reply: send your note and keep working; your turn ends only when you are finished.
- Never wait for the machine to go quiet or its load to drop: run your checks as soon as you're ready, alongside other cooks. How many cooks run at once is the executive chef's call, not yours.
`;
}

/** The brief as the cook gets it: the coordinator's words, then the footer. */
export const sentBrief = (brief: string, check: string, chipolata = false, parts = PARTS) =>
  `${brief.trimEnd()}\n${footer(check, chipolata, parts)}`;

// Requirement: COOK-3 A brief says what it owns, who it is for and what the chef asked
// open-cook MUST refuse, before it makes anything, a brief without an `Owns:` line, a `Reader:` line naming who the
// work is for, or a `Chef:` line quoting the chef's own words, naming each one missing. A cook that has to guess
// who the work is for or what the chef meant guesses wrong (faults F21, F27, F30, F31).
// Scenario: WHEN a brief has an Owns line and a Reader line but its Chef line quotes nothing THEN open-cook refuses, naming the Chef line.
// Relied on: COOK-3 a brief without its Owns, Reader or Chef line is refused, naming each
/** The lines a brief must have and lacks, each as the brief should write it: `Owns:`, `Reader:`, and a `Chef:` line
 *  quoting the chef. Empty when it has all three. */
export function unsaid(brief: string): string[] {
  const has = (re: RegExp) => re.test(brief);
  return [
    has(/^\s*Owns:\s*\S/m) ? [] : ["Owns: <the paths it changes>"],
    has(/^\s*Reader:\s*\S/m) ? [] : ["Reader: <who the work is for>"],
    has(/^\s*Chef:.*["“][^"“”]*\S[^"“”]*["”]/m) ? [] : ['Chef: "<the chef\'s own words for what he asked>"'],
  ].flat();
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

// Requirement: KT4-5 open-cook runs checks by file type
// A .ts check MUST run on pinned Bun, a .go check with go test, and all other types MUST be refused.
// Relied on: KT4-5 check by type runs Bun and Go checks in the station
function checkCommand(file: string): string {
  switch (path.extname(file)) {
    case ".ts":
      if (process.versions.bun !== "1.4.5") throw new Error("run open-cook with Bun 1.4.5 to use a .ts check");
      return `${q(process.execPath)} --no-install --no-env-file ${q(file)}`;
    case ".go":
      // Go runs a named file's test binary in the file's folder unless an exec wrapper changes it back.
      return `COOK_CHECK_STATION="$PWD" go test -exec ${q(`sh -c 'cd "$COOK_CHECK_STATION" && exec "$@"' sh`)} ${q(file)}`;
    default:
      throw new Error(`${file}: unsupported check type; use a .ts or .go check`);
  }
}

/** The station and the line that starts the cook in it. `root` is the main checkout; every other path is
 *  relative to it, and comes out absolute. */
export function plan(w: Want): Plan {
  if (!NAME.test(w.slice)) throw new Error(`${w.slice} is not a slice name: letters, digits, '.', '_' and '-'`);
  const at = (p: string) => path.resolve(w.root, p);
  const dir = path.join(w.root, STATIONS, w.slice);
  const env: [string, string][] = [
    ["COOK_SLICE", w.slice],
    ["COOK_CHECK", `cd ${q(dir)} && ${checkCommand(at(w.check))}`],
    ["COOK_ORCH", at(ORCH)],
    ["COOK_EVENTS", at(EVENTS)],
    ["COOK_TODOS", at(w.todos)],
  ];
  const unknown = w.cookEnv?.find((name) => !env.some(([key]) => key === name));
  if (unknown) throw new Error(`kitchen.config: [team] cook_env names ${unknown}, which open-cook does not set`);
  const cap = /--max-cost\s+\S+/;
  const cook = w.cost === undefined ? w.cook : cap.test(w.cook) ? w.cook.replace(cap, `--max-cost ${w.cost}`) : `${w.cook} --max-cost ${w.cost}`;
  const sent = at(path.join(SENT, `${w.slice}.md`));
  const cmd = `exec env ${env.map(([k, v]) => `${k}=${q(v)}`).join(" ")} ${cook} ${q(`@${sent}`)}`;
  return { station: dir, env, cmd, sent };
}

/** The kitchen's active orders, from the names of its menus: each `<ID>-<order>-order.md`. */
export const activeOrders = (names: string[]) => names.flatMap((n) => /^M[A-Z]{2}\d{3}-([a-z0-9]+(?:-[a-z0-9]+)*)-order\.md$/.exec(n)?.[1] ?? []).sort();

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

// Requirement: COOK-1 One cook to a station
// open-cook MUST refuse a slice whose cook is still running, even when station reclaim has released the lease,
// naming the pid and what to do, and make nothing. Two cooks in one station overwrite each other's work (fault F33).
// A cook is a process whose line names the slice's brief as @<path>, or one running the configured [team]
// cook from the station. A plain --brief argument only counts on the configured command: open-cook's own
// line can name the brief too, and refusing on it blocked every launch (fault OG1).
// Scenario: WHEN a reclaimed station's cook process is still alive THEN open-cook refuses, naming its pid.
// Scenario: WHEN only open-cook's own process names the slice's brief THEN open-cook goes on.
// Relied on: COOK-1 a station whose cook is still running is refused, even after reclaim
// Relied on: COOK-1 only a cook's process counts, never open-cook's own
/** A process with its working folder, where known. */
export type Seen = Proc & { cwd?: string };

// A command's words, without --max-cost and its value: --cost changes it, so a cook may run with any.
const words = (line: string) => line.replace(/--max-cost\s+\S+/g, " ").trim().split(/\s+/);

const onBrief = (args: string, sent: string) => ` ${args} `.includes(` @${sent} `);

/** Whether \`args\` runs the cook command \`cook\`: the same program, then the same words. */
export function runsCook(args: string, cook: string): boolean {
  const want = words(cook);
  const got = words(args);
  return path.basename(got[0]) === path.basename(want[0]) && want.every((w, i) => i === 0 || got[i] === w);
}

/** Why the slice may not have another cook: the oldest process running `cook` in `station`, or on `sent`, the
 *  brief as sent. Null when there is none. */
export function liveCook(procs: readonly Seen[], slice: string, cook: string, station: string, sent: string): string | null {
  const found = procs
    .filter((p) => onBrief(p.args, sent) || (runsCook(p.args, cook) && (p.cwd === station || words(p.args).includes(sent))))
    .sort((a, b) => a.start - b.start)[0];
  if (!found) return null;
  return `${slice}'s cook is still running (pid ${found.pid}: ${found.args}), so a second cook would share its station, even if its lease was reclaimed: close its window or kill ${found.pid}, then open the cook again`;
}

/** `lsof -a -d cwd -Fn -p <pids>`: each process's working folder, by pid. */
export function parseCwds(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) out.set(pid, line.slice(1));
  }
  return out;
}

// Requirement: COOK-2 A cook opened is a cook running
// open-cook MUST see the cook's process within 30 s. On timeout it leaves that pane for diagnosis and
// fails without asking to close it or risking a second cook that overlaps a late first one.
// Scenario: WHEN the cook's process shows on the second look THEN open-cook goes on with that window.
// Scenario: WHEN no cook starts THEN the first pane stays open and open-cook fails.
// Relied on: COOK-2 a cook that shows on the second look is taken
// Relied on: COOK-2 a failed cook launch keeps one pane and never asks to close it
/** How long a cook has to show in ps once its window opens, and how often to look. */
export const START = { wait: 30_000, every: 1_000 };

/** What open-cook runs against, passed in so the tests need no canvas, processes or clock. */
export type Shell = { run: Run; ps: () => Proc[]; sleep: (ms: number) => void; now: () => number; seen?: () => Proc | undefined };

/** The process started on `sent`, its `@<sent>` argument as plan() writes it, within START.wait, looking every
 *  START.every; null when none shows. */
export function cookStarted(sh: Omit<Shell, "run">, sent: string): Proc | null {
  const end = sh.now() + START.wait;
  for (;;) {
    const cook = sh.seen ? sh.seen() : sh.ps().find((p) => onBrief(p.args, sent));
    if (cook || sh.now() >= end) return cook ?? null;
    sh.sleep(START.every);
  }
}

/** Open one cook's window and return it once its process shows. */
export function startCook(sh: Shell, call: Call, sent: string, mine: Set<string>): { node: string; reply: string } {
  let reply: string;
  try {
    reply = sh.run(call);
  } catch (e) {
    if (e instanceof NodetermError && e.code === "moved-other") throw e;
    throw new Error(`${(e as Error).message}\nIf the reply was lost, retry with the same request id:\n  ${shim(call)}`);
  }
  const node = nodeId(reply);
  if (!node) throw new Error(`nodeterm opened no cook terminal: ${reply.trim()}`);
  mine.add(node);
  if (cookStarted(sh, sent)) return { node, reply };
  throw new Error(`no cook started on ${sent} within ${START.wait / 1000} s; check pane ${node}. No retry started.`);
}

/** Steps 3 and 5 once the agent node is open: a new area frame at the end of the row when the area has none, the
 *  name, the tidy. Each runs whatever the one before did, unless it moved a node open-cook did not make: then
 *  nothing more runs. Every change goes through `guard`; a frame made is added to `mine`. Returns the frame and
 *  the failures, in order. */
export function settle(run: Run, node: string, frame: string | null, area: string, title: string, mine: Set<string>, keepLayout = false) {
  const go = guard(keep(run), mine);
  const failed: string[] = [];
  let stop = false;
  const step = (f: () => unknown) => {
    if (stop) return;
    try {
      f();
    } catch (e) {
      failed.push((e as Error).message);
      stop = e instanceof NodetermError && e.code === "moved-other";
    }
  };
  if (!frame && !keepLayout)
    step(() => {
      // An agent node opens beside its opener, which may be inside the executive chef's frame: take it out first. One
      // already at the top level stays put: nodeterm refuses a move that moves nothing.
      if (list(run).find((n) => n.id === node)?.parent) go(["move", `--nodes=${node}`, "--group=top"]);
      frame = groupId(go(["group", `--nodes=${node}`, `--label=${area}`]));
      if (!frame) return;
      mine.add(frame);
      // At the end of the area row, so tidy keeps the row's order and puts the new area last.
      go(nextSlot(list(run), frame));
    });
  step(() => go(["rename", `--node=${node}`, `--title=${title}`]));
  if (!keepLayout) step(() => tidy(run, false, mine));
  return { frame, failed };
}

// --- the shell -------------------------------------------------------------------------------------------

const shim = (args: string[]) => `sh ${q(SHIM)} ${args.map(q).join(" ")}`;
// open-cook runs straight through, so it waits for a cook by blocking, not by a timer.
const sleep = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The processes running the cook command, with their working folders. Never open-cook or its parent. */
function cooks(cook: string, sent: string): Seen[] {
  const procs = processes().filter((p) => p.pid !== process.pid && p.pid !== process.ppid && (onBrief(p.args, sent) || runsCook(p.args, cook)));
  if (!procs.length) return [];
  // lsof exits 1 when a process ended before it looked; what it printed for the rest still holds.
  const r = spawnSync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", procs.map((p) => p.pid).join(",")], { encoding: "utf8" });
  if (r.error) throw new Error(`lsof failed: ${r.error.message}`);
  const cwds = parseCwds(r.stdout);
  return procs.map((p) => ({ ...p, cwd: cwds.get(p.pid) }));
}

function managedCook(dir: string) {
  try {
    const pid = Number(fs.readFileSync(path.join(dir, ".scratch/jstack-session.pid"), "utf8").trim());
    return processes().find((p) => p.pid === pid && p.args.startsWith(`${managedJstack()} launch cook`));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

/** COOK-4: the cook as a background process in its station, its output in LOG there, once its process shows. */
export function startAlone(p: Pick<Plan, "station" | "sent">, broker: string, seen = () => managedCook(p.station)): Proc {
  const log = path.join(p.station, LOG);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, "a");
  try {
    spawn(broker, ["launch", "cook"], { cwd: p.station, detached: true, env: {}, stdio: ["ignore", out, out] }).unref();
  } finally {
    fs.closeSync(out);
  }
  const cook = cookStarted({ ps: processes, sleep, now: Date.now, seen }, p.sent);
  if (!cook) throw new Error(`no cook started on ${p.sent} within ${START.wait / 1000} s; what it wrote is in ${log}`);
  return cook;
}

function configAt(root: string) {
  const kc = path.join(root, "kitchen.config");
  if (!fs.existsSync(kc)) throw new Error(`no kitchen.config in ${root}: open-cook runs in a kitchen, whose kitchen.config names its [team] cook and [paths.shared] todos`);
  const { paths: { shared: { todos } }, team: { cook, cookEnv } } = kitchenConfig(fs.readFileSync(kc, "utf8"));
  if (!todos) throw new Error('kitchen.config: [paths.shared] has no todos = "<folder>"');
  if (!cook) throw new Error('kitchen.config: [team] has no cook = "<command>" line');
  return { cook, cookEnv, todos };
}

type Args = { slice: string; card?: string; serves?: string; brief: string; check: string; area: string; title: string; order?: string; holder: string; cost?: number; keepOpen: boolean; dryRun: boolean };

/** The command line, checked; null for --help. Whatever it throws is an argument error, the only kind that
 *  prints the usage: a failure after the arguments are good, even after the cook opened, prints only itself. */
function args(argv: string[]): Args | null {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      brief: { type: "string" },
      card: { type: "string" },
      serves: { type: "string" },
      check: { type: "string" },
      area: { type: "string" },
      title: { type: "string" },
      holder: { type: "string" },
      order: { type: "string" },
      cost: { type: "string" },
      "keep-open": { type: "boolean" },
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
  return { slice, card: v.card, serves: v.serves, brief, check, area: areaName(v.area as string), title, order: v.order,
    holder: v.holder ?? slice, cost, keepOpen: !!v["keep-open"], dryRun: !!v["dry-run"] };
}

function chipolataCheck(file: string) {
  if (path.extname(file) !== ".ts" || fs.statSync(file).size > 16 * 1024)
    throw new Error("Chipolata needs a self-contained TypeScript check of at most 16 KiB");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
  if (!source.trim() || Buffer.byteLength(source) > 16 * 1024 || source.includes("\0"))
    throw new Error("Chipolata needs a non-empty TypeScript check of at most 16 KiB");
  return source;
}

// A copied kitchen may still have the pre-native jstack gate. Upgrade only this
// managed station, preserving the main checkout's existing hook command and chain.
// Requirement: CHIPGATE-1 Reallocation refuses linked or untrusted managed Git gate assets.
// Relied on: a reallocated station refuses a linked managed gate asset
export function planManagedGate(root: string, station: string, source: string) {
  const old = spawnSync("git", ["-C", root, "config", "--get", "core.hooksPath"], { encoding: "utf8" });
  if (old.status !== 0) throw new Error("The kitchen has no configured Git gate");
  const configured = path.resolve(root, old.stdout.trim());
  const assets = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-push", "_gate", "_chain"]
    .map(name => `git-hooks/${name}`).concat("hooks/_native", "dashboard/core/config.ts", "dashboard/core/cards/proof.ts");
  const { uid } = userInfo();
  const current = path.dirname(configured);
  const stationHooks = ".scratch/jstack/git-hooks";
  const staged = path.join(station, ".scratch", "jstack");
  if (fs.lstatSync(staged, { throwIfNoEntry: false })) {
    const hooks = spawnSync("git", ["-C", station, "config", "--worktree", "--get", "core.hooksPath"], { encoding: "utf8" });
    if (hooks.status !== 0 || hooks.stdout.trim() !== stationHooks || !assets.every(file => {
      const target = path.join(staged, file);
      const entry = fs.lstatSync(target, { throwIfNoEntry: false });
      return entry?.isFile() && entry.uid === uid && entry.nlink === 1 &&
        (entry.mode & 0o777) === 0o700 && fs.realpathSync(target) === target &&
        fs.readFileSync(target).equals(fs.readFileSync(path.join(source, file)));
    })) throw new Error("The station Git gate does not match the trusted installation. Reconcile it before reallocating the station.");
    return;
  }
  if (assets.every(file => fs.existsSync(path.join(current, file)) &&
      fs.readFileSync(path.join(source, file)).equals(fs.readFileSync(path.join(current, file))))) return;
  if (configured !== path.join(root, "kitchen", "git-hooks") ||
      !["pre-commit", "commit-msg"].every(name =>
        fs.readFileSync(path.join(configured, name), "utf8").includes(`node "$here/gate.ts" ${name}`)))
    throw new Error("Upgrade the kitchen's configured Git gate before launching a managed cook");
  const lock = JSON.parse(fs.readFileSync(path.join(root, "kitchen", "jstack.lock"), "utf8")).files;
  for (const entry of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-push", "_chain", "gate.ts"]) {
    const file = `git-hooks/${entry}`;
    const installed = path.join(current, file);
    if (!fs.existsSync(installed) || createHash("sha256").update(fs.readFileSync(installed)).digest("hex") !== lock[file])
      throw new Error(`The legacy Git gate was customised: ${file}. Reconcile it before upgrading.`);
  }
  return () => {
    const scratch = path.join(station, ".scratch");
    fs.mkdirSync(scratch, { recursive: true });
    if (fs.realpathSync(scratch) !== scratch) throw new Error("The station scratch directory is linked");
    fs.mkdirSync(staged);
    for (const file of assets) {
      const destination = path.join(staged, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(source, file), destination, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(destination, 0o700);
    }
    const installed = spawnSync("git", ["-C", station, "config", "--worktree", "core.hooksPath", stationHooks], { encoding: "utf8" });
    if (installed.status !== 0) throw new Error(installed.stderr.trim());
  };
}

async function run({ slice, card, serves, brief, check, area, title, order, holder, cost, keepOpen, dryRun }: Args): Promise<number> {
  const root = mainRoot(process.cwd());
  // A bound kitchen's cooks come through the managed launch, so nothing below runs there.
  try {
    bindingLibrary().refuseBound(root, "open-cook.ts", "Use the managed launch, park, resume and reconcile, from jstack level 2.");
  } catch (e) {
    const { code } = e as { code?: string };
    console.error(`open-cook: ${code}: ${(e as Error).message}`);
    return 3;
  }
  if (cost !== undefined) throw new Error("set the spending limit in the owner-approved runner image, not the launch command");
  for (const f of [brief, check]) {
    const file = path.resolve(root, f);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`${f} is not a file in ${root}`);
    if (!fs.realpathSync(file).startsWith(`${root}${path.sep}`)) throw new Error(`${f} must resolve inside ${root}`);
  }
  const text = fs.readFileSync(path.resolve(root, brief), "utf8");
  const missing = unsaid(text);
  if (missing.length)
    throw new Error(`${brief} lacks ${missing.map((l) => `a line ${l}`).join(", ")}. A brief names what it owns, so no two cooks change one file, who the work is for and the chef's own words, so the cook builds what he asked, not a guess`);
  const broker = ownerJstack();
  const onCanvas = fs.existsSync(SHIM);
  const approval = spawnSync(broker, ["init", "--status"], { cwd: root, env: {}, encoding: "utf8" });
  if (approval.status !== 0)
    throw new Error(approval.stderr.trim() || "the owner must approve this checkout with jstack init");
  const chipolata = approval.stdout.trim() === "chipolata";
  if (chipolata && !onCanvas) throw new Error("managed Chipolata requires a Nodeterm canvas; no station allocated or card taken");
  if (keepOpen && !chipolata) throw new Error("--keep-open requires a Chipolata pane in Nodeterm");
  if (chipolata && !dryRun) list(nodeterm);
  const managedCheck = chipolata ? chipolataCheck(path.resolve(root, check)) : undefined;
  const start = keepOpen ? `${START_COMMAND} --keep-open` : START_COMMAND;
  const config = configAt(root);
  const parts = fs.existsSync(path.join(root, "kitchen", "worker.md")) ? "kitchen" : PARTS;
  const owned = owns(text) ?? [];
  const merged = merges(text);
  const stations = station("list", { cwd: root }).data?.stations ?? [];
  const hit = clash(owned, [slice, ...merged], stations, (s: { slice: string; path: string; head: string }) => stationChanges(root, path.join(root, s.path), s.head));
  if (hit) throw new Error(`station ${hit.slice} has changed ${hit.files.join(", ")}, which ${brief} owns: land or finish ${hit.slice} first, or give this slice other files (a brief that merges it says so: Merges: slice/${hit.slice})`);
  const p = plan({ root, slice, check, ...config, cost });
  const upgradeGate = chipolata
    ? planManagedGate(root, p.station, path.join(userInfo().homedir, ".chipolata", "share", "jstack"))
    : undefined;
  const active = managedCook(p.station);
  const alive = active ? `${slice}'s managed cook is already running (pid ${active.pid})` : liveCook(cooks(config.cook, p.sent), slice, config.cook, p.station, p.sent);
  if (alive) throw new Error(alive);
  const gate = await readyGate(root, { card, serves }, holder);
  if (!gate.ok) throw new Error(gate.why);
  const menus = path.join(root, MENUS);
  const orders = order ? [order] : activeOrders(fs.existsSync(menus) ? fs.readdirSync(menus) : []);
  const kept = orders.length === 1 ? orders[0] : null;
  if (!kept) console.error(`open-cook: warning: no --order, and ${MENUS}/ has ${orders.length ? `several orders (${orders.join(", ")})` : "no <ID>-<order>-order.md"}, so the brief and check are kept in no order's records`);
  const requestId = `cook-${slice}-${randomBytes(4).toString("hex")}`;
  const open = (frame: string | null) => [
    "open-terminal",
    // Nodeterm can retain an old profile command after settings.json changes.
    `--cmd=${start}`,
    `--cwd=${p.station}`,
    ...(frame ? [`--group=${frame}`] : []),
    `--request-id=${requestId}`,
    "--run-now", // last: an older shim takes the token after a flag as its value
  ];

  if (dryRun) {
    const steps = onCanvas
      ? `3. frame    ${keepOpen ? "keep the current canvas layout" : `find or make the ${JSON.stringify(area)} area`}
4. open     ${shim(open("<frame>"))}
            then up to ${START.wait / 1000} s for the cook's process; with none, keep that pane and report the failure
5. name     ${shim(["rename", "--node=<node>", `--title=${title}`])}, recorded with its frame in ${NODES}/${slice}.json
6. layout   ${keepOpen ? "leave existing panes in place" : "jstack canvas tidy"}`
      : `3. start    no nodeterm here, so no canvas: the cook as a background process in the station, its output in ${path.join(p.station, LOG)},
            then up to ${START.wait / 1000} s for the cook's process`;
    console.log(`dry run: nothing made, nothing opened
0. owns     ${owned.join(", ")}: no other station has changed them${merged.length ? ` (but ${merged.join(", ")}, which it merges)` : ""}
1. station  bun ${q(path.relative(root, JSTACK))} station new ${q(slice)} --holder ${q(holder)}
            at ${p.station}
   card     ${gate.says}
   gate     ${upgradeGate ? "native Git gate installed for the new station only" : "use the configured Git gate"}
2. brief    ${path.relative(root, p.sent)}: ${brief}, then the cook's footer:${footer(check, chipolata, parts).replace(/\n(?=.)/g, "\n            ")}
   order    ${kept ? `${ORDERS}/${kept}/briefs/${slice}.md and checks/${slice}${path.extname(check)}` : "(none: kept in no order's records)"}
${steps}
the cook, in ${p.station}:
  ${start}`);
    return 0;
  }

  const made = station("new", { slice, holder, cwd: root, card: card ?? serves });
  for (const e of made.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
  if (!made.data) return made.exit;
  const sent = sentBrief(text, check, chipolata, parts);
  if (chipolata) {
    const lease = JSON.parse(fs.readFileSync(path.join(root, ".git", "worktrees", slice, leaseName), "utf8"));
    if (lease.holder !== holder || lease.card !== (card ?? serves) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(lease.allocationId))
      throw new Error("the allocated station changed before the Chipolata check could be saved");
    upgradeGate?.();
    fs.mkdirSync(path.dirname(p.sent), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(p.sent), `${slice}.${lease.allocationId}.check.json`),
      JSON.stringify({ allocationId: lease.allocationId, briefHash: createHash("sha256").update(sent).digest("hex"), source: managedCheck }),
      { flag: "wx", mode: 0o600 });
  }
  const took = await take(root, { card, serves }, holder);
  fs.mkdirSync(path.dirname(p.sent), { recursive: true });
  fs.writeFileSync(p.sent, sent);
  const records = kept ? keepWithOrder(root, kept, slice, sent, check) : [];
  if (!onCanvas) {
    let cook: Proc;
    try {
      cook = startAlone(p, broker);
    } catch (e) {
      throw new Error(`${(e as Error).message}\nThe station is made and held by ${holder}. The cook's line, from ${p.station}:\n  ${START_COMMAND}`);
    }
    console.log(`cook     pid ${cook.pid}, in the background: no nodeterm here, so no canvas window
log      ${path.join(p.station, LOG)}
station  ${p.station}, held by ${holder}${records.length ? `\nrecords  ${records.join(", ")}` : ""}
card     ${took}`);
    return 0;
  }
  const canvas = list(nodeterm);
  const mine = ours(canvas, recorded(path.join(root, NODES)));
  const frame = areaFrame(canvas, area, mine);
  let opened: { node: string; reply: string };
  try {
    opened = startCook({ run: guard(nodeterm, mine), ps: processes, sleep, now: Date.now, seen: () => managedCook(p.station) }, open(frame), p.sent, mine);
  } catch (e) {
    throw new Error(`${(e as Error).message}\nThe station is made and held by ${holder}. To retry in its own session:\n  cd ${q(p.station)} && ${start}`);
  }
  const { node, reply } = opened;
  const done = settle(nodeterm, node, frame, area, title, mine, keepOpen);
  const file = path.join(root, NODES, `${slice}.json`);
  const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record(slice, node, title, done.frame, before))}\n`);
  console.log(`node     ${node} ${JSON.stringify(title)}, in frame ${done.frame ?? "(none made)"} ${JSON.stringify(area)}
station  ${p.station}, held by ${holder}${records.length ? `\nrecords  ${records.join(", ")}` : ""}
card     ${took}
${reply.trim()}`);
  if (done.failed.length) throw new Error(`${done.failed.join("\n")}\nThe cook is open in ${node}; only the canvas steps above failed, and every other step ran.`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 1 && argv[0] === "--start") {
    console.error(`open-cook: replace the old Nodeterm profile's launcher with \`${START_COMMAND}\``);
    return 3;
  }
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
    return await run(a);
  } catch (e) {
    console.error(`open-cook: ${(e as Error).message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
