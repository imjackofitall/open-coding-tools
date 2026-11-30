#!/usr/bin/env node
// jstack sync, check, hooks and card: copy jstack's shared parts into a kitchen, keep the copies honest, wire the
// gates into an agent runtime, and work the board's cards. Plain Node 24 or later runs it: no build, no deps.
//
// Kitchens copy jstack rather than link it (docs/jstack/adopting.md). sync copies the shared parts into
// <kitchen>/kitchen/ and the kitchen display's into <kitchen>/dashboard/, and records a sha256 per copied file in
// kitchen/jstack.lock. check refuses a copy whose hash no longer matches, because a change to a shared part lands
// in jstack first. sync refuses too rather than overwrite a local edit. hooks wires the copied gates into an agent
// runtime (<kitchen>/.claude/settings.json), or the git gates into git itself (core.hooksPath), which binds every
// agent and the human alike. card is the agent's side of the board: list, show, take, claim, suggest, review,
// log. It reads and writes cards through the one card library, dashboard/core/cards/, which needs the display's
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
import type { Action } from "../dashboard/core/cards/rules.ts";
import type * as StoreModule from "../dashboard/core/cards/store.ts";

const PARTS = ["worker.md", "craft.md", "hooks", "git-hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal"];
// The display's shared parts, copied to <kitchen>/dashboard/. The kitchen's own files there
// (dash.config.ts, adapters/, modules/<kitchen>/) are never in this list, so sync never writes them.
const DASH_PARTS = ["core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts", "proxy.ts", "vitest.config.ts", "VERSION"].map(
  (p) => `dashboard/${p}`,
);
const SKIP = new Set([".DS_Store", "node_modules", ".next"]);
const LOCK = "jstack.lock";
const DONE = 0;
const ISSUES = 1;
const COULD_NOT_RUN = 2;
const REFUSED = 3;
const HERE = fileURLToPath(import.meta.url);

/** shlex.quote: the word as is when it is safe in a shell, else in single quotes. */
export const q = (s: string) => (!s ? "''" : /[^\w@%+=:,./-]/.test(s) ? `'${s.replaceAll("'", `'"'"'`)}'` : s);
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
const REFUSALS = ["not-ready", "not-taken", "not-yours", "verified", "unclaimed", "not-doing", "card-locked", "card-changed", "card-dirty", "commit-refused", "refused"];

type Lib = { card: typeof CardModule; rules: typeof RulesModule; store: typeof StoreModule };
let lib: Lib;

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
  size: c.size,
  updated: c.updated,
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

export type CardArgs = { id?: string; item?: string; text?: string[]; agent?: string; result?: string; evidence?: string; note?: string; ready?: boolean };

/** The agent's side of a card. `a` holds the verb's arguments; `argv` the command line, to re-run it. */
export async function card(verb: string, kitchen: string, a: CardArgs, argv: string[] = []): Promise<Envelope> {
  const root = path.resolve(kitchen);
  const name = `card ${verb}`;
  const sources: Source[] = [];
  const fix = (rest: string) => `${SELF} ${rest}${kitchen === "." ? "" : ` --kitchen ${q(kitchen)}`}`;
  const rerun = `${SELF} ${argv.map(q).join(" ")}`;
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
        .filter((c) => !a.ready || c.status === "ready")
        .map((c) => summary(c, c.file));
      return envelope(name, errors.length ? ISSUES : DONE, { cards: rows }, errors, sources);
    }
    const id = a.id as string;
    const rel = find(root, id, fix);
    sources.push({ source: rel, readAt: now() });
    const seen = await lib.store.loadCard(root, id);
    if (verb === "show") {
      const { file: _, ...c } = seen;
      return envelope(name, DONE, { ...c, path: rel }, [], sources);
    }

    // The checks below run holding the card's lock, on the card as it is then; the library applies the change.
    const line = (text: string | undefined, what: string) => {
      if (!text?.trim() || /[\r\n]/.test(text)) throw new CardError("bad-text", `${what} must be one line of text`);
      return text.trim();
    };
    const working = (c: Card) => {
      if (!["doing", "review"].includes(c.status) || !c.agent) throw new CardError("not-taken", `${c.id} is ${c.status}; take it first`, fix(`card take ${c.id} --agent ${a.agent || "<name>"}`));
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
      suggest: {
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
            throw new CardError("unclaimed", `${c.id} has no claim yet for ${missing.join(", ")}`, fix(`card claim ${c.id} ${missing[0]} --result pass --evidence <ref> --note <line>`));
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
      const f = given || (c === "bad-card" ? `git diff -- ${q(sources[0]?.source ?? ".plans")}` : refused ? rerun : `${SELF} card ${verb} --help`);
      return envelope(name, refused ? REFUSED : COULD_NOT_RUN, null, [err(c, e.message, f)], sources);
    }
    if (code && /^E[A-Z]+$/.test(code)) return envelope(name, COULD_NOT_RUN, null, [err("unreadable", e.message, rerun)], sources);
    throw e;
  }
}

// --- the command line -----------------------------------------------------------------------------------

function printCard(env: Envelope) {
  const d = env.data as Data;
  if (env.verb === "card list") {
    for (const c of d.cards) {
      const n = c.acceptance;
      console.log(`${c.id.padEnd(8)} ${c.status.padEnd(8)} ${n.verified}/${n.items} verified  ${c.title}${c.agent ? `  (${c.agent})` : ""}`);
    }
    if (!d.cards.length) console.log("no cards");
  } else if (env.verb === "card show") process.stdout.write(lib.card.serialiseCard(d as Card));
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
  else if (env.ok) console.log(`jstack ${d.version}: ${d.files} copied files match ${LOCK}`);
  for (const e of env.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
}

type Opt = { type: "string" | "boolean"; required?: boolean; choices?: string[]; default?: string; meta?: string; help: string };
type Verb = { help: string; opts: Record<string, Opt>; args?: string[]; rest?: string };

const KITCHEN: Opt = { type: "string", default: ".", meta: "KITCHEN_DIR", help: "the kitchen's root (default: here)" };
const AGENT: Opt = { type: "string", meta: "NAME", help: "your name; defaults to the card's agent" };
const DRY: Opt = { type: "boolean", help: "say what would change and write nothing" };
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
  "card suggest": { help: "propose a change for a human to accept or reject", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"], rest: "TEXT" },
  "card review": { help: "hand a doing card to a human: it moves to review", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card log": { help: "add one line to the card's log", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"], rest: "TEXT" },
};

const synopsis = (name: string, v: Verb) => {
  const opts = Object.entries(v.opts).map(([k, o]) => {
    const s = `--${k}${o.type === "string" ? ` ${o.choices ? `{${o.choices.join(",")}}` : (o.meta ?? k.toUpperCase())}` : ""}`;
    return o.required ? s : `[${s}]`;
  });
  return `usage: jstack ${name} ${[...opts, "[--json]", ...(v.args ?? []), ...(v.rest ? [`${v.rest} [${v.rest} ...]`] : [])].join(" ")}`;
};
const topUsage = () =>
  `usage: jstack {sync,check,hooks,card} ...\n\n${Object.entries(VERBS)
    .map(([k, v]) => `  ${k.padEnd(14)} ${v.help}`)
    .join("\n")}`;
function usageError(usage: string, why: string): never {
  console.error(`${usage}\njstack: error: ${why}`);
  process.exit(2);
}

function parse(name: string, v: Verb, args: string[]): Record<string, any> {
  const options = Object.fromEntries(Object.entries(v.opts).map(([k, o]) => [k, { type: o.type }])) as Record<string, { type: "string" | "boolean"; short?: string }>;
  options.json = { type: "boolean" };
  options.help = { type: "boolean", short: "h" };
  let r: { values: Record<string, any>; positionals: string[] };
  try {
    r = parseArgs({ args, options, allowPositionals: true, strict: true });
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
  if (r.positionals.length < want.length + (v.rest ? 1 : 0)) missing.push(...[...want, ...(v.rest ? [v.rest] : [])].slice(r.positionals.length));
  if (missing.length) usageError(synopsis(name, v), `the following arguments are required: ${missing.join(", ")}`);
  if (!v.rest && r.positionals.length > want.length) usageError(synopsis(name, v), `unrecognized arguments: ${r.positionals.slice(want.length).join(" ")}`);
  for (const [k, o] of Object.entries(v.opts)) {
    if (o.choices && r.values[k] !== undefined && !o.choices.includes(r.values[k]))
      usageError(synopsis(name, v), `argument --${k}: invalid choice: '${r.values[k]}' (choose from ${o.choices.join(", ")})`);
    r.values[k] ??= o.default;
  }
  return { ...r.values, positionals: r.positionals };
}

export async function main(argv: string[]): Promise<number> {
  const [verb, sub] = argv;
  const name = verb === "card" ? `card ${sub ?? ""}` : verb;
  if (verb === "-h" || verb === "--help") {
    console.log(topUsage());
    return 0;
  }
  if (!(name in VERBS)) usageError(topUsage(), verb === "card" ? `card needs one of list, show, take, claim, suggest, review, log` : `no verb ${verb ?? ""}`.trim());
  const a = parse(name, VERBS[name], argv.slice(verb === "card" ? 2 : 1));
  let env: Envelope;
  if (verb === "card") {
    const [id, item] = a.positionals;
    const text = a.positionals.slice(1);
    env = await card(sub, a.kitchen, { id, item, text, agent: a.agent, result: a.result, evidence: a.evidence, note: a.note, ready: a.ready }, argv);
  } else if (verb === "sync") env = sync(a.from, a.to, a["allow-uncommitted"], a["dry-run"]);
  else if (verb === "hooks") env = a.runtime === "git" ? gitHooks(a.kitchen, a["dry-run"]) : hooks(a.kitchen, a["dry-run"]);
  else env = check(a.kitchen);
  if (a.json) console.log(dumps(env));
  else printText(env);
  return env.exit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) process.exitCode = await main(process.argv.slice(2));
