#!/usr/bin/env node
// Opens one cook in its own station, wired to the kitchen: the station, the canvas frame, the cook's command and
// its name, in one step instead of a launch line typed by hand. A station is a separate copy of the repo, so every
// path the cook's tools write to points back at the main checkout. Run with --help for the whole story.
//
// plan() and the readers are pure; main() is the only part that touches git, the station or nodeterm.
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { station } from "../cli/jstack.ts";
import { q } from "../cli/quote.ts";
import { sharedPaths } from "./measure.ts";

const STATIONS = ".stations";
// The pass extension's default (.omp/extensions/pass.ts), made absolute.
const EVENTS = ".scratch/orchestration/events";
// A launch line typed into a pane is cut at the terminal's line limit (1024 bytes on macOS), dropping the brief.
const LINE = 1024;
const SHIM = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));

const USAGE = `usage: node jstack/executive-chef/open-cook.ts <slice> --brief <file> --check <file> --area "<frame title>" --title "<plain words>" [--holder <cook>] [--cost N] [--dry-run]`;
export const HELP = `${USAGE}

Opens one cook in its own station, wired to the kitchen:
  1. station new <slice> --holder <cook>: a worktree at .stations/<slice> on slice/<slice>, leased to the cook.
  2. finds the canvas frame titled <area>, or makes one around the new cook. It never moves or arranges a
     frame, since that restarts the cooks inside it.
  3. opens a nodeterm terminal in that frame, in the station, running kitchen.config's [team] cook with the brief.
  4. names the terminal <title>, then prints the node id and the station.

The station is a separate copy, so the cook's environment points back at the main checkout:
  COOK_SLICE   <slice>
  COOK_CHECK   cd <station> && bash <main checkout>/<check>
  COOK_EVENTS  <main checkout>/${EVENTS}
  COOK_TODOS   <main checkout>/<kitchen.config [paths.shared] todos>

The check runs from the station's root: COOK_CHECK changes into the station first, so a check's relative paths
(git diff, jstack/test.sh, ...) test the cook's work, wherever the cook's session happens to be. The check file
itself is read from the main checkout, so the cook can't change the bar it is held to.

--brief and --check are relative to the main checkout's root, wherever you run this.
  --holder   the cook's lease name, as its brief gives it (default: the slice). A reclaimed station needs a new one.
  --cost     the cook's spending cap, in place of the cook command's --max-cost.
  --dry-run  print each step and the cook's command; make nothing, open nothing and never call nodeterm.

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
export type Plan = { station: string; env: [string, string][]; cmd: string };

/** The station and the line that starts the cook in it. `root` is the main checkout; every other path is
 *  relative to it, and comes out absolute. */
export function plan(w: Want): Plan {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(w.slice)) throw new Error(`${w.slice} is not a slice name: letters, digits, '.', '_' and '-'`);
  const at = (p: string) => path.resolve(w.root, p);
  const dir = path.join(w.root, STATIONS, w.slice);
  const env: [string, string][] = [
    ["COOK_SLICE", w.slice],
    ["COOK_CHECK", `cd ${q(dir)} && bash ${q(at(w.check))}`],
    ["COOK_EVENTS", at(EVENTS)],
    ["COOK_TODOS", at(w.todos)],
  ];
  const cap = /--max-cost\s+\S+/;
  const cook = w.cost === undefined ? w.cook : cap.test(w.cook) ? w.cook.replace(cap, `--max-cost ${w.cost}`) : `${w.cook} --max-cost ${w.cost}`;
  const cmd = `exec env ${env.map(([k, v]) => `${k}=${q(v)}`).join(" ")} ${cook} ${q(`@${at(w.brief)}`)}`;
  const bytes = Buffer.byteLength(cmd);
  if (bytes > LINE) throw new Error(`the cook's launch line is ${bytes} bytes, over the terminal's ${LINE}: move the kitchen to a shorter path`);
  return { station: dir, env, cmd };
}

/** The id of the frame titled `area` in nodeterm's list, whose rows read `<id> [group] <title>[ — <state>]`. */
export function frameId(list: string, area: string): string | null {
  for (const line of list.split("\n")) {
    const m = /^(\S+) \[group\] (.*)$/.exec(line);
    if (m && m[2].replace(/ — .*$/, "") === area) return m[1];
  }
  return null;
}

/** The first terminal or frame id in a nodeterm reply: `opened 1 terminal(s): term-…`, `grouped 1 node(s) into group-…`. */
export const nodeId = (reply: string) => /\bterm-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;
export const groupId = (reply: string) => /\bgroup-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;

// --- the shell -------------------------------------------------------------------------------------------

/** The main checkout's root, from it or from one of its stations. */
function mainRoot(cwd: string): string {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cwd} is not in a git checkout`);
  return fs.realpathSync(path.dirname(r.stdout.trim()));
}

const shim = (args: string[]) => `sh ${q(SHIM)} ${args.map(q).join(" ")}`;
function nodeterm(args: string[]): string {
  if (!fs.existsSync(SHIM)) throw new Error(`no nodeterm CLI at ${SHIM}: run this in a nodeterm agent node`);
  const r = spawnSync("sh", [SHIM, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`nodeterm ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

function run(argv: string[]): number {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      brief: { type: "string" },
      check: { type: "string" },
      area: { type: "string" },
      title: { type: "string" },
      holder: { type: "string" },
      cost: { type: "string" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(HELP);
    return 0;
  }
  const [slice, ...extra] = positionals;
  const missing = [...(slice ? [] : ["<slice>"]), ...(["brief", "check", "area", "title"] as const).filter((k) => !v[k]).map((k) => `--${k}`)];
  if (missing.length || extra.length) throw new Error(missing.length ? `missing ${missing.join(", ")}` : `unexpected ${extra.join(" ")}`);
  const cost = v.cost === undefined ? undefined : Number(v.cost);
  if (cost !== undefined && !(cost > 0)) throw new Error(`--cost must be a number above 0, got ${v.cost}`);
  const { brief, check, area, title } = v as Record<"brief" | "check" | "area" | "title", string>;
  const holder = v.holder ?? slice;

  const root = mainRoot(process.cwd());
  const config = fs.readFileSync(path.join(root, "kitchen.config"), "utf8");
  const todos = sharedPaths(config).todos;
  if (!todos) throw new Error('kitchen.config: [paths.shared] has no todos = "<folder>"');
  for (const f of [brief, check]) if (!fs.statSync(path.resolve(root, f), { throwIfNoEntry: false })?.isFile()) throw new Error(`${f} is not a file in ${root}`);
  const p = plan({ root, slice, brief, check, cook: teamCook(config), todos, cost });
  const requestId = `cook-${slice}-${randomBytes(4).toString("hex")}`;
  const open = (frame: string | null) => [
    "open-terminal",
    `--cwd=${p.station}`,
    `--cmd=${p.cmd}`,
    ...(frame ? [`--group=${frame}`] : []),
    `--request-id=${requestId}`,
    "--run-now", // last: an older shim takes the token after a flag as its value
  ];

  if (v["dry-run"]) {
    console.log(`dry run: nothing made, nothing opened
1. station  node ${q(path.relative(root, JSTACK))} station new ${q(slice)} --holder ${q(holder)}
            at ${p.station}
2. frame    the frame titled ${JSON.stringify(area)} in nodeterm's list, or a new one made around the cook
3. open     ${shim(open("<frame>"))}
4. name     ${shim(["rename", "--node=<node>", `--title=${title}`])}
the cook, in ${p.station}:
  ${p.cmd}`);
    return 0;
  }

  const made = station("new", { slice, holder, cwd: root });
  for (const e of made.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
  if (!made.data) return made.exit;
  let frame = frameId(nodeterm(["list"]), area);
  let reply: string;
  try {
    reply = nodeterm(open(frame));
  } catch (e) {
    throw new Error(`${(e as Error).message}\nThe station is made and held by ${holder}. If the reply was lost, retry with the same request id:\n  ${shim(open(frame))}`);
  }
  const node = nodeId(reply);
  if (!node) throw new Error(`nodeterm opened no terminal: ${reply.trim()}`);
  frame ??= groupId(nodeterm(["group", `--nodes=${node}`, `--label=${area}`]));
  nodeterm(["rename", `--node=${node}`, `--title=${title}`]);
  console.log(`node     ${node} ${JSON.stringify(title)}, in frame ${frame ?? "(none made)"} ${JSON.stringify(area)}
station  ${p.station}, held by ${holder}
${reply.trim()}`);
  return 0;
}

export function main(argv: string[]): number {
  try {
    return run(argv);
  } catch (e) {
    console.error(`open-cook: ${(e as Error).message}\n${USAGE}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
