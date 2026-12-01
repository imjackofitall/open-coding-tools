#!/usr/bin/env node
// jstack sync, check, hooks, card, station, commit, integrate and line-check: copy jstack's shared parts into a
// kitchen, keep the copies honest, wire the gates into an agent runtime, work the board's cards, give each cook its
// own working copy with a lease, commit each repo's way (commit.ts), and land a plate or check the line in one
// command (executive-chef/integrate.ts, line-check.ts). Plain Node 24 or later runs it: no build, no deps.
//
// Kitchens copy jstack rather than link it (docs/jstack/adopting.md). sync copies the shared parts into
// <kitchen>/kitchen/ and the kitchen display's into <kitchen>/dashboard/, and records a sha256 per copied file in
// kitchen/jstack.lock. check refuses a copy whose hash no longer matches, because a change to a shared part lands
// in jstack first. sync refuses too rather than overwrite a local edit. hooks wires the copied gates into an agent
// runtime (<kitchen>/.claude/settings.json), or the git gates into git itself (core.hooksPath), which binds every
// agent and the human alike. card is the agents' side of the board: a cook lists, shows, proposes, takes, claims,
// suggests, hands to review and logs; a taster verifies a command check by running it (VERIFY-1); the executive
// chef (--chef) also merges, moves, edits, archives, sets the priority and size, splits, decides suggestions and
// undoes, every change the chef makes but a verdict (CARD-5).
// It reads and writes cards through the one card library, dashboard/core/cards/, which needs the display's
// dependencies (npm install); sync, check and hooks need nothing but Node.
//
// Every verb prints the envelope in CONTRACT.md with --json, and exits with its code.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
// Types only: erased when Node runs this, so the paths need not hold in a kitchen (cardLibrary finds the files).
import type * as CardModule from "../dashboard/core/cards/card.ts";
import type { Card } from "../dashboard/core/cards/card.ts";
import type * as RulesModule from "../dashboard/core/cards/rules.ts";
import type { Action, Check } from "../dashboard/core/cards/rules.ts";
import type * as StoreModule from "../dashboard/core/cards/store.ts";
import { NodetermError, nodeterm, tidy } from "../executive-chef/canvas.ts";
import { integrate } from "../executive-chef/integrate.ts";
import { LANES, passes } from "../executive-chef/kitchen.ts";
import { lineCheck, table } from "../executive-chef/line-check.ts";
import { commit } from "./commit.ts";
import { isMain } from "./entry.ts";
import { q } from "./quote.ts";
import { type At, gitNoRecurse as gitAt, keepWorktrees, landable, linkPrivate, moveMain, noRecurseIn, repointed, submodulesOf, toMain } from "./submodule.ts";

const PARTS = ["worker.md", "craft.md", "hooks", "git-hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal"];
// The display's shared parts, copied to <kitchen>/dashboard/. The kitchen's own files there
// (dash.config.ts, adapters/, modules/<kitchen>/) are never in this list, so sync never writes them.
const DASH_PARTS = ["core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts", "proxy.ts", "vitest.config.ts", "VERSION"].map(
  (p) => `dashboard/${p}`,
);
const SKIP = new Set([".DS_Store", "node_modules", ".next"]);
// The display's own tests read jstack's fixtures, which a kitchen does not get, and a kitchen's build type-checks
// every file in dashboard/: a copied test would fail it. So the display's tests stay in jstack.
const DASH_TEST = /\.test\.tsx?$/;
const LOCK = "jstack.lock";
const DONE = 0;
const ISSUES = 1;
const COULD_NOT_RUN = 2;
const REFUSED = 3;
const HERE = fileURLToPath(import.meta.url);

const SELF = `node ${q(HERE)}`;

// Each gate's Claude Code hook event and matcher, as its header comment and code describe it: the Bash-only gates
// on Bash; the gates that also read file writes on every write tool; status-claim on Stop; orders-check after a
// write lands. The test pins these and fails when jstack ships a gate that is not here.
const WRITES = "Bash|Write|Edit|MultiEdit|NotebookEdit";
const GATES: Record<string, [string, string | null]> = {
  "archive-not-delete": ["PreToolUse", "Bash"],
  "invariants-commit": ["PreToolUse", "Bash"],
  "keep-paths-in-repo": ["PreToolUse", WRITES],
  "no-in-place-edits": ["PreToolUse", "Bash"],
  "no-paid-route": ["PreToolUse", WRITES],
  "no-scratch-scripts": ["PreToolUse", "Bash"],
  "no-telemetry": ["PreToolUse", WRITES],
  "orders-check": ["PostToolUse", WRITES],
  "relative-paths": ["PreToolUse", "Bash"],
  "scoped-searches": ["PreToolUse", "Bash"],
  "status-claim": ["Stop", null],
};

type Err = { code: string; message: string; fix: string };
type Source = { source: string; readAt: string };
type Data = Record<string, any>;
export type Envelope = { verb: string; exit: number; ok: boolean; data: Data | null; errors: Err[]; sources: Source[] };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const envelope = (verb: string, exit: number, data: Data | null, errors: Err[], sources: Source[]): Envelope => ({ verb, exit, ok: exit === DONE, data, errors, sources });
const err = (code: string, message: string, fix: string): Err => ({ code, message, fix });
const isFile = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

// JSON as jstack has always written it (Python's json.dumps): non-ASCII escaped, so a lock written by an older
// jstack and one written now hold the same bytes.
const ascii = (s: string) => s.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Data)[k])])) : v;
export const dumps = (v: unknown, sorted = false) => ascii(JSON.stringify(sorted ? sortKeys(v) : v, null, 2));

/** Every file in the shared parts, as {path relative to src: sha256}. */
function files(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) {
      if (SKIP.has(d.name)) continue;
      const r = `${rel}/${d.name}`;
      if (r.startsWith("dashboard/") && DASH_TEST.test(d.name)) continue;
      if (d.isDirectory()) walk(r);
      else if (isFile(path.join(src, r))) out[r] = sha(path.join(src, r));
    }
  };
  for (const part of [...PARTS, ...DASH_PARTS]) {
    const st = fs.statSync(path.join(src, part), { throwIfNoEntry: false });
    if (st?.isFile()) out[part] = sha(path.join(src, part));
    else if (st?.isDirectory()) walk(part);
  }
  return out;
}

/** Where a lock entry lives, relative to the kitchen. Older locks hold only kitchen/ entries. */
const dest = (rel: string) => (rel.startsWith("dashboard/") ? rel : `kitchen/${rel}`);
const readLock = (kitchen: string) => JSON.parse(fs.readFileSync(path.join(kitchen, "kitchen", LOCK), "utf8"));
const syncCmd = (src: string, kitchen: string) => `${SELF} sync --from ${q(src)} --to ${q(kitchen)}`;
// The next step is to land the edit in jstack, then sync it back out.
const edited = (kitchen: string, rel: string, src: string) =>
  err("edited-in-place", `${dest(rel)} differs from ${LOCK}; land the change in jstack first`, `cp ${q(path.join(kitchen, dest(rel)))} ${q(path.join(src, rel))}`);

// Requirement: SYNC-1 A copy edited in place is refused, never overwritten
// check MUST exit 3 naming each copied file that differs from jstack.lock or is gone, and sync MUST
// refuse, writing nothing, rather than copy over a local edit. The fix lands the edit in jstack first.
// Scenario: WHEN a kitchen's copy of a gate is edited THEN check and sync refuse and the edit stays.
// Relied on: SYNC-1 an edit in place is refused and never overwritten
export function check(kitchenDir: string): Envelope {
  const kitchen = path.resolve(kitchenDir);
  const lockPath = path.join(kitchen, "kitchen", LOCK);
  const sources = [{ source: lockPath, readAt: now() }];
  let lock: Data;
  try {
    lock = readLock(kitchen);
    if (!lock.files || typeof lock.files !== "object") throw new Error("it has no files");
  } catch (e) {
    return envelope("check", COULD_NOT_RUN, null, [err("no-lock", `cannot read ${lockPath}: ${(e as Error).message}`, `${SELF} sync --from <jstack dir> --to ${q(kitchen)}`)], sources);
  }
  // sync stores where jstack was, relative to the kitchen, so the fix is exact.
  const src = lock.from ? path.join(kitchen, lock.from) : "<jstack dir>";
  const errors: Err[] = [];
  const drifted: string[] = [];
  for (const [rel, want] of Object.entries(lock.files as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const f = path.join(kitchen, dest(rel));
    if (!isFile(f)) errors.push(err("deleted-in-place", `${dest(rel)} is in ${LOCK} but missing`, syncCmd(src, kitchen)));
    else if (sha(f) !== want) errors.push(edited(kitchen, rel, src));
    else continue;
    drifted.push(dest(rel));
  }
  const data = { version: lock.version ?? null, files: Object.keys(lock.files).length, drifted };
  return envelope("check", errors.length ? REFUSED : DONE, data, errors, sources);
}

// Requirement: SYNC-2 Only committed jstack is copied
// sync MUST refuse when jstack's shared parts have uncommitted changes, copying nothing.
// Scenario: WHEN a shared part has an uncommitted edit THEN sync refuses and the kitchen is untouched.
// Relied on: SYNC-2 an uncommitted jstack is refused and nothing copied
//
// Requirement: SYNC-3 A dry run lists the change and writes nothing
// sync --dry-run SHALL list what it would add, change and remove, and any refusal, and MUST NOT write.
// Scenario: WHEN a dry run follows a change in jstack THEN it lists the change and the kitchen and lock stay as they were.
// Relied on: SYNC-3 a dry run lists the change and writes nothing
//
// Requirement: SYNC-4 The kitchen's own display files are never written
// sync MUST NOT write the kitchen's dash.config.ts, adapters/ or modules/<kitchen>/, on the first
// sync or any later one.
// Scenario: WHEN jstack's display core changes THEN sync updates it and the kitchen's own files stay as they were.
// Relied on: SYNC-4 the display lands in dashboard/ and the kitchen's files are never touched
export function sync(srcDir: string, kitchenDir: string, allowUncommitted = false, dryRun = false): Envelope {
  const src = path.resolve(srcDir);
  const kitchen = path.resolve(kitchenDir);
  const sources = [{ source: src, readAt: now() }];
  if (!fs.statSync(kitchen, { throwIfNoEntry: false })?.isDirectory())
    return envelope("sync", COULD_NOT_RUN, null, [err("no-kitchen", `${kitchen} is not a directory`, `mkdir -p ${q(kitchen)}`)], sources);
  const next = files(src);
  if (!Object.keys(next).length)
    return envelope("sync", COULD_NOT_RUN, null, [err("no-jstack", `${src} has none of ${PARTS.join(", ")}`, syncCmd("<jstack dir>", kitchen))], sources);
  // The lock holds hashes, not a commit, so a copy of unfinished work would pass for jstack.
  // Outside git (a downloaded release) there is nothing to check.
  const parts = [...PARTS, ...DASH_PARTS].filter((p) => fs.existsSync(path.join(src, p)));
  const dirty = spawnSync("git", ["-C", src, "status", "--porcelain", "--untracked-files=all", "--", ...parts], { encoding: "utf8" });
  if (dirty.status === 0 && dirty.stdout.trim() && !allowUncommitted) {
    const changed = dirty.stdout.split("\n").filter(Boolean).map((l) => l.slice(3));
    return envelope("sync", REFUSED, null, [err("jstack-uncommitted", `${src} has uncommitted changes: ${changed.join(", ")}`, `git -C ${q(src)} status --short`)], sources);
  }
  const base = path.join(kitchen, "kitchen");
  let old: Record<string, string> = {};
  try {
    old = readLock(kitchen).files;
    sources.push({ source: path.join(base, LOCK), readAt: now() });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }

  // A target whose content is neither what jstack last shipped nor what it ships now holds a local edit.
  // Copying over it would lose that edit.
  const errors: Err[] = [];
  for (const rel of [...new Set([...Object.keys(old), ...Object.keys(next)])].sort()) {
    const f = path.join(kitchen, dest(rel));
    if (!isFile(f)) continue;
    const have = sha(f);
    if (have === old[rel] || have === next[rel]) continue;
    if (rel in old) errors.push(edited(kitchen, rel, src));
    else errors.push(err("kitchen-file-in-the-way", `${dest(rel)} is the kitchen's own file and jstack now ships one there`, `mv ${q(f)} ${q(`${f}.kitchen`)}`));
  }
  if (errors.length) return envelope("sync", REFUSED, null, errors, sources);

  const added = Object.keys(next).filter((r) => !(r in old)).sort();
  const changed = Object.keys(next).filter((r) => r in old && next[r] !== old[r]).sort();
  const removed = Object.keys(old).filter((r) => !(r in next)).sort();
  const vfile = path.join(src, "VERSION");
  const listing = `{${Object.keys(next).sort().map((k) => `${JSON.stringify(k)}: ${JSON.stringify(next[k])}`).join(", ")}}`;
  const version = isFile(vfile) ? fs.readFileSync(vfile, "utf8").trim() : `sha256:${createHash("sha256").update(ascii(listing)).digest("hex").slice(0, 12)}`;
  const data = { version, added, changed, removed, unchanged: Object.keys(next).length - added.length - changed.length, dryRun };
  if (dryRun) return envelope("sync", DONE, data, [], sources);
  for (const rel of Object.keys(next)) {
    const f = path.join(kitchen, dest(rel));
    if (isFile(f) && sha(f) === next[rel]) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.jstack-tmp`;
    fs.copyFileSync(path.join(src, rel), tmp);
    fs.chmodSync(tmp, fs.statSync(path.join(src, rel)).mode & 0o777);
    fs.renameSync(tmp, f);
  }
  // Safe: the check above proved each copy is unedited jstack content.
  for (const rel of removed) fs.rmSync(path.join(kitchen, dest(rel)), { force: true });

  const lock = { version, from: path.relative(kitchen, src) || ".", files: next };
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, `${LOCK}.tmp`), `${dumps(lock, true)}\n`);
  fs.renameSync(path.join(base, `${LOCK}.tmp`), path.join(base, LOCK));
  return envelope("sync", DONE, data, [], sources);
}

// Requirement: SYNC-5 Every gate is wired once under its matcher, and nothing else moves
// hooks SHALL wire every gate jstack ships under its event and matcher, leave every other entry in
// settings.json alone, and change nothing on a second run.
// Scenario: WHEN hooks runs twice on a settings file with the kitchen's own hooks THEN each gate is there once and the rest is unchanged.
// Relied on: SYNC-5 wires every gate under its matcher once and leaves the rest
/** Merge the copied gates into <kitchen>/.claude/settings.json, leaving every other entry alone. */
export function hooks(kitchenDir: string, dryRun = false): Envelope {
  const kitchen = path.resolve(kitchenDir);
  const gatesDir = path.join(kitchen, "kitchen", "hooks");
  const file = path.join(kitchen, ".claude", "settings.json");
  const sources = [{ source: gatesDir, readAt: now() }];
  const gates = Object.keys(GATES)
    .filter((g) => isFile(path.join(gatesDir, `${g}.sh`)))
    .sort();
  if (!gates.length)
    return envelope("hooks", COULD_NOT_RUN, null, [err("no-gates", `${gatesDir} has none of jstack's gates`, `${SELF} sync --from <jstack dir> --to ${q(kitchen)}`)], sources);
  const added: { gate: string; event: string; matcher: string | null }[] = [];
  const wired: string[] = [];
  let settings: Data;
  try {
    const exists = fs.existsSync(file);
    settings = exists ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    if (exists) sources.push({ source: file, readAt: now() });
    const map = (v: unknown, what: string) => {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${what} is not an object`);
      return v as Data;
    };
    const list = (v: unknown, what: string) => {
      if (!Array.isArray(v)) throw new Error(`${what} is not a list`);
      return v as Data[];
    };
    for (const gate of gates) {
      const [event, matcher] = GATES[gate];
      const cmd = `$CLAUDE_PROJECT_DIR/kitchen/hooks/${gate}.sh`;
      const byEvent = map((map(settings, "settings").hooks ??= {}), "hooks");
      const entries = list((byEvent[event] ??= []), `hooks.${event}`);
      let entry = entries.find((e) => (map(e, `a hooks.${event} entry`).matcher || null) === matcher);
      if (!entry) {
        entry = matcher ? { matcher, hooks: [] } : { hooks: [] };
        entries.push(entry);
      }
      const hs = list(entry.hooks, `hooks.${event}[].hooks`);
      if (hs.some((h) => h?.command === cmd)) {
        wired.push(gate);
        continue;
      }
      hs.push({ type: "command", command: cmd });
      added.push({ gate, event, matcher });
    }
  } catch (e) {
    const fix = `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' ${q(file)}`;
    return envelope("hooks", COULD_NOT_RUN, null, [err("bad-settings", `cannot merge into ${file}: ${(e as Error).message}`, fix)], sources);
  }
  if (added.length && !dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.jstack-tmp`, `${dumps(settings)}\n`);
    fs.renameSync(`${file}.jstack-tmp`, file);
  }
  return envelope("hooks", DONE, { runtime: "claude-code", settings: file, added, wired, dryRun }, [], sources);
}

// Requirement: SYNC-6 The git gates are wired as core.hooksPath, and the kitchen's own hooks still run
// hooks --runtime git SHALL set core.hooksPath to the kitchen's git-hooks folder (kitchen/git-hooks, or
// jstack/git-hooks in jstack's own repo), keep the path it replaces in jstack.hooks.chain so those hooks still
// run after jstack's, and change nothing on a second run.
// Scenario: WHEN a kitchen with its own .githooks runs hooks --runtime git twice THEN core.hooksPath is kitchen/git-hooks and .githooks still runs.
// Relied on: SYNC-6 wires git's hooks path once and keeps the kitchen's own hooks running
/** Point git at the gates: core.hooksPath, keeping the path it had in jstack.hooks.chain. */
export function gitHooks(kitchenDir: string, dryRun = false): Envelope {
  const kitchen = path.resolve(kitchenDir);
  const sources = [{ source: kitchen, readAt: now() }];
  const dir = ["kitchen/git-hooks", "jstack/git-hooks"].find((d) => isFile(path.join(kitchen, d, "gate.ts")));
  if (!dir) return envelope("hooks", COULD_NOT_RUN, null, [err("no-git-hooks", `${kitchen} has no kitchen/git-hooks/`, `${SELF} sync --from <jstack dir> --to ${q(kitchen)}`)], sources);
  const git = (...args: string[]) => spawnSync("git", ["-C", kitchen, ...args], { encoding: "utf8" });
  const top = git("rev-parse", "--show-toplevel");
  if (top.status !== 0 || fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(kitchen))
    return envelope("hooks", COULD_NOT_RUN, null, [err("not-a-repo", `${kitchen} is not the top of a git repo`, `git -C ${q(kitchen)} rev-parse --show-toplevel`)], sources);
  const was = git("config", "--get", "core.hooksPath").stdout.trim() || null;
  const chain = was && was !== dir ? was : git("config", "--get", "jstack.hooks.chain").stdout.trim() || null;
  const changed = was !== dir;
  if (changed && !dryRun) {
    if (was) git("config", "jstack.hooks.chain", was);
    git("config", "core.hooksPath", dir);
  }
  return envelope("hooks", DONE, { runtime: "git", hooksPath: dir, was, chain, changed, dryRun }, [], sources);
}

// --- card: the agent's side of the board ----------------------------------------------------------------

// Requirement: FIX-1 A refusal's fix line is a command that would succeed
// A card refusal's fix line SHALL be the next command to run, one that succeeds as things stand, and MUST NOT be the
// refused command again: it is the step that clears the refusal (bring an archived card back, take a ready card, see
// the uncommitted edits, undo the later change first), or, when no command clears it, the one that shows the card as
// it is now. A file or folder that cannot be read gets the command that lists the nearest one there.
// Scenario: WHEN card edit names an archived card, a check it does not have or a suggestion that is no check THEN each fix line exits 0, and once the card is brought back the edit goes through.
// Scenario: WHEN an agent claims a ready card it has not taken, or the chef changes a card with uncommitted edits THEN the fix takes the card, or shows the edits.
// Relied on: FIX-1 every refusal's fix line is a command that would succeed, never the refused one
/** A card verb that cannot run (exit 2) or that the rules refuse (exit 3). `fix` is the next command. */
class CardError extends Error {
  code: string;
  fix: string;
  constructor(code: string, message: string, fix = "") {
    super(message);
    this.code = code;
    this.fix = fix;
  }
}
const REFUSALS = ["not-ready", "not-taken", "not-yours", "verified", "unclaimed", "not-doing", "archived", "card-locked", "card-changed", "card-dirty", "commit-refused", "self-verify", "not-landed", "untasted", "refused"];

type Lib = { card: typeof CardModule; rules: typeof RulesModule; store: typeof StoreModule };
let lib: Lib;

/** The executive chef's verbs, each needing --chef (CARD-5): cooks only take, claim, review, propose, suggest and log. */
const CHEF_VERBS = ["merge", "move", "edit", "archive", "priority", "size", "split", "decide", "undo"];
/** The card library: dashboard/core/cards/ beside jstack's cli/, or in the kitchen's dashboard/ beside kitchen/cli/. */
async function cardLibrary(): Promise<Lib> {
  const top = path.dirname(path.dirname(HERE));
  const dash = [path.join(top, "dashboard"), path.join(path.dirname(top), "dashboard")].find((d) => isFile(path.join(d, "core", "cards", "store.ts")));
  if (!dash) throw new CardError("no-card-library", `no dashboard/core/cards/ beside ${top}`, `${SELF} sync --from <jstack dir> --to <kitchen dir>`);
  const load = (f: string) => import(pathToFileURL(path.join(dash, "core", "cards", f)).href);
  try {
    const [card, rules, store] = await Promise.all([load("card.ts"), load("rules.ts"), load("store.ts")]);
    return { card, rules, store };
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ERR_MODULE_NOT_FOUND")) throw e;
    throw new CardError("no-card-library", `the card library cannot load: ${e.message.split("\n")[0]}`, `npm --prefix ${q(dash)} install`);
  }
}

const summary = (c: Card, rel: string) => ({
  id: c.id,
  title: c.title,
  area: c.area,
  status: c.status,
  owner: c.owner,
  agent: c.agent,
  estimate: c.estimate,
  priority: c.priority,
  updated: c.updated,
  archived: c.archived,
  path: rel,
  acceptance: { items: c.acceptance.length, claimed: c.acceptance.filter((i) => i.claim).length, verified: c.acceptance.filter((i) => i.verified?.result === "pass").length },
});

/** The cards' sort: area folder, then the ID's prefix and number. */
const order = (rel: string): [string, string, number] => {
  const id = path.basename(rel, ".md");
  const cut = id.lastIndexOf("-");
  return [rel.split("/")[1], id.slice(0, cut), Number(id.slice(cut + 1))];
};
const byOrder = (a: string, b: string) => {
  const [x, y] = [order(a), order(b)];
  return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] - y[2];
};

/** The card's file, relative to the kitchen: the first `.plans/<area>/cards/<id>.md`, by area. */
function find(root: string, id: string, fix: (rest: string) => string): string {
  if (!lib.card.ID.test(id)) throw new CardError("bad-id", `${id} is not a card id (like PS-12)`, fix("card list"));
  const plans = fs.statSync(path.join(root, ".plans"), { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(path.join(root, ".plans"), { withFileTypes: true }) : [];
  const areas = plans.filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const area = areas.find((a) => isFile(path.join(root, ".plans", a, "cards", `${id}.md`)));
  if (!area) throw new CardError("no-card", `no card ${id} under .plans/*/cards/`, fix("card list"));
  return `.plans/${area}/cards/${id}.md`;
}

export type CardArgs = {
  id?: string;
  item?: string;
  text?: string[];
  agent?: string;
  result?: string;
  evidence?: string;
  note?: string;
  ready?: boolean;
  title?: string;
  body?: string;
  priority?: string;
  slice?: string[];
  /** Each --check with its metric: the --command after it, or --how look. */
  checks?: Check[];
  estimate?: string;
  confidence?: string;
  why?: string;
  /** card edit's --check, --how, --command and --why: a new metric for each acceptance item or open suggested check. */
  metrics?: Metric[];
  words?: string;
  /** The executive chef's name, for his verbs (CARD-5). */
  chef?: string;
  back?: boolean;
  keep?: string;
  /** card verify's commit to run the checks at. */
  at?: string;
};
/** One --check of card edit, with the --how, --command and --why after it. */
type Metric = { check: string; how?: string; command?: string; why?: string };

/** A card's slices section: a heading, then one line each. */
const slicesOf = (slice: string[]) => `## Slices\n\n${slice.map((s) => `- ${s.trim()}`).join("\n")}`;
const SLICES = /^## Slices\n\n(?:- .*(?:\n|$))*/m;

/** A proposed card's words: the agent's body, its slices, and the priority it proposes, which only the chef sets. */
function proposal(a: CardArgs): string {
  const parts = [a.body?.trim(), a.slice?.length ? slicesOf(a.slice) : "", a.priority ? `Proposed priority: ${a.priority}. The chef sets it.` : ""].filter(Boolean);
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

/** The words an agent suggests for a card: --words (with any --slice) as a whole new body, or --slice alone as a
 *  new slices section in the card's own words. */
function suggestedWords(a: CardArgs, body: string): string {
  if (a.words !== undefined) return proposal({ body: a.words, slice: a.slice });
  const section = `${slicesOf(a.slice ?? [])}\n`;
  return SLICES.test(body) ? body.replace(SLICES, section) : `${body.trimEnd()}${body.trim() ? "\n\n" : ""}${section}`;
}

// Requirement: CARD-8 A cook's card verbs reach the kitchen's cards from its station
// A card verb run with no --kitchen SHALL work the cards of the kitchen it runs in: from inside a station, the
// main checkout's, as the cards live in .plans/, which git ignores, so no station has them.
// Scenario: WHEN a cook runs card show from its station THEN it reads the card in the main checkout.
// Relied on: CARD-8 card show and log from a station work the main checkout's cards
/** The kitchen "here" names: `cwd`, or in a station (a worktree of the main checkout) the same folder in the main
 *  checkout. A submodule's or a plain folder's here stays itself. */
function hereKitchen(cwd: string): string {
  const r = gitAt(cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
  if (r.status !== 0) return cwd;
  const [tree, common] = r.stdout.trim().split("\n");
  const main = path.dirname(common);
  if (path.basename(common) !== ".git" || tree === main) return cwd;
  return path.join(main, path.relative(tree, fs.realpathSync(cwd)));
}

/** The agent's side of a card. `a` holds the verb's arguments. */
export async function card(verb: string, kitchen: string, a: CardArgs): Promise<Envelope> {
  const root = kitchen === "." ? hereKitchen(process.cwd()) : path.resolve(kitchen);
  const name = `card ${verb}`;
  const sources: Source[] = [];
  const fix = (rest: string) => `${SELF} ${rest}${kitchen === "." ? "" : ` --kitchen ${q(kitchen)}`}`;
  try {
    lib ??= await cardLibrary();
    if (verb === "list") {
      const { cards, problems } = await lib.store.loadCards(root);
      const read = [...cards.map((c) => c.file), ...problems.map((p) => p.file)].filter((f) => lib.card.ID.test(path.basename(f, ".md"))).sort(byOrder);
      for (const f of read) sources.push({ source: f, readAt: now() });
      const errors = problems
        .filter((p) => lib.card.ID.test(path.basename(p.file, ".md")))
        .sort((x, y) => byOrder(x.file, y.file))
        .map((p) => err("bad-card", `${p.file}: ${p.why}`, `git diff -- ${q(p.file)}`));
      const rows = cards
        .sort((x, y) => byOrder(x.file, y.file))
        // An archived card is put away: never one for an agent to take.
        .filter((c) => !a.ready || (c.status === "ready" && !c.archived))
        .map((c) => summary(c, c.file));
      return envelope(name, errors.length ? ISSUES : DONE, { cards: rows }, errors, sources);
    }
    if (verb === "propose") {
      // An agent's card is an idea with its agent set: the chef refines it, sets its priority and moves it on.
      const who = a.agent?.trim() ?? "";
      if (!who || /[\r\n]/.test(who)) throw new CardError("bad-text", "the agent's name must be one line of text", fix("card propose --help"));
      const estimate = a.estimate === undefined ? undefined : { range: a.estimate, confidence: a.confidence as CardModule.Confidence | undefined, why: a.why };
      const c = await lib.store.create(root, { area: a.id ?? "", title: a.title ?? "", body: proposal(a), checks: a.checks, estimate }, { kind: "agent", name: who });
      sources.push({ source: c.file, readAt: now() });
      return envelope(name, DONE, { ...summary(c, c.file), did: c.log[0].text }, [], sources);
    }
    // The executive chef's verbs: every change the chef makes on the board but a verdict, each signed as the
    // executive chef, so the board's History shows it and the chef can undo it (CARD-5).
    if (CHEF_VERBS.includes(verb)) {
      const chef = a.chef?.trim() ?? "";
      if (!chef || /[\r\n]/.test(chef)) throw new CardError("bad-text", "the executive chef's name must be one line of text", fix(`card ${verb} --help`));
      const who = { kind: "chef" as const, name: chef };
      const many = (cards: Card[]) => {
        for (const c of cards) sources.push({ source: c.file, readAt: now() });
        return envelope(name, DONE, { cards: cards.map((c) => summary(c, c.file)), did: cards.map((c) => `${c.id} ${c.log[c.log.length - 1].text}`).join("; ") }, [], sources);
      };
      // A refused undo names the later change to undo first (`first`): its fix is that undo, not this one again.
      if (verb === "undo")
        return many(
          await lib.store.undo(root, a.id ?? "", who).catch((e) => {
            throw e instanceof lib.rules.Refused && e.first ? new CardError(e.code ?? "refused", e.message, fix(`card undo ${e.first} --chef ${q(chef)}`)) : e;
          }),
        );
      const id = a.id as string;
      const rel = find(root, id, fix);
      sources.push({ source: rel, readAt: now() });
      if (verb === "merge") return many(await lib.store.merge(root, id, (find(root, a.item ?? "", fix), a.item as string), who));
      const was = await lib.store.loadCard(root, id);
      if (verb === "split")
        return many(await lib.store.split(root, id, { title: a.title ?? "", body: a.words ?? "", keep: a.keep === undefined ? undefined : { was: was.body, to: a.keep } }, who));
      const to = a.item ?? "";
      const choose = (what: string, from: readonly string[]) => {
        if (!from.includes(to)) throw new CardError("bad-text", `${to} is not a ${what}: choose from ${from.join(", ")}`, fix(`card ${verb} --help`));
      };
      if (verb === "move") choose("lane", lib.card.STATUSES);
      if (verb === "priority") choose("priority", [...lib.card.PRIORITIES, "none"]);
      // The chef and the docs say "accepted" and "rejected" as often as "accept" and "reject": either is the verdict.
      const verdict = ({ accept: "accepted", accepted: "accepted", reject: "rejected", rejected: "rejected" } as const)[a.text?.[1] ?? ""];
      if (verb === "decide" && !verdict) throw new CardError("bad-text", "say accept, accepted, reject or rejected", fix("card decide --help"));
      // card edit --check: a new metric for each check named, in the same commit as any new title or words. A test
      // is a command that proves it.
      const metrics: Action[] = (a.metrics ?? []).map((m) => {
        const how = m.how ?? (m.command !== undefined ? "command" : undefined);
        if (!how) throw new CardError("bad-text", `say how ${m.check} is proved: --how command, test or look`, fix("card edit --help"));
        return { do: "metric", check: m.check, how: how === "look" ? "look" : "command", command: m.command ?? null, why: m.why };
      });
      const actions: Action[] =
        verb === "move"
          ? [was.status === "idea" && to === "ready" ? { do: "approve" } : { do: "move", to: to as CardModule.Status }]
          : verb === "edit"
            ? [...(a.title !== undefined ? [{ do: "edit" as const, field: "title" as const, was: was.title, to: a.title }] : []), ...(a.words !== undefined ? [{ do: "edit" as const, field: "body" as const, was: was.body, to: a.words }] : []), ...metrics]
            : verb === "archive"
              ? [{ do: "archive", archived: !a.back }]
              : verb === "priority"
                ? [{ do: "priority", priority: to === "none" ? null : (to as CardModule.Priority) }]
                : verb === "size"
                  ? [{ do: "estimate", range: to }]
                  : [{ do: "decide", suggestion: to, state: verdict! }];
      const c = await lib.store.change(root, id, actions, who);
      return envelope(name, DONE, { ...summary(c, rel), did: c.log.slice(was.log.length).map((l) => l.text).join("; ") }, [], sources);
    }
    const id = a.id as string;
    const rel = find(root, id, fix);
    sources.push({ source: rel, readAt: now() });
    const seen = await lib.store.loadCard(root, id);
    if (verb === "show") {
      const { file: _, ...c } = seen;
      return envelope(name, DONE, { ...c, path: rel }, [], sources);
    }
    if (verb === "verify") return await verify(root, seen, a, fix, sources);

    // The checks below run holding the card's lock, on the card as it is then; the library applies the change.
    const line = (text: string | undefined, what: string) => {
      if (!text?.trim() || /[\r\n]/.test(text)) throw new CardError("bad-text", `${what} must be one line of text`);
      return text.trim();
    };
    const working = (c: Card) => {
      if (!["doing", "review"].includes(c.status) || !c.agent)
        throw new CardError("not-taken", `${c.id} is ${c.status}; take it first`, fix(c.status !== "ready" ? `card show ${c.id}` : `card take ${c.id} ${a.agent ? `--agent ${q(a.agent)}` : "--help"}`));
      if (c.agent !== who) throw new CardError("not-yours", `${c.id} is ${c.agent}'s card`, fix("card list --ready"));
    };
    const item = (c: Card) => {
      const i = c.acceptance.find((x) => x.id === a.item);
      if (!i) throw new CardError("no-item", `${c.id} has no acceptance item ${a.item}`, fix(`card show ${c.id}`));
      return i;
    };
    /** Who writes a suggestion or log line: --agent, else the card's agent. */
    const by = (c: Card) => {
      if (!(a.agent || c.agent)) throw new CardError("no-agent", `${c.id} has no agent; say who you are`, fix(`card ${verb} ${c.id} --agent <name> <text>`));
      line(a.agent || c.agent || "", "the agent's name");
      if ((a.agent || c.agent)?.trim() !== who) throw new CardError("not-yours", `${c.id} is ${c.agent}'s card`, fix("card list --ready"));
    };
    const words = (a.text ?? []).join(" ");
    const who = (verb === "take" ? a.agent?.trim() : verb === "suggest" || verb === "log" ? (a.agent || seen.agent)?.trim() : a.agent || seen.agent) ?? "";
    const plans: Record<string, { check: (c: Card) => void; action: Action }> = {
      take: {
        check: (c) => {
          if (c.status !== "ready") throw new CardError("not-ready", `${c.id} is ${c.status}; agents take only ready cards`, fix("card list --ready"));
          line(a.agent, "the agent's name");
        },
        action: { do: "move", to: "doing" },
      },
      claim: {
        check: (c) => {
          working(c);
          const i = item(c);
          if (i.verified?.result === "pass") throw new CardError("verified", `${a.item} is already verified pass by ${i.verified.by}`, fix(`card show ${c.id}`));
          line(a.evidence, "evidence");
          line(a.note, "the note");
        },
        action: { do: "claim", item: a.item ?? "", result: a.result as "pass" | "fail", evidence: a.evidence ?? "", note: a.note?.trim() },
      },
      // A suggestion is one of: checks for an idea card (as propose --check makes them), an estimate of its size,
      // or a change in words.
      suggest: a.checks?.length
        ? { check: by, action: { do: "suggestChecks", checks: a.checks } }
        : a.words !== undefined || a.slice?.length
          ? { check: by, action: { do: "suggestWords", text: suggestedWords(a, seen.body) } }
        : a.estimate !== undefined
          ? { check: by, action: { do: "estimate", range: a.estimate, confidence: a.confidence as CardModule.Confidence | undefined, why: a.why } }
          : {
              check: (c) => {
                by(c);
                line(words, "a suggestion");
              },
              action: { do: "suggest", text: words },
            },
      review: {
        check: (c) => {
          working(c);
          if (c.status !== "doing") throw new CardError("not-doing", `${c.id} is ${c.status}, not doing`, fix(`card show ${c.id}`));
          const missing = c.acceptance.filter((i) => !i.claim).map((i) => i.id);
          if (missing.length)
            throw new CardError("unclaimed", `${c.id} has no claim yet for ${missing.join(", ")}`, fix(`card claim ${c.id} ${missing[0]} --help`));
        },
        action: { do: "move", to: "review" },
      },
      log: {
        check: (c) => {
          by(c);
          line(words, "a log line");
        },
        action: { do: "log", text: words },
      },
    };
    const plan = plans[verb];
    const c = await lib.store.change(root, id, plan.action, { kind: "agent", name: who }, { check: plan.check });
    return envelope(name, DONE, { ...summary(c, rel), did: c.log[c.log.length - 1].text }, [], sources);
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    const code = "code" in e && typeof e.code === "string" ? e.code : undefined;
    if (e instanceof CardError || (lib && e instanceof lib.rules.Refused)) {
      const c = code ?? "refused";
      const refused = REFUSALS.includes(c);
      const given = e instanceof CardError ? e.fix : "";
      const file = sources[0]?.source;
      // A refusal's fix clears it, or shows the card as it is now: never the refused command again (FIX-1).
      const next =
        c === "archived"
          ? CHEF_VERBS.includes(verb) ? fix(`card archive ${q(a.id ?? "")} --back --chef ${q(a.chef?.trim() ?? "")}`) : fix("card list --ready")
          : c === "card-dirty" || c === "bad-card"
            ? `git${kitchen === "." ? "" : ` -C ${q(kitchen)}`} diff -- ${q(file ?? ".plans")}`
            : file ? fix(`card show ${q(a.id ?? "")}`) : fix("card list");
      const f = given || (refused || c === "bad-card" ? next : `${SELF} card ${verb} --help`);
      return envelope(name, refused ? REFUSED : COULD_NOT_RUN, null, [err(c, e.message, f)], sources);
    }
    if (code && /^E[A-Z]+$/.test(code)) {
      // The nearest file or folder that is there, listed by itself: ls never reads into it.
      let there = path.resolve(root, (e as NodeJS.ErrnoException).path ?? ".");
      while (!fs.existsSync(there)) there = path.dirname(there);
      return envelope(name, COULD_NOT_RUN, null, [err("unreadable", e.message, `ls -ld ${q(there)}`)], sources);
    }
    throw e;
  }
}

// Requirement: VERIFY-1 A command check verifies itself at a landed commit a taster passed
// `card verify <ID> [aN] --agent <name> [--at <commit>]` SHALL run each command check with no verdict yet (or aN
// alone) in a clean worktree of the commit, which MUST be on main and named by a taster's PASS (TASTE-1), and SHALL
// write each one whose command passes verified pass, signed as the agent, with no owner key. A look check MUST stay
// the chef's, and a name that worked the card or claimed the check MUST NOT verify it (rules.ts, apply).
// Scenario: WHEN a check's command passes at a landed commit a taster passed THEN it is verified pass, by the agent.
// Relied on: VERIFY-1 a command check whose command passes at a tasted landed commit is verified pass, signed as the agent
// Relied on: VERIFY-1 nothing is verified at a commit no taster passed, off main, by the cook who worked it, or on a look check
//
// Requirement: VERIFY-2 A failing command leaves its check unverified, its output the reason
// A check whose command fails at the commit SHALL stay unverified, the card's log SHALL say so with the end of the
// command's output, and the verb SHALL exit 1 naming the check.
// Scenario: WHEN a check's command fails THEN it stays unverified and its log line holds the output.
// Relied on: VERIFY-2 a failing command leaves its check unverified, with its output as the reason
/** card verify: runs a card's command checks at a landed commit a taster passed, and writes what they say. */
async function verify(root: string, seen: Card, a: CardArgs, fix: (rest: string) => string, sources: Source[]): Promise<Envelope> {
  const who = a.agent?.trim() ?? "";
  if (!who || /[\r\n]/.test(who)) throw new CardError("bad-text", "the agent's name must be one line of text", fix("card verify --help"));
  const ref = a.at ?? MAIN;
  const at = gitAt(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();
  if (!at) throw new CardError("bad-text", `${ref} is not a commit in ${root}`, fix("card verify --help"));
  const short = at.slice(0, 12);
  const again = fix(`card verify ${seen.id}${a.item ? ` ${a.item}` : ""} --agent ${q(who)} --at ${short}`);
  if (gitAt(root, "merge-base", "--is-ancestor", at, MAIN).status !== 0) throw new CardError("not-landed", `${short} is not on ${MAIN}: a check is verified at a landed commit`, again);
  if (!passes(root).some((p) => at.startsWith(p)))
    throw new CardError("untasted", `no taster's PASS names ${short}: a taster who did not cook it writes \`PASS ${short}\` as the first line of ${LANES}/<lane>/verdict.md`, again);
  const one = a.item ? seen.acceptance.find((i) => i.id === a.item) : undefined;
  if (a.item && !one) throw new CardError("no-item", `${seen.id} has no acceptance item ${a.item}`, fix(`card show ${seen.id}`));
  if (one?.verified) throw new CardError("verified", `${one.id} is already verified ${one.verified.result} by ${one.verified.by}`, fix(`card show ${seen.id}`));
  const checks = one ? [one] : seen.acceptance.filter((i) => i.how === "command" && !i.verified);
  const actor = { kind: "agent" as const, name: who };
  // The rules refuse a look check or the cook's own card here, before any command runs.
  for (const i of checks) lib.rules.apply(seen, { do: "verify", item: i.id, result: "pass" }, actor, now());
  if (!checks.length) return envelope("card verify", DONE, { ...summary(seen, seen.file), did: "nothing to verify: every command check has its verdict" }, [], sources);

  // A clean copy of the commit, so the tree's own edits decide nothing; the checkout's dependencies are linked in,
  // as jstack/test.sh --at does.
  const wt = path.join(root, ".scratch", "at.noindex", `${at}-${process.pid}`);
  if (gitAt(root, "worktree", "add", "--quiet", "--detach", wt, at).status !== 0) throw new CardError("unreadable", `git cannot check out ${short} in ${wt}`, again);
  let ran: { id: string; ok: boolean; out: string }[];
  try {
    for (const nm of ["node_modules", "jstack/dashboard/node_modules", "dashboard/node_modules"])
      if (fs.existsSync(path.join(root, nm)) && fs.existsSync(path.dirname(path.join(wt, nm))) && !fs.existsSync(path.join(wt, nm))) fs.symlinkSync(path.join(root, nm), path.join(wt, nm));
    ran = checks.map((i) => {
      const r = spawnSync("bash", ["-c", i.command as string], { cwd: wt, encoding: "utf8", maxBuffer: 64 << 20 });
      return { id: i.id, ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    });
  } finally {
    gitAt(root, "worktree", "remove", "--force", wt);
  }
  // The end of a failing command's output, as one line the log can hold.
  const tail = (out: string) => out.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).slice(-3).join(" / ").slice(-200) || "no output";
  const actions: Action[] = ran.map((r) =>
    r.ok ? { do: "verify", item: r.id, result: "pass", note: `its command passed at ${short}, which a taster passed` } : { do: "log", text: `${r.id} stays unverified: its command failed at ${short}: ${tail(r.out)}` },
  );
  const c = await lib.store.change(root, seen.id, actions, actor);
  const failed = ran.filter((r) => !r.ok).map((r) => err("command-failed", `${r.id} stays unverified: its command failed at ${short}: ${tail(r.out)}`, again));
  return envelope("card verify", failed.length ? ISSUES : DONE, { ...summary(c, c.file), did: c.log.slice(seen.log.length).map((l) => l.text).join("; ") }, failed, sources);
}

// --- station: each cook's own working copy, with a lease ----------------------------------------------
//
// Cooks sharing one checkout deleted each other's files, blocked each other's commits and passed checks on
// uncommitted work (work/faults.tsv, verified-in-dirty-checkout). So each slice gets a station: a worktree at
// .stations/<slice>, a hidden folder git ignores, on the branch slice/<slice> made from main. A branch rather than
// a detached head, so the slice's commits stay reachable once the worktree is gone, and the executive chef lands
// the slice by name (executive-chef/playbooks/integrate.md).
//
// A submodule the main checkout has initialised gets its own worktree inside the station, on the submodule's own
// slice/<slice> made from the commit the station's gitlink names. So the station's submodule commits go into the
// main checkout's submodule object store, and landing one is a fast-forward there, never a fetch from a stray clone.
//
// The lease lives in the station's own git metadata (.git/worktrees/<slice>/jstack-lease.json): the station's
// sandbox lets its cook read it, and it goes when the worktree does. The file names the holder and every cook that
// ever held it; its mtime is the heartbeat. A beat only touches the mtime, so it can never write back a holder that
// reclaim has just taken away.
const STATIONS = ".stations";
const MAIN = "main";
const LEASE_FILE = "jstack-lease.json";
type Lease = { slice: string; holder: string | null; since: string; history: string[] };
type Station = { slice: string; dir: string; head: string; branch: string | null };
export type StationArgs = { slice?: string; holder?: string; cwd?: string };

/** A station verb that cannot run (exit 2) or is refused (exit 3). `fix` is the next command. */
class StationError extends Error {
  exit: number;
  code: string;
  fix: string;
  constructor(exit: number, code: string, message: string, fix: string) {
    super(message);
    this.exit = exit;
    this.code = code;
    this.fix = fix;
  }
}

/** The main checkout's root, from anywhere in it or in one of its stations. */
function repoRoot(cwd: string): string {
  const r = gitAt(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const common = r.stdout.trim();
  if (r.status !== 0 || path.basename(common) !== ".git")
    throw new StationError(COULD_NOT_RUN, "not-a-repo", `${cwd} is not in a git checkout`, `git -C ${q(cwd)} rev-parse --show-toplevel`);
  return fs.realpathSync(path.dirname(common));
}

/** Every worktree git knows in .stations/, by slice. */
function stationsOf(root: string): Station[] {
  const home = path.join(root, STATIONS);
  const out: Station[] = [];
  for (const block of gitAt(root, "worktree", "list", "--porcelain").stdout.split("\n\n")) {
    const f: Record<string, string> = Object.fromEntries(block.split("\n").filter(Boolean).map((l) => [l.split(" ", 1)[0], l.slice(l.indexOf(" ") + 1)]));
    if (!f.worktree || !fs.existsSync(f.worktree)) continue;
    const dir = fs.realpathSync(f.worktree);
    if (path.dirname(dir) === home) out.push({ slice: path.basename(dir), dir, head: f.HEAD, branch: f.branch?.replace(/^refs\/heads\//, "") ?? null });
  }
  return out.sort((a, b) => (a.slice < b.slice ? -1 : 1));
}

/** The station cwd is in, when the slice is not named. */
function stationHere(root: string, cwd: string): string {
  const top = gitAt(cwd, "rev-parse", "--show-toplevel").stdout.trim();
  if (top && path.dirname(fs.realpathSync(top)) === path.join(root, STATIONS)) return path.basename(top);
  throw new StationError(COULD_NOT_RUN, "not-in-station", `${cwd} is not in a station, so name the slice`, `${SELF} station list`);
}

const leaseFile = (dir: string) => gitAt(dir, "rev-parse", "--path-format=absolute", "--git-path", LEASE_FILE).stdout.trim();

function readLease(file: string): Lease | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new StationError(COULD_NOT_RUN, "bad-lease", `cannot read ${file}: ${(e as Error).message}`, `cat ${q(file)}`);
  }
}
function writeLease(file: string, lease: Lease) {
  fs.writeFileSync(`${file}.tmp`, `${dumps(lease)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

function describe(root: string, s: Station) {
  const file = leaseFile(s.dir);
  const lease = readLease(file);
  const beat = fs.statSync(file, { throwIfNoEntry: false })?.mtime;
  const ahead = gitAt(root, "rev-list", "--count", `${MAIN}..${s.head}`);
  return {
    slice: s.slice,
    path: path.relative(root, s.dir),
    branch: s.branch,
    head: s.head,
    holder: lease?.holder ?? null,
    history: lease?.history ?? [],
    heartbeat: beat ? beat.toISOString().replace(/\.\d+Z$/, "+00:00") : null,
    age: beat ? Math.max(0, Math.round((Date.now() - beat.getTime()) / 1000)) : null,
    ahead: ahead.status === 0 ? Number(ahead.stdout) : null,
    dirty: gitAt(s.dir, "status", "--porcelain").stdout.split("\n").filter(Boolean).length,
  };
}

// Requirement: STATION-3 A station's dependencies are its own
// station new SHALL give the station every node_modules folder the main checkout has beside a tracked
// package.json, as a copy-on-write clone (APFS clonefile, or a reflink where the filesystem has one): seconds, no
// disk until a file changes, and nothing the station installs or edits there reaches the main checkout's. It MUST
// NOT be a symlink: Turbopack refuses a node_modules that links outside its root.
// Scenario: WHEN a station is made and a file in its node_modules changes THEN the main checkout's copy stays as it was.
// Relied on: STATION-3 new makes a worktree on its own branch with its own dependencies and a lease
function dependencies(root: string, dir: string, subs: readonly string[]) {
  const cloned: string[] = [];
  const missing: string[] = [];
  const cp = process.platform === "darwin" ? ["-c", "-R"] : ["--reflink=auto", "-R"];
  // A submodule's package.json is in its own index, not the station's.
  for (const [sub, pkg] of ["", ...subs].flatMap((sub) => gitAt(path.join(dir, sub), "ls-files", "-z", "--", ":(glob)**/package.json").stdout.split("\0").filter(Boolean).map((p) => [sub, p]))) {
    const rel = path.join(sub, path.dirname(pkg), "node_modules");
    const to = path.join(dir, rel);
    if (!fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory() || fs.existsSync(to)) continue;
    if (spawnSync("cp", [...cp, path.join(root, rel), to]).status === 0) cloned.push(rel);
    else {
      fs.rmSync(to, { recursive: true, force: true });
      missing.push(rel);
    }
  }
  return { cloned, missing };
}

// Requirement: STATION-4 land fast-forwards main and never overwrites uncommitted work
// station land SHALL move main to slice/<slice>'s head only when that head descends from main, so main's new head is
// the very commit the lanes passed. It MUST update the main checkout's index and working tree as a fast-forward merge
// would, and refuse, leaving main and every file as they were, when an uncommitted change or an untracked file is in a
// path the slice changes. Changes elsewhere stay. It starts no merge: omp's git guard refuses `git merge` in a shared
// main checkout, and a fast-forward has no merge to start, so it runs the two steps the merge would (read-tree, then
// update-ref), which the guard allows.
// Scenario: WHEN the main checkout has an uncommitted change in a path the slice changes THEN land refuses and main stays; once that change is gone, land moves main to the slice's head and keeps changes elsewhere.
// Relied on: STATION-4 land fast-forwards main to the slice's head and never overwrites uncommitted work
//
// Requirement: STATION-5 a landed gitlink names a commit the main checkout's submodule has
// station land SHALL first fast-forward the main of each submodule whose gitlink the slice moves to the commit the
// slice's gitlink names, with the same refusals as main (not-on-main, not-current, would-overwrite), and only then
// main. A refusal anywhere MUST leave every main and every file as they were, putting back a submodule already moved.
// Scenario: WHEN the slice moves a submodule whose main has a commit the slice's does not THEN land refuses and neither main moves; once the cook merges it in, both fast-forward.
// Scenario: WHEN the slice's gitlink names a commit only the submodule's remote has THEN land refuses with a fix line that, run where land ran, fetches it, and land then goes through.
// Relied on: STATION-5 a station's submodules are worktrees of the main checkout's, and land moves them before main
// Relied on: STATION-5 a gitlink only the submodule's remote has is refused with a fix line that works
const LAND_LOCK = "jstack-land.lock";
/** One repo's land: main and HEAD from `was` (HEAD at main's commit, or behind it for a detached submodule) to `to`. */
type Move = { repo: string; where: string; was: At; to: string };

/** The fast-forward merge's own two steps in one repo: the checkout, from HEAD's commit, which writes nothing when a
 * change or untracked file is in its way, then the refs, only from where they were, so a commit made meanwhile is
 * never lost. */
function fastForward(m: Move, slice: string, at: (p: string) => string) {
  gitAt(m.repo, "update-index", "-q", "--refresh");
  const tree = gitAt(m.repo, "read-tree", "-m", "-u", m.was.head, m.to);
  if (tree.status !== 0) throw new StationError(REFUSED, "would-overwrite", `${m.where}${tree.stderr.trim()}`, `git -C ${at(m.repo)} status --short`);
  const ref = moveMain(m.repo, m.was, { main: m.to, head: m.to }, `jstack station land ${slice}`);
  if (ref.status !== 0) {
    const back = gitAt(m.repo, "read-tree", "-m", "-u", m.to, m.was.head);
    const why = back.status === 0 ? "its files are back as they were" : `its files could not be put back: ${back.stderr.trim()}`;
    throw new StationError(COULD_NOT_RUN, "main-moved", `${m.where}${MAIN} moved during the land, so nothing landed and ${why}`, `git -C ${at(m.repo)} status --short`);
  }
}

function land(root: string, slice: string, at: (p: string) => string) {
  const branch = `slice/${slice}`;
  const rev = (repo: string, ref: string) => gitAt(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();
  const onMain = (repo: string) => gitAt(repo, "symbolic-ref", "-q", "HEAD").stdout.trim() === `refs/heads/${MAIN}`;
  const to = rev(root, `refs/heads/${branch}`);
  if (!to) throw new StationError(COULD_NOT_RUN, "no-slice", `there is no branch ${branch}`, `git -C ${at(root)} branch --list 'slice/*'`);
  if (!onMain(root)) throw new StationError(REFUSED, "not-on-main", `the main checkout is not on ${MAIN}`, `git -C ${at(root)} status`);
  const lock = gitAt(root, "rev-parse", "--path-format=absolute", "--git-path", LAND_LOCK).stdout.trim();
  try {
    fs.closeSync(fs.openSync(lock, "wx"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw new StationError(COULD_NOT_RUN, "land-locked", `another land holds ${at(lock)}`, `rm ${at(lock)}  # once no land is running`);
  }
  try {
    const from = rev(root, `refs/heads/${MAIN}`);
    const submodules: { path: string; from: string; to: string; commits: number }[] = [];
    const data = { slice, branch, from, to, commits: 0, submodules };
    if (gitAt(root, "merge-base", "--is-ancestor", to, from).status === 0) return data;
    const station = path.join(root, STATIONS, slice);
    if (gitAt(root, "merge-base", "--is-ancestor", from, to).status !== 0)
      throw new StationError(REFUSED, "not-current", `${MAIN} has commits ${branch} does not: the cook merges ${MAIN} in, then the lanes run again`, `git -C ${at(station)} merge ${MAIN}`);
    data.commits = Number(gitAt(root, "rev-list", "--count", `${from}..${to}`).stdout);

    // Each gitlink the slice moves, from `:oldmode newmode oldsha newsha status`, then the path.
    const moves: Move[] = [];
    const raw = gitAt(root, "diff-tree", "-r", "-z", "--no-renames", from, to).stdout.split("\0");
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , subTo] = raw[i].split(" ");
      if (mode !== "160000") continue;
      const p = raw[i + 1];
      const repo = path.join(root, p);
      const where = `${p}: `;
      // The station's submodule shares the main checkout's object store, so only the submodule's remote can have the
      // commit; an uninitialised submodule is cloned first.
      if (!fs.existsSync(path.join(repo, ".git")))
        throw new StationError(REFUSED, "submodule-missing", `${branch} moves ${p}, which the main checkout has not initialised`, `git -C ${at(root)} submodule update --init -- ${q(p)}`);
      if (!rev(repo, subTo)) {
        const remote = gitAt(repo, "config", "--get", `branch.${MAIN}.remote`).stdout.trim() || "origin";
        throw new StationError(REFUSED, "submodule-missing", `${branch} moves ${p} to ${subTo.slice(0, 12)}, which the main checkout's ${p} does not have`, `git -C ${at(repo)} fetch ${q(remote)} ${subTo}`);
      }
      // On main, or detached at it or behind it, as a recursing pull leaves it: the checkout moves to the landed
      // commit with main, so a submodule whose main already names it can still have a checkout to move.
      const head = landable(repo);
      if (!head)
        throw new StationError(REFUSED, "not-on-main", `${where}the main checkout's ${p} is not on ${MAIN}, nor detached at it or behind it`, toMain(repo, at(repo)));
      const subFrom = rev(repo, `refs/heads/${MAIN}`);
      if (subFrom === subTo && head === subTo) continue;
      // Behind or diverged: a gitlink that does not descend from the submodule's main would undo its commits.
      if (gitAt(repo, "merge-base", "--is-ancestor", subFrom, subTo).status !== 0)
        throw new StationError(REFUSED, "not-current", `${where}${p}'s ${MAIN} has commits ${branch}'s ${p} does not: the cook merges it in, then the lanes run again`, `git -C ${at(path.join(station, p))} merge ${MAIN}`);
      moves.push({ repo, where, was: { main: subFrom, head }, to: subTo });
      if (subFrom !== subTo) submodules.push({ path: p, from: subFrom, to: subTo, commits: Number(gitAt(repo, "rev-list", "--count", `${subFrom}..${subTo}`).stdout) });
    }

    const landed: Move[] = [];
    try {
      for (const m of [...moves, { repo: root, where: "", was: { main: from, head: from }, to }]) {
        fastForward(m, slice, at);
        landed.push(m);
      }
    } catch (e) {
      // Put back each landed move: the refs, then the files, each only from where the land left them.
      const stuck = landed
        .reverse()
        .filter((m) => moveMain(m.repo, { main: m.to, head: m.to }, m.was, "jstack station land: put back").status !== 0 || gitAt(m.repo, "read-tree", "-m", "-u", m.to, m.was.head).status !== 0);
      if (stuck.length && e instanceof StationError) e.message += `; ${stuck.map((m) => m.where.slice(0, -2)).join(", ")} could not be put back from ${branch}'s commit to ${MAIN}'s`;
      throw e;
    }
    return data;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// Requirement: STATION-1 Only the lease holder works a station
// station lease MUST exit 3 for every cook but the station's holder, so a cook whose lease was reclaimed stops at
// its next edit (worker.md rule 7). station new MUST refuse a station someone holds, and MUST refuse a cook that held
// it before: a reclaimed cook never takes its station back.
// Scenario: WHEN the executive chef reclaims cook A's station and gives it to cook B THEN A's lease check fails and B's passes.
// Relied on: STATION-1 a reclaimed cook's lease check fails and it never takes the station back
//
// Requirement: STATION-2 done cleans up only work that is on main
// station done MUST refuse a station with uncommitted changes or with commits main does not have, removing nothing.
// A station whose work is all on main loses its worktree and its slice branch.
// Scenario: WHEN a station has an unlanded commit THEN done refuses; once main has it, done removes the worktree and branch.
// Relied on: STATION-2 done refuses unlanded or uncommitted work and removes a landed station
//
// Requirement: STATION-12 done never lands anything
// station done MUST NOT move main. It MUST refuse a station with a commit whose patch main lacks, naming each such
// commit and saying that integrate lands work and done only removes a station.
// Scenario: WHEN done meets a station with a commit main lacks THEN it exits 3 naming the commit, and main is where it was.
// Relied on: STATION-12 done refuses a station with commits main lacks, names them and leaves main where it was
//
// Requirement: STATION-13 done counts landed work by patch
// station done SHALL count a commit as landed when main has a commit with the same patch, so a station cut from a
// history main has since rewritten (new shas, same patches) is removed. Merge commits carry no patch of their own.
// Scenario: WHEN main is rewritten with the station's patches under new shas THEN done removes the station.
// Relied on: STATION-13 done removes a station whose patches main has under rewritten shas
export function station(verb: string, a: StationArgs): Envelope {
  const name = `station ${verb}`;
  const cwd = path.resolve(a.cwd ?? ".");
  const sources: Source[] = [];
  const at = (dir: string) => q(path.relative(cwd, dir) || ".");
  try {
    const root = repoRoot(cwd);
    sources.push({ source: `git -C ${root} worktree list`, readAt: now() });
    const all = stationsOf(root);
    if (verb === "list") return envelope(name, DONE, { stations: all.map((s) => describe(root, s)) }, [], sources);

    const slice = a.slice ?? stationHere(root, cwd);
    const rel = `${STATIONS}/${slice}`;
    const s = all.find((x) => x.slice === slice);
    const holder = a.holder?.trim();
    if ((verb === "new" || verb === "lease") && !holder)
      throw new StationError(COULD_NOT_RUN, "no-holder", "--holder must name the cook", `${SELF} station ${verb} ${q(slice)} --holder <cook>`);
    if ((verb === "reclaim" || verb === "done") && !s)
      throw new StationError(COULD_NOT_RUN, "no-station", `there is no station ${slice}`, `${SELF} station list`);

    if (verb === "new") {
      if (!/^[A-Za-z0-9][\w.-]*$/.test(slice))
        throw new StationError(COULD_NOT_RUN, "bad-slice", `${slice} is not a slice name: letters, digits, '.', '_' and '-'`, `${SELF} station list`);
      const broken = repointed(root);
      if (broken.length) throw new StationError(COULD_NOT_RUN, "submodule-repointed", broken.map((b) => b.message).join("; "), broken.map((b) => b.fix).join(" && "));
      if (s) {
        const lease = readLease(leaseFile(s.dir));
        if (lease?.holder) throw new StationError(REFUSED, "station-held", `${lease.holder} holds ${slice}`, `${SELF} station reclaim ${q(slice)}`);
        if (lease?.history.includes(holder!))
          throw new StationError(REFUSED, "reclaimed-holder", `${holder} held ${slice} before and was reclaimed; a fresh cook takes it`, `${SELF} station new ${q(slice)} --holder <a fresh cook>`);
      } else {
        if (gitAt(root, "check-ignore", "-q", `${STATIONS}/`).status !== 0) {
          const exclude = gitAt(root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").stdout.trim();
          fs.mkdirSync(path.dirname(exclude), { recursive: true });
          fs.appendFileSync(exclude, `\n/${STATIONS}/\n`);
        }
        const branch = `slice/${slice}`;
        const has = gitAt(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
        const add = keepWorktrees(root, () => gitAt(root, "worktree", "add", "--quiet", ...(has ? [rel, branch] : ["-b", branch, rel, MAIN])));
        if (add.status !== 0) throw new StationError(COULD_NOT_RUN, "no-worktree", add.stderr.trim(), `git -C ${at(root)} worktree list`);
        for (const p of submodulesOf(root)) {
          const sub = path.join(root, p);
          const gitlink = gitAt(root, "rev-parse", "--verify", "--quiet", `${branch}:${p}`).stdout.trim();
          if (!gitlink) continue;
          const subHas = gitAt(sub, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
          const to = path.join(root, rel, p);
          const subAdd = keepWorktrees(root, () => gitAt(sub, "worktree", "add", "--quiet", ...(subHas ? [to, branch] : ["-b", branch, to, gitlink])));
          if (subAdd.status !== 0) throw new StationError(COULD_NOT_RUN, "no-worktree", `${p}: ${subAdd.stderr.trim()}`, `git -C ${at(sub)} worktree list`);
        }
      }
      const dir = path.join(root, rel);
      const shallow = noRecurseIn(root, dir);
      if (shallow.status !== 0)
        throw new StationError(COULD_NOT_RUN, "no-worktree-config", `${rel}: submodule.recurse=false could not be set in its worktree config: ${shallow.stderr.trim()}`, `git -C ${at(root)} config extensions.worktreeConfig true && git -C ${at(dir)} config --worktree submodule.recurse false`);
      const file = leaseFile(dir);
      writeLease(file, { slice, holder: holder!, since: now(), history: [...(readLease(file)?.history ?? []), holder!] });
      const deps = dependencies(root, dir, submodulesOf(dir));
      const data = { ...describe(root, stationsOf(root).find((x) => x.slice === slice)!), dependencies: deps, linked: linkPrivate(root, dir) };
      if (!deps.missing.length) return envelope(name, DONE, data, [], sources);
      const why = `${deps.missing.join(", ")} could not be cloned from the main checkout`;
      return envelope(name, ISSUES, data, [err("no-dependencies", why, `npm --prefix ${at(dir)} ci`)], sources);
    }

    if (verb === "lease") {
      const file = s && leaseFile(s.dir);
      const held = () => !!file && readLease(file)?.holder === holder;
      const gone = () =>
        new StationError(REFUSED, "lease-gone", `${holder} no longer holds ${slice}'s lease: make no more edits, and reply with what you changed`, "git status --short");
      if (!held()) throw gone();
      const t = new Date();
      fs.utimesSync(file!, t, t);
      // A reclaim can land between the read and the beat.
      if (!held()) throw gone();
      return envelope(name, DONE, describe(root, s!), [], sources);
    }

    if (verb === "reclaim") {
      const file = leaseFile(s!.dir);
      const lease = readLease(file);
      if (lease?.holder) writeLease(file, { ...lease, holder: null, since: now() });
      return envelope(name, DONE, { ...describe(root, s!), was: lease?.holder ?? null }, [], sources);
    }

    if (verb === "land") return envelope(name, DONE, keepWorktrees(root, () => land(root, slice, at)), [], sources);

    // done: it only removes. integrate lands; done never moves main (F43).
    const d = describe(root, s!);
    if (d.dirty) throw new StationError(REFUSED, "station-dirty", `${rel} has ${d.dirty} uncommitted changes`, `git -C ${at(s!.dir)} status --short`);
    const lacks = (dir: string, label: string, head: string) => {
      const r = gitAt(dir, "log", "--format=%h %s", "--cherry-pick", "--right-only", "--no-merges", `${MAIN}...${head}`);
      const ours = r.stdout.split("\n").filter(Boolean);
      if (r.status === 0 && !ours.length) return;
      const what = r.status === 0 ? `${ours.length} commits ${MAIN} lacks: ${ours.join("; ")}` : `commits git could not compare with ${MAIN}: ${r.stderr.trim()}`;
      throw new StationError(REFUSED, "unlanded", `${label} has ${what}. integrate lands work on ${MAIN}; done only removes a station`, `${SELF} integrate ${q(slice)}`);
    };
    lacks(root, rel, s!.head);
    // Each submodule worktree goes first: git removes no worktree that holds a checked-out submodule.
    const subs = submodulesOf(s!.dir).map((p) => ({ p, repo: path.join(root, p), dir: path.join(s!.dir, p) }));
    for (const x of subs) lacks(x.dir, `${rel}/${x.p}`, "HEAD");
    for (const x of subs) {
      const branch = gitAt(x.dir, "branch", "--show-current").stdout.trim();
      const rm = keepWorktrees(root, () => gitAt(x.repo, "worktree", "remove", x.dir));
      if (rm.status !== 0) throw new StationError(COULD_NOT_RUN, "not-removed", `${x.p}: ${rm.stderr.trim()}`, `git -C ${at(x.repo)} worktree list`);
      // An empty folder, as worktree add left it: an unpopulated submodule, not a deleted one.
      fs.mkdirSync(x.dir);
      if (branch.startsWith("slice/")) gitAt(x.repo, "branch", "-D", branch);
    }
    const rm = keepWorktrees(root, () => gitAt(root, "worktree", "remove", s!.dir));
    if (rm.status !== 0) throw new StationError(COULD_NOT_RUN, "not-removed", rm.stderr.trim(), `git -C ${at(root)} worktree list`);
    // Every commit on it is on main, so nothing is lost.
    if (s!.branch?.startsWith("slice/")) gitAt(root, "branch", "-D", s!.branch);
    return envelope(name, DONE, { slice, path: rel, branch: s!.branch, head: s!.head }, [], sources);
  } catch (e) {
    if (!(e instanceof StationError)) throw e;
    return envelope(name, e.exit, null, [err(e.code, e.message, e.fix)], sources);
  }
}

// --- canvas: every cook's window in the one layout (executive-chef/canvas.ts) ---------------------------

export function canvasTidy(dryRun = false): Envelope {
  const sources = [{ source: "nodeterm list --geometry=on", readAt: now() }];
  try {
    const calls = tidy(nodeterm, dryRun).map((c) => c.join(" "));
    return envelope("canvas tidy", DONE, { calls, dryRun }, [], sources);
  } catch (e) {
    if (!(e instanceof NodetermError)) throw e;
    // Only a missing nodeterm is fixed by moving to a nodeterm agent node; a refused call says what nodeterm said.
    const fix = e.code === "no-canvas" ? `${SELF} canvas tidy, from a nodeterm agent node` : `${SELF} canvas tidy --dry-run, to see each call it would make`;
    return envelope("canvas tidy", COULD_NOT_RUN, null, [err(e.code, e.message, fix)], sources);
  }
}

// --- the command line -----------------------------------------------------------------------------------

function printCard(env: Envelope) {
  const d = env.data as Data;
  if (env.verb === "card list") {
    for (const c of d.cards) {
      const n = c.acceptance;
      console.log(`${c.id.padEnd(8)} ${c.status.padEnd(8)} ${n.verified}/${n.items} verified  ${c.title}${c.agent ? `  (${c.agent})` : ""}${c.archived ? "  [archived]" : ""}`);
    }
    if (!d.cards.length) console.log("no cards");
  } else if (env.verb === "card show") process.stdout.write(lib.card.serialiseCard(d as Card));
  else if (d.cards) console.log(`${d.cards.map((c: Data) => `${c.id} is ${c.status}`).join(", ")}: ${d.did}`);
  else console.log(`${d.id} is ${d.status}: ${d.did}`);
}

function printText(env: Envelope) {
  const d = env.data ?? {};
  const dry = d.dryRun ? " (dry run, nothing written)" : "";
  if (env.verb === "sync" && env.ok) {
    for (const kind of ["added", "changed", "removed"]) for (const rel of d[kind]) console.log(`${kind.padEnd(8)} ${dest(rel)}`);
    console.log(`jstack ${d.version}: ${d.added.length} added, ${d.changed.length} changed, ${d.removed.length} removed, ${d.unchanged} unchanged${dry}`);
  } else if (env.verb === "hooks" && env.ok && d.runtime === "git") {
    console.log(`core.hooksPath ${d.changed ? (d.dryRun ? "would be" : "is now") : "is already"} ${d.hooksPath}${d.chain ? `; ${d.chain} still runs after it` : ""}${dry}`);
  } else if (env.verb === "hooks" && env.ok) {
    for (const x of d.added) console.log(`added    ${x.event} ${x.matcher || "(every reply)"}: ${x.gate}`);
    console.log(`${d.settings}: ${d.added.length} gates added, ${d.wired.length} already wired${dry}`);
  } else if (env.verb.startsWith("card ") && env.data) printCard(env);
  else if (env.verb.startsWith("station ") && env.data) printStation(env);
  else if (env.verb === "canvas tidy" && env.data) {
    for (const c of d.calls) console.log(c);
    console.log(`${d.calls.length ? `${d.calls.length} canvas calls` : "the canvas is already in its layout"}${d.dryRun ? " (dry run, nothing moved)" : ""}`);
  }
  else if (env.verb === "integrate" && env.data) printIntegrate(d);
  else if (env.verb === "line-check" && env.data) console.log(table(d.stations, d.untasted));
  else if (env.verb.startsWith("commit ")) printCommit(env);
  else if (env.ok) console.log(`jstack ${d.version}: ${d.files} copied files match ${LOCK}`);
  for (const e of env.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
}

// With --tell, standard output is the landing note alone, so `> agent://<agent>` sends it, and sends nothing when
// there is none: the report goes to standard error.
function printIntegrate(d: Data) {
  const out = d.tell ? console.error : console.log;
  if (d.dryRun) return out(`dry run: nothing changed\n${d.steps.map((s: string, i: number) => `${i + 1}. ${s}`).join("\n")}`);
  if (!d.land) return;
  const { land, tests } = d;
  out(`${d.slice}: ${land.commits} commit${land.commits === 1 ? "" : "s"} landed${d.merged ? " after merging main in" : ""}${d.tries > 1 ? ` on try ${d.tries}, as main moved meanwhile` : ""}; ${MAIN} is now ${land.to.slice(0, 12)}, was ${land.from.slice(0, 12)}
tests    ${tests.passed ? `${tests.passed} suites PASS` : `${tests.command} passed`} at ${tests.at.slice(0, 12)}${tests.at === land.to ? "" : ", with only main's records merged in since"}
push     ${d.pushed ? `${MAIN} pushed to ${d.remote}` : "not pushed"}
tasted   ${d.tasted ? "yes: a taster's PASS names it" : "not yet: untasted until a taster's PASS names it"}
rebuild  ${d.rebuilt ? `${d.rebuilt.result}: ${d.rebuilt.why}` : "not needed: the display's code did not change"}
window   ${d.keptOpen ? "kept (--keep-open)" : d.closed.length ? `closed ${d.closed.join(", ")}` : "none closed"}
station  ${d.done ? "removed" : "kept"}
trail    ${d.trail}
records  ${d.records.length ? `committed ${d.records.join(", ")}` : "none to commit"}${d.tell ? `\ntell     ${d.note ? `${d.tell}: the note is on standard output` : `${d.tell}: no note, as ${d.pushed ? "nothing landed in jstack" : "main was not pushed"}`}` : ""}`);
  if (d.tell && d.note) console.log(d.note);
}

const ago = (s: number | null) => (s === null ? "never" : s < 120 ? `${s}s ago` : s < 7200 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`);
function printStation(env: Envelope) {
  const d = env.data as Data;
  const v = env.verb.slice("station ".length);
  if (v === "list") {
    for (const s of d.stations)
      console.log(`${s.slice.padEnd(12)} ${(s.holder ?? "(free)").padEnd(16)} heartbeat ${ago(s.age).padEnd(9)} ${s.ahead ?? "?"} ahead, ${s.dirty} uncommitted  ${s.path}`);
    if (!d.stations.length) console.log("no stations");
  } else if (v === "new") console.log(`${d.path} on ${d.branch}, held by ${d.holder}; cloned ${d.dependencies.cloned.join(", ") || "no dependencies"}`);
  else if (v === "lease") console.log(`${d.holder} holds ${d.slice}; heartbeat now`);
  else if (v === "land") {
    const subs = d.submodules.map((m: Data) => `, ${m.path} ${m.commits} commit${m.commits === 1 ? "" : "s"} to ${m.to.slice(0, 12)}`).join("");
    console.log(d.commits ? `${d.branch}: ${d.commits} commit${d.commits === 1 ? "" : "s"} landed${subs}; ${MAIN} is now ${d.to.slice(0, 12)}, was ${d.from.slice(0, 12)}` : `${d.branch} is already on ${MAIN}`);
  } else if (v === "reclaim") console.log(d.was ? `${d.slice}: lease taken back from ${d.was}; the station is free` : `${d.slice} was already free`);
  else console.log(`${d.path} and ${d.branch ?? "its detached head"} removed; their work is on ${MAIN}`);
}

function printCommit(env: Envelope) {
  const d = env.data;
  if (!d) return;
  if (env.verb === "commit learn") process.stdout.write(d.toml);
  else if (env.verb === "commit plan") {
    for (const c of d.commits) console.log(`${c.flagged ? "? " : ""}${c.message}\n${c.paths.map((p: string) => `    ${p}`).join("\n")}`);
    for (const h of d.held) console.log(`held ${h.path} (${h.why}${h.rule ? `: ${h.rule}` : ""})`);
    if (!d.commits.length) console.log("nothing to commit");
  } else {
    for (const c of d.made) console.log(`${c.sha.slice(0, 12)} ${c.message.split("\n")[0]}`);
    if (d.refused) console.log(`refused: ${d.refused.message.split("\n")[0]}\n${d.refused.why}`);
    if (!d.made.length && !d.refused) console.log("nothing committed");
  }
}

type Opt = { type: "string" | "boolean"; required?: boolean; multiple?: boolean; choices?: string[]; default?: string; meta?: string; help: string };
/** `or`: groups of options that stand in for the `rest` words: give the words, or options from one group. */
type Verb = { help: string; opts: Record<string, Opt>; args?: string[]; optional?: string; rest?: string; or?: string[][] };

const KITCHEN: Opt = { type: "string", default: ".", meta: "KITCHEN_DIR", help: "the kitchen's root (default: here; in a station, the main checkout)" };
const AGENT: Opt = { type: "string", meta: "NAME", help: "your name; defaults to the card's agent" };
const CHEF: Opt = { type: "string", required: true, meta: "NAME", help: "the executive chef's name: these changes are his, signed as his, and the chef sees each in the board's History" };
/** An agent's estimate of a card's size, as makersketch sizes work (.plans/areas/estimation.md). */
const ESTIMATE: Record<string, Opt> = {
  estimate: { type: "string", meta: "RANGE", help: "your estimate of its size: a range in % of the chef's weekly limit, like 0.3-0.7; the chef never sizes" },
  confidence: { type: "string", choices: ["1", "2", "3", "4", "5"], help: "how sure you are of the estimate: 5, the same kind of work measured lately; 1, a guess" },
  why: { type: "string", meta: "LINE", help: "the estimate's reason: the work you compared it with, and the main risk" },
};
/** The checks an agent suggests, five a card, each with its metric. */
const CHECK: Record<string, Opt> = {
  check: { type: "string", multiple: true, meta: "LINE", help: "one check you suggest as an acceptance item, for the chef to accept or reject; give five, each with its metric" },
  command: { type: "string", multiple: true, meta: "COMMAND", help: "the metric of the --check before it: the command that proves it" },
  how: { type: "string", multiple: true, choices: ["look"], help: "the metric of the --check before it when no command can prove it: the chef looks; give the reason with --look" },
  look: { type: "string", multiple: true, meta: "LINE", help: "the metric of the --check before it when no command can prove it: why not; the chef looks (one look check a card, kept last)" },
};
const DRY: Opt = { type: "boolean", help: "say what would change and write nothing" };
const HOLDER: Opt = { type: "string", required: true, meta: "COOK", help: "the cook holding the lease" };
const VERBS: Record<string, Verb> = {
  sync: {
    help: "copy jstack's shared parts into <kitchen>/kitchen/ and <kitchen>/dashboard/",
    opts: {
      from: { type: "string", required: true, meta: "JSTACK_DIR", help: "the jstack folder" },
      to: { type: "string", required: true, meta: "KITCHEN_DIR", help: "the kitchen's root" },
      "allow-uncommitted": { type: "boolean", help: "copy jstack's uncommitted changes too (jstack's own tests)" },
      "dry-run": DRY,
    },
  },
  check: { help: "refuse copied files edited in place", opts: { kitchen: { ...KITCHEN, required: true, default: undefined, help: "the kitchen's root" } } },
  hooks: {
    help: "wire the copied gates into <kitchen>/.claude/settings.json, or git's into core.hooksPath",
    opts: {
      kitchen: { ...KITCHEN, required: true, default: undefined, help: "the kitchen's root" },
      runtime: { type: "string", required: true, choices: ["claude-code", "git"], help: "the agent runtime, or git for every one of them" },
      "dry-run": DRY,
    },
  },
  "card list": { help: "every card, by area", opts: { ready: { type: "boolean", help: "only cards a human has marked ready" }, kitchen: KITCHEN } },
  "card show": { help: "one card, as its file holds it", opts: { kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card propose": {
    help: "propose a card: a new idea in <area>, for the chef to refine, prioritise and move on",
    opts: {
      title: { type: "string", required: true, meta: "LINE", help: "the card's title, one line" },
      body: { type: "string", meta: "TEXT", help: "the card's words" },
      priority: { type: "string", choices: ["P0", "P1", "P2", "P3"], help: "the priority you propose, written into the words; the chef sets it" },
      slice: { type: "string", multiple: true, meta: "LINE", help: "one slice of the work; repeat for each" },
      ...CHECK,
      ...ESTIMATE,
      agent: { ...AGENT, required: true, help: "your name, as the card will show it" },
      kitchen: KITCHEN,
    },
    args: ["AREA"],
  },
  "card take": { help: "take a ready card: it moves to doing", opts: { agent: { ...AGENT, required: true, help: "your name, as the card will show it" }, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card claim": {
    help: "say an acceptance item passes or fails, with evidence",
    opts: {
      result: { type: "string", required: true, choices: ["pass", "fail"], help: "pass or fail" },
      evidence: { type: "string", required: true, meta: "REF", help: "a path, commit or url" },
      note: { type: "string", required: true, meta: "LINE", help: "one line" },
      agent: AGENT,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID", "ACCEPTANCE_ID"],
  },
  "card suggest": {
    help: "propose a change for a human to accept or reject; or with --check, checks for an idea card; with --estimate, its size; with --words or --slice, new words",
    opts: {
      ...CHECK,
      ...ESTIMATE,
      words: { type: "string", meta: "TEXT", help: "new words for the card's body, which replace them when the chef accepts" },
      slice: { type: "string", multiple: true, meta: "LINE", help: "one slice of the work, for the new words; alone, they replace the card's slices; repeat for each" },
      agent: AGENT,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
    rest: "TEXT",
    or: [["check"], ["estimate"], ["words", "slice"]],
  },
  "card review": { help: "hand a doing card to a human: it moves to review", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card verify": {
    help: "run a card's command checks (or one) at a landed commit a taster passed: each that passes is verified pass, signed as you; each that fails stays unverified, its output in the log",
    opts: {
      agent: { ...AGENT, required: true, help: "your name: a taster or the executive chef, never the cook who worked the card" },
      at: { type: "string", meta: "COMMIT", help: "the landed commit to run them at, which a taster's PASS names (default: main)" },
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
    optional: "ACCEPTANCE_ID",
  },
  "card log": { help: "add one line to the card's log", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"], rest: "TEXT" },
  "card merge": { help: "the executive chef's: merge the second card into the first, which takes its words and checks; the second is archived", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "OTHER_ID"] },
  "card move": { help: "the executive chef's: move a card to a lane; an idea to ready is approved, its proposed checks accepted", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "LANE"] },
  "card edit": {
    help: "the executive chef's: reword a card's title or words, or change how a check (a2) or an open suggested check (s3) is proved",
    opts: {
      title: { type: "string", meta: "LINE", help: "the new title" },
      words: { type: "string", meta: "TEXT", help: "the new words" },
      check: { type: "string", multiple: true, meta: "ID", help: "a check or suggested check whose metric changes, like a2 or s3; repeat for each, each with its own --how and --command or --why after it" },
      how: { type: "string", multiple: true, choices: ["command", "test", "look"], help: "how the --check before it is proved: a command (a test is one), or the chef looks" },
      command: { type: "string", multiple: true, meta: "COMMAND", help: "the command that proves the --check before it" },
      why: { type: "string", multiple: true, meta: "LINE", help: "with --how look: why no command can prove the --check before it (one look check a card, kept last)" },
      chef: CHEF,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
  },
  "card archive": { help: "the executive chef's: take a card off the lanes, its file and id kept; --back brings it back", opts: { back: { type: "boolean", help: "bring it back from the archive" }, chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card priority": { help: "the executive chef's: set a card's priority, P0 to P3, or none", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "PRIORITY"] },
  "card size": { help: "the executive chef's: set a card's size, a range in % of the chef's week like 0.3-0.7", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "RANGE"] },
  "card split": {
    help: "the executive chef's: split a card: a new card in its area takes --title and --words; --keep is what stays",
    opts: { title: { type: "string", required: true, meta: "LINE", help: "the new card's title" }, words: { type: "string", meta: "TEXT", help: "the words that move to the new card" }, keep: { type: "string", meta: "TEXT", help: "the words that stay in this card" }, chef: CHEF, kitchen: KITCHEN },
    args: ["CARD_ID"],
  },
  "card decide": { help: "the executive chef's: accept or reject a suggestion on a card", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "SUGGESTION_ID", "VERDICT"] },
  "card undo": { help: "the executive chef's: undo a card commit, each card it changed back as it was (the board's History lists them)", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["COMMIT"] },
  "station new": {
    help: "a worktree at .stations/<slice> on slice/<slice>, its dependencies cloned, leased to a cook",
    opts: { holder: { ...HOLDER, help: "the cook who takes the station" } },
    args: ["SLICE"],
  },
  "station list": { help: "each station, its holder, heartbeat age and commits ahead of main", opts: {} },
  "station lease": {
    help: "check you still hold the station's lease (exit 3 when it is gone), and beat its heartbeat",
    opts: { holder: { ...HOLDER, help: "your name, as station new gave it" } },
    optional: "SLICE",
  },
  "station reclaim": { help: "take a quiet cook's lease back, so a fresh cook can take the station", opts: {}, args: ["SLICE"] },
  "station land": { help: "fast-forward main to slice/<slice>'s head in the main checkout, never over an uncommitted change", opts: {}, args: ["SLICE"] },
  "station done": { help: "remove a station whose work is all on main, and its branch", opts: {}, optional: "SLICE" },
  "canvas tidy": {
    help: "snap every cook's window to the layout: 1028 by 1100, 24 px apart in its area; one frame to an area, empty ones closed in one call; areas in one row from x 0, 48 px apart",
    opts: { "dry-run": { type: "boolean", help: "say what would move and move nothing" } },
  },
  "commit plan": { help: "the uncommitted changes as logical commits in kitchen.config's [commit] form", opts: {} },
  "commit apply": {
    help: "make the planned commits with explicit paths, through the repo's hooks; the first refusal stops the rest",
    opts: { plan: { type: "string", meta: "FILE", help: "an edited `commit plan --json` (- for stdin); default: the plan as it stands" } },
  },
  "commit learn": { help: "a [commit] read off this repo's recent history, as kitchen.config text to check and add", opts: {} },
  integrate: {
    help: "land a finished plate: merge main in if it moved, test its head, station land (again if main moved meanwhile), push main, rebuild the chef's display, close the retired cook's window, station done, a trail row, commit the order's records, canvas tidy",
    opts: {
      "keep-open": { type: "boolean", help: "land what is committed and keep the cook's window and station: for a cook still working" },
      "no-rebuild": { type: "boolean", help: "skip kitchen.config's [display] rebuild after a landing that changes the display" },
      trail: { type: "string", meta: "FILE", help: "the order's trail (default: the newest .tsv in kitchen.config's trail folder)" },
      tell: { type: "string", meta: "AGENT", help: "write what landed in jstack and why, for another kitchen's agent, as the only standard output, once main is pushed: run it as `> agent://AGENT`" },
      "dry-run": { type: "boolean", help: "print the steps and change nothing" },
    },
    args: ["SLICE"],
  },
  "line-check": {
    help: "every station in one table: its cook, commits ahead of main, uncommitted files, last commit, to-dos and spend; flags quiet and retired cooks; lists landings no taster has passed, oldest first",
    opts: {},
  },
};

const synopsis = (name: string, v: Verb) => {
  const opts = Object.entries(v.opts).map(([k, o]) => {
    const s = `--${k}${o.type === "string" ? ` ${o.choices ? `{${o.choices.join(",")}}` : (o.meta ?? k.toUpperCase())}` : ""}`;
    return o.required ? s : `[${s}]`;
  });
  const words = `${v.rest} [${v.rest} ...]`;
  const or = (g: string[]) => g.map((o, n) => (n ? `[--${o} ...]` : `--${o} ...`)).join(" ");
  return `usage: jstack ${name} ${[...opts, "[--json]", ...(v.args ?? []), ...(v.optional ? [`[${v.optional}]`] : []), ...(v.rest ? [v.or ? `{${[words, ...v.or.map(or)].join(" | ")}}` : words] : [])].join(" ")}`;
};
const GROUPS = ["card", "station", "canvas", "commit"];
/** Every verb, or only a group's. */
const topUsage = (group?: string) => {
  const verbs = Object.entries(VERBS).filter(([k]) => !group || k.startsWith(`${group} `));
  const heads = [...new Set(verbs.map(([k]) => k.split(" ")[group ? 1 : 0]))];
  return `usage: jstack ${group ? `${group} ` : ""}{${heads.join(",")}} ...\n\n${verbs.map(([k, v]) => `  ${k.padEnd(16)} ${v.help}`).join("\n")}`;
};
function usageError(usage: string, why: string): never {
  console.error(`${usage}\njstack: error: ${why}`);
  process.exit(2);
}

/** Each --check with the --command after it (the command that proves it), or --look and why no command can (or
 *  --how look, which the rules refuse for want of the reason). A check with no metric, or a metric with no check
 *  before it, is a usage error. */
function checksOf(tokens: { kind: string; name?: string; value?: string }[], usage: string): Check[] | undefined {
  const out: { text: string; how: Check["how"] | null; command: string | null; why?: string }[] = [];
  for (const t of tokens) {
    if (t.kind !== "option") continue;
    if (t.name === "check") out.push({ text: t.value ?? "", how: null, command: null });
    else if (t.name === "command" || t.name === "how" || t.name === "look") {
      const last = out.at(-1);
      if (!last || last.how) usageError(usage, `--${t.name} ${t.value} has no --check of its own before it`);
      last.how = t.name === "command" ? "command" : "look";
      last.command = t.name === "command" ? (t.value ?? "") : null;
      if (t.name === "look") last.why = t.value ?? "";
    }
  }
  const bare = out.find((c) => !c.how);
  if (bare) usageError(usage, `--check "${bare.text}" has no metric: give it --command <the command that proves it>, or --look <why no command can>`);
  return out.length ? (out as Check[]) : undefined;
}

// Requirement: CARD-9 card edit changes every check it names, in one commit
// card edit SHALL take --check more than once, each with the --how, --command and --why after it, and MUST change the
// metric of every check it names in one commit, or refuse and change none. A metric option with no --check before
// it, one given twice for a check, or a check named twice MUST be a usage error before any card is read.
// Scenario: WHEN card edit names a1 and s1, each with a new command THEN both change, in one commit that names both.
// Scenario: WHEN one of the checks named cannot change THEN neither changes and nothing is committed.
// Relied on: CARD-9 card edit with several --check flags changes every one named, in one commit
function metricsOf(tokens: { kind: string; name?: string; value?: string }[], usage: string): Metric[] | undefined {
  const out: Metric[] = [];
  for (const t of tokens) {
    if (t.kind !== "option") continue;
    if (t.name === "check") {
      if (out.some((m) => m.check === t.value)) usageError(usage, `--check ${t.value} is named twice`);
      out.push({ check: t.value ?? "" });
    } else if (t.name === "how" || t.name === "command" || t.name === "why") {
      const last = out.at(-1);
      if (!last) usageError(usage, `--${t.name} ${t.value} has no --check before it`);
      if (last[t.name] !== undefined) usageError(usage, `--check ${last.check} has --${t.name} twice`);
      last[t.name] = t.value ?? "";
    }
  }
  return out.length ? out : undefined;
}

function parse(name: string, v: Verb, args: string[]): Record<string, any> {
  const options = Object.fromEntries(Object.entries(v.opts).map(([k, o]) => [k, { type: o.type, ...(o.multiple && { multiple: true }) }])) as Record<string, { type: "string" | "boolean"; multiple?: boolean; short?: string }>;
  options.json = { type: "boolean" };
  options.help = { type: "boolean", short: "h" };
  let r: { values: Record<string, any>; positionals: string[]; tokens: { kind: string; name?: string; value?: string }[] };
  try {
    r = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
  } catch (e) {
    usageError(synopsis(name, v), (e as Error).message);
  }
  if (r.values.help) {
    const lines = Object.entries(v.opts).map(([k, o]) => `  --${k.padEnd(18)} ${o.help}`);
    console.log(`${synopsis(name, v)}\n\n${v.help}\n\n${[...lines, `  --${"json".padEnd(18)} print the envelope (CONTRACT.md)`].join("\n")}`);
    process.exit(0);
  }
  const missing = Object.entries(v.opts)
    .filter(([k, o]) => o.required && r.values[k] === undefined)
    .map(([k]) => `--${k}`);
  const want = v.args ?? [];
  // A verb's `or` options stand in for its rest words: one of them, and no room for the words.
  const given = v.or?.filter((g) => g.some((o) => r.values[o] !== undefined)) ?? [];
  if (given.length > 1) usageError(synopsis(name, v), `give one of ${given.map((g) => `--${g[0]}`).join(" or ")}, not both`);
  const rest = given.length ? undefined : v.rest;
  if (r.positionals.length < want.length + (rest ? 1 : 0)) missing.push(...[...want, ...(rest ? [rest] : [])].slice(r.positionals.length));
  if (missing.length) usageError(synopsis(name, v), `the following arguments are required: ${missing.join(", ")}`);
  if (!rest && r.positionals.length > want.length + (v.optional ? 1 : 0))
    usageError(synopsis(name, v), `unrecognized arguments: ${r.positionals.slice(want.length + (v.optional ? 1 : 0)).join(" ")}`);
  for (const [k, o] of Object.entries(v.opts)) {
    for (const x of [r.values[k] ?? []].flat())
      if (o.choices && !o.choices.includes(x)) usageError(synopsis(name, v), `argument --${k}: invalid choice: '${x}' (choose from ${o.choices.join(", ")})`);
    r.values[k] ??= o.default;
  }
  if (!v.opts.check?.multiple) return { ...r.values, positionals: r.positionals };
  // card edit's --check names a check to change; the others' --check is a new check's line.
  const usage = synopsis(name, v);
  return { ...r.values, positionals: r.positionals, ...(name === "card edit" ? { metrics: metricsOf(r.tokens, usage) } : { checks: checksOf(r.tokens, usage) }) };
}

export async function main(argv: string[]): Promise<number> {
  const [verb, sub] = argv;
  const group = GROUPS.includes(verb);
  const name = group ? `${verb} ${sub ?? ""}` : verb;
  if (verb === "-h" || verb === "--help" || (group && (sub === "-h" || sub === "--help"))) {
    console.log(topUsage(group ? verb : undefined));
    return 0;
  }
  if (!(name in VERBS)) usageError(topUsage(group ? verb : undefined), group ? `${verb} needs one of ${topUsage(verb).split("{")[1].split("}")[0].replaceAll(",", ", ")}` : `no verb ${verb ?? ""}`.trim());
  const a = parse(name, VERBS[name], argv.slice(group ? 2 : 1));
  let env: Envelope;
  if (verb === "card") {
    const [id, item] = a.positionals;
    const text = a.positionals.slice(1);
    const { agent, result, evidence, note, ready, title, body, priority, slice, checks, metrics, estimate, confidence, words, chef, back, keep, at } = a;
    // card edit's --why belongs to each --check, in metrics.
    const why = sub === "edit" ? undefined : a.why;
    env = await card(sub, a.kitchen, { id, item, text, agent, result, evidence, note, ready, title, body, priority, slice, checks, metrics, estimate, confidence, why, words, chef, back, keep, at });
  } else if (verb === "sync") env = sync(a.from, a.to, a["allow-uncommitted"], a["dry-run"]);
  else if (verb === "station") env = station(sub, { slice: a.positionals[0], holder: a.holder });
  else if (verb === "canvas") env = canvasTidy(a["dry-run"]);
  else if (verb === "integrate" || verb === "line-check") {
    const r =
      verb === "integrate"
        ? integrate({ slice: a.positionals[0], keepOpen: !!a["keep-open"], noRebuild: !!a["no-rebuild"], dryRun: !!a["dry-run"], trail: a.trail, tell: a.tell }, station, (line) => console.error(line))
        : lineCheck(station);
    env = envelope(name, r.exit, r.data, r.errors, r.sources);
  } else if (verb === "commit") {
    const r = await commit(sub, { plan: a.plan });
    env = envelope(name, r.exit, r.data, r.errors, r.sources);
  }
  else if (verb === "hooks") env = a.runtime === "git" ? gitHooks(a.kitchen, a["dry-run"]) : hooks(a.kitchen, a["dry-run"]);
  else env = check(a.kitchen);
  if (a.json) console.log(dumps(env));
  else printText(env);
  return env.exit;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
