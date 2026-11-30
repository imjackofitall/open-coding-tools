// Read-only probes: the tools, a free port, the candidate kitchens, and what a kitchen already has (plan §10).
// Nothing here writes.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { capture } from "./run.js";
import { commands, plist, WRITES } from "./steps.js";

/** The checks (§7.1). need: why prep needs it. brew: its formula. */
export const TOOLS = [
  { tool: "git", argv: ["git", "--version"], need: "everything", brew: "git", url: "https://git-scm.com/downloads" },
  { tool: "node", argv: ["node", "--version"], need: "jstack and the display", brew: "node", url: "https://nodejs.org/en/download", min: 24 },
  { tool: "npm", argv: ["npm", "--version"], need: "the display", brew: "node", url: "https://nodejs.org/en/download" },
  { tool: "jq", argv: ["jq", "--version"], need: "the gates", brew: "jq", url: "https://jqlang.org/download/" },
  { tool: "bash", argv: ["bash", "--version"], need: "the gates", brew: "bash", url: "https://www.gnu.org/software/bash/" },
  { tool: "uname", argv: ["uname", "-s"] },
  { tool: "macos", argv: ["sw_vers", "-productVersion"], mac: true },
  { tool: "uid", argv: ["id", "-u"] },
];

export const versionOf = (text) => (text.match(/\d+(\.\d+)+/) ?? [""])[0];

export function onPath(cmd) {
  return (process.env.PATH ?? "").split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, cmd)));
}

/** How to get a missing tool: brew when it's there, the project's download page otherwise. */
export const installLine = (t) => (onPath("brew") ? `brew install ${t.brew}` : t.url);

/** 127.0.0.1:port takes no connection within 200 ms. */
export function portFree(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const end = (free) => {
      s.destroy();
      resolve(free);
    };
    s.setTimeout(200, () => end(true));
    s.once("connect", () => end(false));
    s.once("error", () => end(true));
  });
}

export async function freePort(from = 3333) {
  for (let p = from; p < from + 100; p++) if (await portFree(p)) return p;
  return from;
}

export async function toplevel(dir) {
  const r = await capture(["git", "-C", dir, "rev-parse", "--show-toplevel"]);
  return r.code === 0 ? fs.realpathSync(r.out.trim()) : null;
}

/** Repos beside the checkout, each marked set up (with its lock's version) or not. Read, never written. */
export function siblings(oct) {
  const parent = path.dirname(oct);
  let names = [];
  try {
    names = fs.readdirSync(parent).sort();
  } catch {}
  return names
    .map((name) => path.join(parent, name))
    .filter((dir) => dir !== oct && fs.existsSync(path.join(dir, ".git")))
    .map((dir) => ({ dir, version: lockOf(dir)?.version ?? null }));
}

export function lockOf(repo) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repo, "kitchen", "jstack.lock"), "utf8"));
  } catch {
    return null;
  }
}

/** The envelope a --json command printed, or null. */
export function envelope(text) {
  try {
    const env = JSON.parse(text);
    return env && typeof env === "object" && "exit" in env ? env : null;
  } catch {
    return null;
  }
}

/** The last `fix:` line a command printed (every jstack and dash error has one). */
export function fixIn(text) {
  const all = [...String(text).matchAll(/^\s*fix: (.+)$/gm)];
  return all.length ? all.at(-1)[1].trim() : null;
}

/** sync's or the hooks verb's preview says nothing would change. */
export function noChange(env) {
  if (!env?.ok || !env.data) return false;
  const d = env.data;
  if ("changed" in d && typeof d.changed === "boolean") return !d.changed;
  return ["added", "changed", "removed"].every((k) => !d[k] || (Array.isArray(d[k]) ? d[k].length === 0 : !d[k]));
}

/** `git status --porcelain -z` as Map(path -> XY). */
export function parsePorcelain(text) {
  const map = new Map();
  const parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    map.set(e.slice(3), e.slice(0, 2));
    if (e[0] === "R" || e[0] === "C") i++; // a rename's second field is where it came from
  }
  return map;
}

/** The paths prep writes that git would commit here: WRITES less any the repo ignores (many ignore .claude/). */
export async function plateable(repo) {
  const r = await Promise.all(WRITES.map((p) => capture(["git", "-C", repo, "check-ignore", "-q", "--", p])));
  return WRITES.filter((_, i) => r[i].code !== 0);
}

export async function porcelain(repo, paths = []) {
  const r = await capture(["git", "-C", repo, "status", "--porcelain", "-z", "--untracked-files=all", "--", ...paths]);
  return parsePorcelain(r.out);
}

/** True when the kitchen's board has a card: any .plans/<area>/cards/<file>.md. */
export function hasCards(repo) {
  const plans = path.join(repo, ".plans");
  let areas = [];
  try {
    areas = fs.readdirSync(plans, { withFileTypes: true }).filter((a) => a.isDirectory());
  } catch {
    return false;
  }
  return areas.some((a) => {
    try {
      return fs.readdirSync(path.join(plans, a.name, "cards")).some((f) => f.endsWith(".md"));
    } catch {
      return false;
    }
  });
}

/**
 * What the kitchen already has, read-only, all at once. j: the checkout's jstack folder relative to the repo.
 * Returns the facts; states() turns them into the run sheet.
 */
export async function probeKitchen(repo, j, mac) {
  const has = (p) => fs.existsSync(path.join(repo, p));
  const c = commands({ j });
  const run = (argv) => capture(argv, { cwd: repo });
  const lock = lockOf(repo);
  const hasConfig = has("dashboard/dash.config.ts");
  const hasDash = has("dashboard/bin/dash");
  const built = has("dashboard/.next/BUILD_ID");
  const [syncDry, copies, hooksDry, config, ignore, ignoreLocks, hooksPath, dirty] = await Promise.all([
    run(c.syncDry),
    lock ? run(c.check) : null,
    has("kitchen/cli/jstack.ts") ? run(c.hooksDry) : null,
    hasConfig && hasDash ? run(c.config) : null,
    run(c.checkIgnore),
    run(c.checkIgnoreLocks),
    run(["git", "config", "--get", "core.hooksPath"]),
    porcelain(repo, WRITES),
  ]);
  const cfg = envelope(config?.out ?? "");
  const card = cfg?.ok ? cfg.data : null;
  const kitchen = card?.kitchen ?? path.basename(repo);
  const [status, keychain] = await Promise.all([
    mac && hasConfig && hasDash && built ? run(c.status) : null,
    mac ? run(commands({ j, card: { name: kitchen } }).keychain) : null,
  ]);
  return {
    lock,
    sync: envelope(syncDry.out),
    copies: copies ? envelope(copies.out) : null,
    hooks: hooksDry ? envelope(hooksDry.out) : null,
    hasConfig,
    hasDash,
    hasTeam: has("kitchen.config"),
    hasCards: hasCards(repo),
    card,
    kitchen,
    ignored: ignore.code === 0 && ignoreLocks.code === 0,
    ignoredScratch: ignore.code === 0,
    ignoredLocks: ignoreLocks.code === 0,
    hooksPath: hooksPath.out.trim() || null,
    built,
    running: status?.code === 0,
    keychain: keychain?.code === 0,
    login: mac && fs.existsSync(plist(kitchen)),
    dirty: [...dirty.keys()],
    hasScratchDash: has(".scratch/dash"),
  };
}

/** Each step's state from the facts: done, todo, update or skip, with why. */
export function states(f, mac) {
  const synced = Boolean(f.lock) && noChange(f.sync);
  const s = {};
  s.sync = !f.lock ? { state: "todo" } : synced ? { state: "done" } : f.sync?.ok
    ? { state: "update", why: `jstack ${f.sync.data?.version ?? "?"} has changes` }
    : { state: "todo", why: f.sync?.errors?.[0]?.message ?? "sync --dry-run gave no envelope" };
  s.team = f.hasTeam ? { state: "done", why: "kitchen.config is there, and it's yours" } : { state: "todo" };
  s.board = f.hasCards ? { state: "done", why: "the board has cards" } : { state: "todo" };
  s.gates = synced && noChange(f.hooks) && f.hooksPath === "kitchen/git-hooks" ? { state: "done" } : { state: "todo" };
  s.card = f.hasConfig && f.ignored ? { state: "done" } : { state: "todo" };
  if (!mac) {
    for (const k of ["build", "key", "login"]) s[k] = { state: "skip", why: "macOS only" };
  } else {
    // dash install makes the owner key too, so a build without the key still has work.
    s.build = f.built && synced && f.keychain ? { state: "done" } : f.built ? { state: "update", why: f.keychain ? undefined : "no owner key yet" } : { state: "todo" };
    s.key = f.running && s.build.state === "done" ? { state: "done" } : f.running ? { state: "update" } : { state: "todo" };
  }
  return s;
}
