// The run's manifest (.scratch/prep/runs/<time>.json) and `prep undo` (plan §9).
// Before step 4 it records what was there; after each step, every file git sees that step create, change or
// delete, with its hash. Undo puts back only files whose hash is still the one the run left.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { capture, Log, Runner, shq } from "./run.js";
import { porcelain, toplevel } from "./probes.js";
import { commands, plist } from "./steps.js";

/** Ignored paths a run can create, by route. git never lists them, so the manifest notes whether each was there. */
export const IGNORED = {
  kitchen: ["dashboard/node_modules", "dashboard/.next", "dashboard/next-env.d.ts", ".scratch/dash"],
  workshop: ["node_modules"],
};

/** Files a kitchen run writes that a repo may ignore (many ignore .claude/), so git can't say they changed. The
 *  manifest keeps each one's text from before the run, and undo writes it back. */
export const WATCH = {
  kitchen: [".claude/settings.json", ".gitignore", "dashboard/dash.config.ts", "dashboard/.gitignore", "kitchen.config"],
  workshop: [],
};

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export const prepDir = (repo) => path.join(repo, ".scratch", "prep");
export const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace(/:/g, "-");

export function sha(file) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/** Make .scratch/prep/ with a .gitignore of `*`, so git never sees prep's own files. */
export function ensureDir(repo) {
  const dir = prepDir(repo);
  fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  return dir;
}

export function readState(repo) {
  try {
    return JSON.parse(fs.readFileSync(path.join(prepDir(repo), "state.json"), "utf8"));
  } catch {
    return {};
  }
}

export function writeState(repo, patch) {
  const file = path.join(ensureDir(repo), "state.json");
  fs.writeFileSync(file, JSON.stringify({ ...readState(repo), ...patch }, null, 2) + "\n");
}

export class Manifest {
  #base;
  #watch = {};

  constructor(repo, id, fields) {
    this.repo = repo;
    this.id = id;
    this.file = path.join(prepDir(repo), "runs", `${id}.json`);
    this.data = { id, repo, ...fields, steps: [], files: {}, startedAt: new Date().toISOString() };
  }

  /** Before step 4: HEAD, git status, which ignored paths were there, and the watched files' text. */
  async begin(before, ignored, watch = []) {
    ensureDir(this.repo);
    const head = await capture(["git", "-C", this.repo, "rev-parse", "HEAD"]);
    this.#base = await porcelain(this.repo);
    this.#watch = Object.fromEntries(watch.map((p) => [p, readText(path.join(this.repo, p))]));
    this.data.head = head.code === 0 ? head.out.trim() : null;
    this.data.status = Object.fromEntries(this.#base);
    this.data.existed = Object.fromEntries(ignored.map((p) => [p, fs.existsSync(path.join(this.repo, p))]));
    Object.assign(this.data, before);
    this.save();
  }

  /** Carry on a run that stopped short: its record of what was there before, and its files so far. Watched files it
   *  hasn't touched are as they were before it. */
  static resume(repo, data, watch = []) {
    const m = new Manifest(repo, data.id, {});
    m.data = data;
    m.#base = new Map(Object.entries(data.status ?? {}));
    m.#watch = Object.fromEntries(watch.filter((p) => !data.files[p]).map((p) => [p, readText(path.join(repo, p))]));
    return m;
  }

  /** After a step: what it wrote, from git's view of the tree, and each touched file's hash now. */
  async step(record) {
    const now = await porcelain(this.repo);
    const files = this.data.files;
    const touched = [];
    for (const [p, xy] of now) {
      if (files[p] || this.#base.get(p) === xy) continue;
      // A path already dirty before the run can't be told apart from the run's edit: leave it out.
      if (this.#base.has(p)) continue;
      files[p] = { kind: xy === "??" ? "created" : xy.includes("D") ? "deleted" : "changed", step: record.n };
      touched.push(p);
    }
    // Watched files git didn't list: ignored ones. Their text from before is all undo has to go back to.
    for (const [p, before] of Object.entries(this.#watch)) {
      if (files[p] || this.#base.has(p)) continue;
      const text = readText(path.join(this.repo, p));
      if (text === before) continue;
      files[p] = before === null ? { kind: "created", step: record.n } : { kind: "changed", step: record.n, before };
      touched.push(p);
    }
    for (const p of Object.keys(files)) files[p].sha = sha(path.join(this.repo, p));
    this.data.steps.push({ ...record, files: touched.length });
    this.save();
  }

  set(fields) {
    Object.assign(this.data, fields);
    this.save();
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2) + "\n");
  }
}

export function runs(repo) {
  try {
    return fs.readdirSync(path.join(prepDir(repo), "runs")).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

/** The newest run that is still the tree's: not undone and not committed. Null when there is none. */
export function openRun(repo) {
  const last = runs(repo).at(-1);
  if (!last) return null;
  const m = JSON.parse(fs.readFileSync(path.join(prepDir(repo), "runs", last), "utf8"));
  return m.route === "kitchen" && !m.undoneAt && !m.commit ? m : null;
}

function prune(repo, rel) {
  for (let d = path.dirname(path.join(repo, rel)); d.startsWith(repo + path.sep); d = path.dirname(d)) {
    try {
      fs.rmdirSync(d);
    } catch {
      return;
    }
  }
}

/** `prep undo [<run>]`: shows its plan, then does it, newest step first. Returns prep's exit code. */
export async function undo(flags, events, which) {
  const repo = await toplevel(flags.repo ?? process.cwd());
  events.emit({ type: "begin", route: "undo", oct: null, dryRun: flags.dryRun, steps: [{ n: 1, name: "undo", title: "undo" }] });
  const end = (exit, summary) => (events.emit({ type: "end", exit, summary, run: null }), exit);
  const fail = (exit, message, fix = null) => {
    events.emit({ type: "failed", n: 1, exit, cmd: "prep undo", code: null, message, fix, log: null });
    return end(exit, message);
  };
  events.emit({ type: "step", n: 1, name: "undo", title: "undo" });
  if (!repo) return fail(2, "not in a git repo", "cd <kitchen> && prep undo");
  const all = runs(repo);
  const name = which ? (which.endsWith(".json") ? which : `${which}.json`) : all.at(-1);
  if (!name || !all.includes(name)) return fail(2, which ? `no run ${which} in ${prepDir(repo)}/runs` : "no run to undo", `ls ${path.join(prepDir(repo), "runs")}`);
  const file = path.join(prepDir(repo), "runs", name);
  const m = JSON.parse(fs.readFileSync(file, "utf8"));
  if (m.undoneAt) return fail(3, `run ${m.id} was undone at ${m.undoneAt}`, `ls ${path.dirname(file)}`);
  if (m.commit) return fail(3, `run ${m.id} made commit ${m.commit.slice(0, 7)}; undo won't undo a commit`, `git revert ${m.commit}`);

  // The plan.
  const say = (text, level = "info") => events.emit({ type: "note", n: 1, level, text });
  const c = commands({ j: ".", card: { name: m.kitchen } });
  // Outside the tree: the LaunchAgent and the Keychain item, only when this run made them (absent before steps 11 and 9).
  const act = {
    service: m.loginExisted === false && (m.serviceInstalled || fs.existsSync(plist(m.kitchen))),
    stop: m.displayStarted && !m.displayRunning,
    keychain: m.keychainExisted === false && (await capture(c.keychain)).code === 0,
    hooksPath: [], board: [], cardKey: null,
    remove: [], restore: [], rewrite: [], kept: [], extra: [],
  };
  // core.hooksPath, only when the run set it and nobody has moved it since.
  if (m.hooksPathSet && (await capture(["git", "-C", repo, "config", "--get", "core.hooksPath"])).out.trim() === m.hooksPathSet) {
    act.hooksPath.push(m.hooksPathBefore ? ["git", "config", "core.hooksPath", m.hooksPathBefore] : ["git", "config", "--unset", "core.hooksPath"]);
    if (m.chainSet) act.hooksPath.push(["git", "config", "--unset", "jstack.hooks.chain"]);
  }
  // The board (step 6): its commits come off and its files go only while HEAD is where the run left it and each file
  // is as the run wrote it. Otherwise someone has built on it, and it stays.
  const b = m.board;
  if (b) {
    const head = (await capture(["git", "-C", repo, "rev-parse", "-q", "--verify", "HEAD"])).out.trim() || null;
    const left = b.files.filter((f) => sha(path.join(repo, f.path)) !== null);
    if (head !== b.to || left.some((f) => sha(path.join(repo, f.path)) !== f.sha)) act.kept.push(path.dirname(b.files[0]?.path ?? ".plans"));
    else {
      const paths = left.map((f) => f.path);
      if (b.to !== b.from) {
        act.board.push(b.from ? ["git", "update-ref", "-m", "prep undo", "HEAD", b.from, b.to] : ["git", "update-ref", "-d", "HEAD", b.to]);
        if (paths.length) act.board.push(["git", "rm", "-q", "--cached", "--ignore-unmatch", "--", ...paths]);
      }
      act.remove.push(...paths);
      if (b.key && fs.existsSync(b.key)) act.cardKey = b.key;
    }
  }
  for (const [p, f] of Object.entries(m.files ?? {})) {
    const now = sha(path.join(repo, p));
    if (f.kind === "created" && now === null) continue; // already gone
    if (now !== f.sha) act.kept.push(p);
    else if (f.kind === "created") act.remove.push(p);
    else if (typeof f.before === "string") act.rewrite.push([p, f.before]);
    else act.restore.push(p);
  }
  for (const [p, was] of Object.entries(m.existed ?? {})) if (!was && fs.existsSync(path.join(repo, p))) act.extra.push(p);
  say(`undo run ${m.id} in ${repo}, newest step first:`);
  if (act.service) say(`run ${shq(c.serviceRemove)}: it removes ${plist(m.kitchen)}, which the run made`);
  if (act.stop) say(`run ${shq(c.stop)}`);
  if (act.keychain) say(`run ${shq(c.keychainDelete)}: the run made that Keychain item`);
  for (const argv of act.hooksPath) say(`run ${shq(argv)}: the run set git's core.hooksPath`);
  for (const argv of act.board) say(`run ${shq(argv)}: the run committed the board`);
  if (act.cardKey) say(`delete ${act.cardKey}, the card key the run made`);
  if (act.restore.length) say(`restore ${act.restore.length} changed files from ${m.head?.slice(0, 7)}`);
  for (const [p] of act.rewrite) say(`put back ${p} as it was before the run`);
  if (act.remove.length) say(`delete ${act.remove.length} files the run made`);
  for (const p of act.extra) say(`delete ${p}${fs.statSync(path.join(repo, p)).isDirectory() ? "/" : ""}, which the run made`);
  for (const p of act.kept) say(`keep ${p}: edited since the run`, "warn");
  if (flags.dryRun) return end(0, "dry run: nothing undone");
  const go = await events.ask({ id: "undo", n: 1, text: `Undo run ${m.id}?`, choices: [{ value: true, label: "yes" }, { value: false, label: "no" }], default: true });
  if (!go) return end(0, "left as it is");

  const log = new Log();
  log.open(path.join(prepDir(repo), "logs", m.id));
  const runner = new Runner(events, log);
  const sh = (argv) => runner.run(1, "undo.log", argv, { cwd: repo });
  let failed = 0;
  if (act.service) failed += (await sh(c.serviceRemove)).exit !== 0;
  if (act.stop) failed += (await sh(c.stop)).exit !== 0;
  if (act.keychain) failed += (await sh(c.keychainDelete)).exit !== 0;
  for (const argv of act.hooksPath) failed += (await sh(argv)).exit !== 0;
  for (const argv of act.board) failed += (await sh(argv)).exit !== 0;
  if (act.cardKey) {
    fs.rmSync(act.cardKey, { force: true });
    try {
      fs.rmdirSync(path.dirname(act.cardKey));
    } catch {}
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${act.cardKey}` });
  }
  if (act.restore.length) failed += (await sh(["git", "restore", `--source=${m.head}`, "--", ...act.restore])).exit !== 0;
  for (const [p, text] of act.rewrite) {
    fs.writeFileSync(path.join(repo, p), text);
    events.emit({ type: "line", n: 1, stream: "out", text: `put back ${p}` });
  }
  for (const p of act.remove) {
    fs.rmSync(path.join(repo, p), { force: true });
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${p}` });
  }
  for (const p of act.extra) {
    fs.rmSync(path.join(repo, p), { recursive: true, force: true });
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${p}` });
  }
  for (const p of [...act.remove, ...act.extra]) prune(repo, p);
  m.undoneAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");
  if (failed) return fail(1, "a command failed; the tape says which");
  events.emit({ type: "done", n: 1, ms: 0, summary: act.kept.length ? `undone; kept ${act.kept.join(", ")}` : "undone" });
  return end(0, `undid run ${m.id}`);
}
