// The run's manifest (.scratch/prep/runs/<time>.json) and `prep undo` (plan §9).
// Before step 4 it records what was there; after each step, every file git sees that step create, change or
// delete, with its hash. Undo puts back only files whose hash is still the one the run left.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gitRoutingOverride, installationNonce } from "./approval.js";
import { capture, Log, Runner, shq } from "./run.js";
import { porcelain, toplevel } from "./probes.js";
import { AREA, commands, OMP_EXTENSIONS, OMP_SKILLS, plist } from "./steps.js";

/** Ignored paths a run can create, by route. git never lists them, so the manifest notes whether each was there. */
export const IGNORED = {
  kitchen: ["dashboard/node_modules", "dashboard/.next", "dashboard/next-env.d.ts", ".scratch/dash"],
  workshop: ["node_modules"],
};

/** Files a kitchen run writes that a repo may ignore (many ignore .claude/), so git can't say they changed. The
 *  manifest keeps each one's text from before the run, and undo writes it back. */
export const WATCH = {
  kitchen: [".claude/settings.json", ".gitignore", "dashboard/dash.config.ts", "dashboard/.gitignore", "kitchen.config", ...OMP_EXTENSIONS],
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
export const stamp = (d = new Date()) => d.toISOString().slice(0, -1).replace(/[:.]/g, "-");

export function sha(file) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link:${crypto.createHash("sha256").update(fs.readlinkSync(file, { encoding: "buffer" })).digest("hex")}`;
    return st.isFile() ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null;
  } catch {
    return null;
  }
}

function skillLinkSha(repo, rel) {
  for (const dir of [".omp", OMP_SKILLS]) {
    if (!fs.lstatSync(path.join(repo, dir), { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  return sha(path.join(repo, rel));
}

// Revoke can scan receipts while Prep is writing them; never expose partial JSON.
function saveRun(file, data, create = false) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  let moved = false;
  try {
    if (create) fs.linkSync(temp, file);
    else {
      fs.renameSync(temp, file);
      moved = true;
    }
  } finally {
    if (!moved) fs.unlinkSync(temp);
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

export async function localConfig(repo, key) {
  const r = await capture(["git", "-C", repo, "config", "--local", "--no-includes", "--null", "--get-all", key]);
  if (r.code === 1 && !r.err) return null;
  if (r.code !== 0) throw new Error(r.err.trim() || `cannot read local Git config ${key}`);
  return r.out.slice(0, -1);
}

export class Manifest {
  #base;
  #watch = {};
  #newLinks = 0;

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
    const parents = new Set();
    for (const p of [...watch, ...ignored, `${OMP_SKILLS}/skill`, `${AREA.dir}/cards/card`, "kitchen/worker.md"]) {
      for (let dir = path.dirname(p); dir !== "."; dir = path.dirname(dir)) parents.add(dir);
    }
    this.data.absentParents = [...parents].filter((dir) => !fs.lstatSync(path.join(this.repo, dir), { throwIfNoEntry: false }));
    Object.assign(this.data, before);
    saveRun(this.file, this.data, true);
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

  /** Sync is the only authority on which skill links it created, including ignored ones. */
  recordLinks(linked) {
    for (const p of linked) {
      if (path.posix.dirname(p) !== OMP_SKILLS) continue;
      const hash = skillLinkSha(this.repo, p);
      if (!hash?.startsWith("link:")) continue;
      this.data.files[p] = { kind: "created", step: 4, sha: hash, managedLink: true };
      this.#newLinks++;
    }
  }

  unchangedLink(p) {
    const f = this.data.files[p];
    return f.managedLink && skillLinkSha(this.repo, p) === f.sha;
  }

  async plateLinks() {
    const links = Object.keys(this.data.files).filter((p) => this.unchangedLink(p)).map((p) => `:(literal)${p}`);
    return links.length ? [...(await porcelain(this.repo, links)).keys()] : [];
  }

  /** After a step: what it wrote, from git's view of the tree, and each touched file's hash now. */
  async step(record) {
    const now = await porcelain(this.repo);
    const files = this.data.files;
    let touched = this.#newLinks;
    this.#newLinks = 0;
    for (const [p, xy] of now) {
      if (files[p] || this.#base.get(p) === xy) continue;
      if (this.data.route === "kitchen" && p.startsWith(`${OMP_SKILLS}/`)) continue;
      // A path already dirty before the run can't be told apart from the run's edit: leave it out.
      if (this.#base.has(p)) continue;
      files[p] = { kind: xy === "??" ? "created" : xy.includes("D") ? "deleted" : "changed", step: record.n };
      touched++;
    }
    // Watched files git didn't list: ignored ones. Their text from before is all undo has to go back to.
    for (const [p, before] of Object.entries(this.#watch)) {
      if (files[p] || this.#base.has(p)) continue;
      const text = readText(path.join(this.repo, p));
      if (text === before) continue;
      files[p] = before === null ? { kind: "created", step: record.n } : { kind: "changed", step: record.n, before };
      touched++;
    }
    for (const [p, f] of Object.entries(files)) {
      if (!f.managedLink) f.sha = sha(path.join(this.repo, p));
    }
    this.data.steps.push({ ...record, files: touched });
    this.save();
  }

  set(fields) {
    Object.assign(this.data, fields);
    this.save();
  }

  save() {
    saveRun(this.file, this.data);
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

function prune(repo, rel, absentParents) {
  for (let dir = path.dirname(rel); dir !== "."; dir = path.dirname(dir)) {
    if (!absentParents.some((p) => dir === p || dir.startsWith(`${p}/`))) return;
    const d = path.join(repo, dir);
    try {
      if (fs.realpathSync(d) !== d) return;
      fs.rmdirSync(d);
    } catch {
      return;
    }
  }
}

const short = (s) => s.slice(0, 7);
/** "a", "a and b", "a, b and c". */
const and = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

// Requirement: PREP-6 prep undo takes back a run that plated
// A run that committed MUST come back out whole: every commit it made (the board's, the first card's and step 12's),
// the display it started, the core.hooksPath it set, the keys and files it wrote. It does so only while the run's
// commits are the branch's newest and nothing else sits between them; otherwise it MUST refuse and change nothing.
// It ends saying what it took back and the command that sets the kitchen up again (fault T5-4).
// Relied on: PREP-6 a plated run comes back out whole: its commits, the gates and every file
/** `prep undo [<run>]`: shows its plan, then does it, newest step first. Returns prep's exit code. */
export async function undo(flags, events, which) {
  const repo = await toplevel(flags.repo ?? process.cwd());
  events.emit({ type: "begin", route: "undo", oct: null, dryRun: flags.dryRun, steps: [{ n: 1, name: "undo", title: "undo" }] });
  const end = (exit, summary) => (events.emit({ type: "end", exit, summary, run: null }), exit);
  const fail = (exit, message, fix = null, log = null) => {
    events.emit({ type: "failed", n: 1, exit, cmd: "prep undo", code: null, message, fix, log });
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
  if (m.repo !== repo) return fail(3, "this Prep receipt belongs to a different checkout");
  const git = async (...a) => (await capture(["git", "-C", repo, ...a])).out.trim() || null;
  const head = await git("rev-parse", "-q", "--verify", "HEAD");
  const b = m.board;

  // A run that plated: its commits come off too, only while they are the branch's newest and only the run's, so
  // undo never takes back a commit that isn't prep's.
  let plated = null;
  if (m.commit) {
    if (head !== m.commit) {
      return fail(3, `HEAD has moved on from run ${m.id}'s commit ${short(m.commit)}, and undo takes back only the run's own commits`, `git log --oneline ${short(m.commit)}..HEAD`);
    }
    const parent = await git("rev-parse", "-q", "--verify", `${m.commit}^`);
    if ((b && b.from !== m.head) || parent !== (b?.to ?? m.head)) {
      return fail(3, `commits that aren't run ${m.id}'s sit between its own, and undo takes back only the run's own commits`, `git log --oneline ${m.head ? `${short(m.head)}..` : ""}${short(m.commit)}`);
    }
    const list = m.head ? ["diff", "--name-only", "-z", "--no-renames", m.head, m.commit] : ["ls-tree", "-r", "-z", "--name-only", m.commit];
    plated = {
      log: ((await git("log", "--format=%h %s", ...(m.head ? [`${m.head}..${m.commit}`] : [m.commit]))) ?? "").split("\n"),
      ref: m.head ? ["git", "update-ref", "-m", "prep undo", "HEAD", m.head, m.commit] : ["git", "update-ref", "-d", "HEAD", m.commit],
      // The index holds the commits' files: put each back as it was at the run's start.
      index: m.head
        ? ["git", "restore", `--source=${m.head}`, "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"]
        : ["git", "rm", "-r", "-q", "--cached", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"],
      input: (await capture(["git", "-C", repo, ...list])).out,
      show: m.head
        ? `git restore --source=${short(m.head)} --staged -- $(git diff --name-only ${short(m.head)} ${short(m.commit)})`
        : `git rm -r -q --cached -- $(git ls-tree -r --name-only ${short(m.commit)})`,
    };
  }

  // The plan.
  const say = (text, level = "info") => events.emit({ type: "note", n: 1, level, text });
  const c = commands({ j: ".", card: { name: m.kitchen } });
  // Outside the tree: the LaunchAgent and the Keychain item, only when this run made them (absent before steps 11 and 9).
  const act = {
    service: m.loginExisted === false && (m.serviceInstalled || fs.existsSync(plist(m.kitchen))),
    stop: m.displayStarted && !m.displayRunning,
    keychain: m.keychainExisted === false && (await capture(c.keychain)).code === 0,
    hooksPath: [], board: [], keys: [],
    remove: [], restore: [], rewrite: [], kept: [], extra: [],
  };
  for (const [key, { before, after }] of Object.entries(m.gitHooks ?? {})) {
    const current = await localConfig(repo, key);
    if (current === before) continue;
    if (current !== after) act.kept.push(key);
    else act.hooksPath.push({
      key, after, argv: ["git", "config", "--local", ...(before === null ? ["--fixed-value", "--unset", key, after] : [key, before])],
    });
  }
  // The board (step 6): its files go only while each is as the run wrote it. Its commits come off with a plated run's;
  // otherwise only while HEAD is where the run left it. Else someone has built on it, and it stays.
  if (b) {
    const left = b.files.filter((f) => sha(path.join(repo, f.path)) !== null);
    if ((!plated && head !== b.to) || left.some((f) => sha(path.join(repo, f.path)) !== f.sha)) act.kept.push(path.dirname(b.files[0]?.path ?? ".plans"));
    else {
      const paths = left.map((f) => f.path);
      if (!plated && b.to !== b.from) {
        act.board.push(b.from ? ["git", "update-ref", "-m", "prep undo", "HEAD", b.from, b.to] : ["git", "update-ref", "-d", "HEAD", b.to]);
        if (paths.length) act.board.push(["git", "rm", "-q", "--cached", "--ignore-unmatch", "--", ...paths]);
      }
      act.remove.push(...paths);
      if (b.key && fs.existsSync(b.key)) act.keys.push([b.key, "the card key"]);
    }
  }
  // The owner key's public half, which step 9's dash install writes beside git's own files.
  const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
  const pub = common && path.join(common, "jstack", "owner.pub");
  if (m.ownerPubExisted === false && pub && fs.existsSync(pub)) act.keys.push([pub, "the owner key's public half"]);
  for (const [p, f] of Object.entries(m.files ?? {})) {
    const now = f.managedLink ? skillLinkSha(repo, p) : sha(path.join(repo, p));
    if (f.kind === "created" && now === null) continue; // already gone
    if (now !== f.sha) act.kept.push(p);
    else if (f.kind === "created") act.remove.push(p);
    else if (typeof f.before === "string") act.rewrite.push([p, f.before]);
    else act.restore.push(p);
  }
  for (const [p, was] of Object.entries(m.existed ?? {})) if (!was && fs.existsSync(path.join(repo, p))) act.extra.push(p);
  say(`undo run ${m.id} in ${repo}, newest step first:`);
  if (plated) {
    say(`run ${shq(plated.ref)}: it takes off the run's ${plated.log.length} commits: ${plated.log.join("; ")}`);
    say(`run ${plated.show}: the index goes back to ${short(m.head ?? "nothing")}`);
  }
  if (act.service) say(`run ${shq(c.serviceRemove)}: it removes ${plist(m.kitchen)}, which the run made`);
  if (act.stop) say(`run ${shq(c.stop)}`);
  if (act.keychain) say(`run ${shq(c.keychainDelete)}: the run made that Keychain item`);
  for (const { key, argv } of act.hooksPath) say(`run ${shq(argv)}: the run set git's ${key}`);
  for (const argv of act.board) say(`run ${shq(argv)}: the run committed the board`);
  for (const [p, what] of act.keys) say(`delete ${p}, ${what} the run made`);
  if (act.restore.length) say(`restore ${act.restore.length} changed files from ${m.head?.slice(0, 7)}`);
  for (const [p] of act.rewrite) say(`put back ${p} as it was before the run`);
  if (act.remove.length) say(`delete ${act.remove.length} files the run made`);
  for (const p of act.extra) say(`delete ${p}${fs.statSync(path.join(repo, p)).isDirectory() ? "/" : ""}, which the run made`);
  for (const p of act.kept) say(`keep ${p}: edited since the run`, "warn");
  if (flags.dryRun) return end(0, "dry run: nothing undone");
  const override = gitRoutingOverride();
  if (override) return fail(3, `unset ${override} before running prep undo`);
  const go = await events.ask({ id: "undo", n: 1, text: `Undo run ${m.id}?`, choices: [{ value: true, label: "yes" }, { value: false, label: "no" }], default: true });
  if (!go) return end(0, "left as it is");
  if (m.route === "kitchen" && m.approval) {
    // A pending removal has revoked the grant but still identifies the installation to back out.
    let current;
    try {
      current = await installationNonce(repo, true);
    } catch (e) {
      return fail(3, e.message);
    }
    if (current !== m.approval) return fail(3, "checkout approval does not match this Prep run");
  }

  const log = new Log();
  log.open(path.join(prepDir(repo), "logs", m.id));
  const runner = new Runner(events, log);
  const failures = [];
  const sh = async (argv, opts = {}) => {
    const r = await runner.run(1, "undo.log", argv, { cwd: repo, ...opts });
    if (r.exit !== 0) failures.push(r.cmd);
    return r.exit === 0;
  };
  // Every command, even after one fails, so one stuck part never holds the rest back. True when all exit 0.
  const each = async (argvs) => {
    let ok = true;
    for (const argv of argvs) ok = (await sh(argv)) && ok;
    return ok;
  };
  const took = [];
  // The commits first, as they are the newest. If they won't come off, nothing else is touched.
  if (plated) {
    if (!(await sh(plated.ref)) || !(await sh(plated.index, { input: plated.input, show: plated.show }))) {
      return fail(1, `run ${m.id}'s commits didn't come off, so undo changed nothing else`, failures[0], log.where("undo.log"));
    }
    took.push(`its ${plated.log.length} commits (${plated.log.map((l) => l.split(" ")[0]).join(", ")})`);
  }
  if (act.service && (await sh(c.serviceRemove))) took.push("the LaunchAgent");
  if (act.stop && (await sh(c.stop))) took.push("the display it started");
  if (act.keychain && (await sh(c.keychainDelete))) took.push("the Keychain item");
  for (const { key, after, argv } of act.hooksPath) {
    if (await localConfig(repo, key) !== after) act.kept.push(key);
    else if (await sh(argv)) took.push(`git's ${key}`);
  }
  if (act.board.length && (await each(act.board))) took.push("the board's commits");
  for (const [p, what] of act.keys) {
    fs.rmSync(p, { force: true });
    try {
      fs.rmdirSync(path.dirname(p));
    } catch {}
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${p}` });
    took.push(what);
  }
  let wrote = act.restore.length + act.rewrite.length + act.extra.length;
  if (act.restore.length) await sh(["git", "restore", `--source=${m.head}`, "--", ...act.restore]);
  for (const [p, text] of act.rewrite) {
    fs.writeFileSync(path.join(repo, p), text);
    events.emit({ type: "line", n: 1, stream: "out", text: `put back ${p}` });
  }
  for (const p of act.remove) {
    const f = m.files?.[p];
    if (f?.managedLink && skillLinkSha(repo, p) !== f.sha) {
      act.kept.push(p);
      continue;
    }
    fs.rmSync(path.join(repo, p), { force: true });
    wrote++;
    prune(repo, p, m.absentParents ?? []);
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${p}` });
  }
  for (const p of act.extra) {
    fs.rmSync(path.join(repo, p), { recursive: true, force: true });
    prune(repo, p, m.absentParents ?? []);
    events.emit({ type: "line", n: 1, stream: "out", text: `deleted ${p}` });
  }
  if (wrote) took.push(`the ${wrote} ${act.extra.length ? "files and folders" : "files"} it wrote`);
  const what = took.length ? `took back ${and(took)}` : "nothing was left to take back";
  const kept = act.kept.length ? `; kept ${and(act.kept)}, edited since the run` : "";
  if (failures.length) return fail(1, `run ${m.id}: ${what}${kept}, but ${failures[0]} failed`, failures[0], log.where("undo.log"));
  m.undoneAt = new Date().toISOString();
  saveRun(file, m);
  events.emit({ type: "done", n: 1, ms: 0, summary: `${what}${kept}` });
  // The next command: prep again, from where the chef stands, should he want the kitchen set up after all.
  const cwd = fs.realpathSync(process.cwd());
  const bin = m.oct ? path.relative(cwd, path.join(m.oct, "jstack", "prep", "prep")) : "prep";
  const again = shq([m.oct && !bin.startsWith(".") && !path.isAbsolute(bin) ? `./${bin}` : bin, ...(cwd === repo ? [] : ["--repo", repo])]);
  return end(0, `undid run ${m.id}: ${what}${kept}. To set the kitchen up again: ${again}`);
}
