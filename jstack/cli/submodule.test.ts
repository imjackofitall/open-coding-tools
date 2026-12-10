// Tests for stations in a kitchen whose code sits in a submodule, with submodule.recurse=true as plugin-studio has
// it: the main checkout's submodule keeps working whatever a station does, land takes a submodule detached at its
// main, and station new links the kitchen's private setup.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { integrate } from "../executive-chef/integrate.ts";
import { lineCheck } from "../executive-chef/line-check.ts";
import { station as runStation, type StationArgs } from "./jstack.ts";
import { legacyLandingRefusal, provisionManagedDestinations } from "./legacy-destination.ts";
import { keepWorktrees } from "./submodule.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const ACCOUNT = fileURLToPath(new URL("../dashboard/core/account.testkit.ts", import.meta.url));
const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
fs.mkdirSync(path.join(ROOT, ".scratch", "test"), { recursive: true });
const HOME = fs.mkdtempSync(path.join(ROOT, ".scratch", "test", "submodule-"));
after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const ACCOUNT_HOME = path.join(HOME, "account");
const INSTALLATION = path.join(ACCOUNT_HOME, "Library", "Application Support", "jstack");
const REPO = path.join(HOME, "repo");
const SUB = path.join(REPO, "core", "sub");
const A = path.join(REPO, ".stations", "A");
const ASUB = path.join(A, "core", "sub");
const CONFIG = path.join(REPO, ".git", "modules", "core", "sub", "config");

const stationVerb = (verb: string, args: StationArgs) =>
  runStation(verb, args, (root, slice) => legacyLandingRefusal(root, slice, INSTALLATION));

function station(cwd: string, ...args: string[]) {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", "--preload", ACCOUNT, JSTACK, "station", ...args, "--json"], {
    cwd, env: { ...process.env, JSTACK_ACCOUNT_STAND_IN: ACCOUNT_HOME }, encoding: "utf8", timeout: 30_000,
  });
  const env = JSON.parse(p.stdout);
  assert.equal(env.exit, p.status, JSON.stringify(env));
  return { code: p.status, env, stderr: p.stderr };
}
// No hooks from the machine's git config, and no detached auto-maintenance writing into .git as the folder goes.
const run = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { encoding: "utf8" });
function git(cwd: string, ...args: string[]) {
  const p = run(cwd, ...args);
  assert.equal(p.status, 0, `git ${args.join(" ")}: ${p.stderr}`);
  return p.stdout.trim();
}
const commit = (cwd: string, file: string, text: string) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", file);
};
/** The submodule's core.worktree in its shared config: "" when unset, as station new leaves it (STATION-10). */
const worktree = () => run(REPO, "config", "-f", CONFIG, "--get", "core.worktree").stdout.trim();

// A kitchen with core/sub, each with a bare remote, the submodule on main, and submodule.recurse=true.
beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(INSTALLATION, { recursive: true, mode: 0o700 });
  provisionManagedDestinations(INSTALLATION, "initialise", []);
  const sub = path.join(HOME, "sub.git");
  const seed = path.join(HOME, "seed");
  fs.mkdirSync(REPO, { recursive: true });
  git(HOME, "init", "-q", "--bare", "-b", "main", sub);
  git(HOME, "init", "-q", "--bare", "-b", "main", path.join(HOME, "origin.git"));
  git(HOME, "init", "-q", "-b", "main", seed);
  commit(seed, "s1.txt", "s1\n");
  commit(seed, "s2.txt", "s2\n");
  git(seed, "push", "-q", sub, "main");
  git(REPO, "init", "-q", "-b", "main");
  for (const [k, v] of [["core.hooksPath", "no-hooks"], ["maintenance.auto", "false"], ["gc.auto", "0"], ["user.name", "t"], ["user.email", "t@t"]]) git(REPO, "config", k, v);
  git(REPO, "remote", "add", "origin", path.join(HOME, "origin.git"));
  commit(REPO, ".gitignore", ".omp/\nkitchen.config\nnotes.txt\n.scratch/\n");
  git(REPO, "submodule", "add", "-q", sub, "core/sub");
  git(REPO, "commit", "-qm", "sub");
  git(SUB, "config", "core.hooksPath", "no-hooks");
  git(REPO, "push", "-q", "-u", "origin", "main");
  git(REPO, "config", "submodule.recurse", "true");
  fs.writeFileSync(path.join(REPO, "kitchen.config"), '[tests]\ncommand = "the suite"\n\n[paths.shared]\ntodos = "work/todos"\ntrail = ".plans/trail"\n');
});

/** Station A moves the submodule by one commit, as a cook does. */
function moveSub(file: string) {
  assert.equal(station(REPO, "new", "A", "--holder", "cook-a").code, 0);
  commit(ASUB, file, `${file}\n`);
  git(A, "add", "core/sub");
  git(A, "commit", "-qm", `sub ${file}`);
  return git(ASUB, "rev-parse", "HEAD");
}

test("STATION-6 a station merge with submodule.recurse=true leaves the main checkout's submodule working", () => {
  assert.notEqual(worktree(), "");
  const subHead = moveSub("x.txt");
  // Main moves while the slice is cooked, so integrate merges main into the station before it lands.
  commit(REPO, "m.txt", "m\n");
  const sh = { test: () => ({ status: 0, output: "PASS stand-in suite\n" }), rebuild: () => ({ status: 0, output: "" }), tidy: () => {} };
  const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: true, trail: ".plans/trail/o.tsv", cwd: REPO }, stationVerb, () => {}, sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(r.data!.merged, true);
  // The main checkout's submodule still works, with no core.worktree to repoint, still on main (not detached), at the
  // slice's commit, and clean.
  assert.equal(worktree(), "");
  assert.equal(git(SUB, "branch", "--show-current"), "main");
  assert.deepEqual([git(SUB, "rev-parse", "HEAD"), git(REPO, "rev-parse", "main:core/sub")], [subHead, subHead]);
  assert.equal(git(REPO, "status", "--porcelain"), "");
});

test("STATION-6 a repointed core.worktree is put back, refused by station new and reported by line-check", () => {
  // As git submodule add set it: the main checkout's own submodule. Station new unsets it.
  const home = worktree();
  moveSub("x.txt");
  assert.equal(worktree(), "");
  // git sets it again as it clones or repopulates a submodule, and then a cook's `git submodule update` in its
  // station repoints it at the station, as it did in plugin-studio. During a station step, the step unsets it.
  const update = () => {
    git(REPO, "config", "-f", CONFIG, "core.worktree", home);
    commit(ASUB, "y.txt", "y\n");
    git(A, "submodule", "update");
  };
  keepWorktrees(REPO, update);
  assert.equal(worktree(), "");
  git(SUB, "status");

  // Outside one, it stays repointed: new refuses and line-check reports it, each with a fix that works.
  update();
  assert.notEqual(worktree(), home);
  assert.notEqual(run(SUB, "status").status, 0);
  const refused = station(REPO, "new", "B", "--holder", "cook-b");
  assert.deepEqual([refused.code, refused.env.errors[0].code], [2, "submodule-repointed"]);
  assert.ok(!fs.existsSync(path.join(REPO, ".stations", "B")));
  const checked = lineCheck(stationVerb, REPO);
  assert.deepEqual(checked.errors.map((e) => e.code), ["submodule-repointed"]);
  assert.equal(checked.exit, 1);
  const fix = spawnSync("bash", ["-c", refused.env.errors[0].fix], { cwd: REPO, encoding: "utf8" });
  assert.equal(fix.status, 0, fix.stderr);
  assert.equal(worktree(), "");
  git(SUB, "status");
  assert.deepEqual(lineCheck(stationVerb, REPO).errors, []);
  assert.equal(station(REPO, "new", "B", "--holder", "cook-b").code, 0);

  // Repointed again outside a step, as plugin-studio's first land met it: land unsets it before it lands.
  update();
  assert.notEqual(worktree(), home);
  const land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.equal(worktree(), "");
  assert.equal(git(SUB, "rev-parse", "HEAD"), git(REPO, "rev-parse", "main:core/sub"));
});

test("STATION-7 detached at or behind main lands, detached elsewhere is refused", () => {
  // As plugin-studio's chef has it after a core landing: the submodule's main has moved on, and the checkout is
  // detached behind it, at the commit the main checkout's gitlink names.
  const gitlink = git(SUB, "rev-parse", "HEAD");
  commit(SUB, "s3.txt", "s3\n");
  git(SUB, "checkout", "-q", "--detach", gitlink);
  assert.equal(station(REPO, "new", "A", "--holder", "cook-a").code, 0);
  git(ASUB, "merge", "-q", "--ff-only", "main");
  commit(ASUB, "x.txt", "x.txt\n");
  git(A, "add", "core/sub");
  git(A, "commit", "-qm", "sub x");
  const subHead = git(ASUB, "rev-parse", "HEAD");
  const [parentBase, subBase] = [git(REPO, "rev-parse", "main"), git(SUB, "rev-parse", "main")];

  // Detached off main: refused, with a fix that never switches, and nothing moves.
  git(SUB, "checkout", "-q", "--detach", "main");
  commit(SUB, "off.txt", "off\n");
  const off = git(SUB, "rev-parse", "HEAD");
  const refused = station(REPO, "land", "A");
  assert.deepEqual([refused.code, refused.env.errors[0].code], [3, "not-on-main"]);
  assert.doesNotMatch(refused.env.errors[0].fix, /switch/);
  assert.deepEqual([git(REPO, "rev-parse", "main"), git(SUB, "rev-parse", "main"), git(SUB, "rev-parse", "HEAD")], [parentBase, subBase, off]);
  // The fix keeps the chef's commit on a branch before it detaches at main, so it leaves nothing behind.
  const kept = `kept-${off.slice(0, 12)}`;
  assert.equal(refused.env.errors[0].fix, `git -C core/sub branch ${kept} ${off} && git -C core/sub checkout --detach main`);
  const fixed = spawnSync("sh", ["-c", refused.env.errors[0].fix], { cwd: REPO, encoding: "utf8" });
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.doesNotMatch(fixed.stderr, /leaving|behind/);
  assert.deepEqual([git(SUB, "rev-parse", kept), git(SUB, "rev-parse", "HEAD")], [off, subBase]);

  // Detached behind main: main and the checkout move to the slice's commit, by ref, still detached.
  git(SUB, "checkout", "-q", "--detach", gitlink);
  const land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.deepEqual([git(SUB, "rev-parse", "main"), git(SUB, "rev-parse", "HEAD"), git(REPO, "rev-parse", "main:core/sub")], [subHead, subHead, subHead]);
  assert.equal(run(SUB, "symbolic-ref", "-q", "HEAD").status, 1);
  assert.deepEqual(["s3.txt", "x.txt"].map((f) => fs.readFileSync(path.join(SUB, f), "utf8")), ["s3\n", "x.txt\n"]);
  assert.equal(worktree(), "");
});

test("STATION-10 a cook's git submodule update in a station leaves the main checkout's submodule config unchanged", () => {
  moveSub("x.txt");
  const config = fs.readFileSync(CONFIG, "utf8");
  // A cook's plain git, outside any station step: --init, then after moving the station's submodule off its gitlink.
  git(A, "submodule", "update", "--init");
  commit(ASUB, "y.txt", "y\n");
  git(A, "submodule", "update");
  // And the main checkout's own, which writes one only where it finds one.
  git(REPO, "submodule", "update", "--init");
  assert.equal(fs.readFileSync(CONFIG, "utf8"), config);
  // Each checkout's submodule works, each in its own folder.
  assert.deepEqual([git(SUB, "rev-parse", "--show-toplevel"), git(ASUB, "rev-parse", "--show-toplevel")], [SUB, ASUB].map((d) => fs.realpathSync(d)));
  assert.equal(git(SUB, "branch", "--show-current"), "main");
});

test("STATION-11 after land, the main checkout's submodule status names no stale commit", () => {
  // As a recursing pull leaves it: detached at the commit main's gitlink names.
  git(SUB, "checkout", "-q", "--detach", "HEAD");
  const subHead = moveSub("x.txt");
  const land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.equal(git(SUB, "rev-parse", "HEAD"), subHead);
  assert.equal(git(SUB, "status").split("\n")[0], `HEAD detached at ${git(SUB, "rev-parse", "--short", "HEAD")}`);
});

test("STATION-9 a station's plain git never recurses", () => {
  const subHead = moveSub("x.txt");
  // The station sees false, from its own worktree config; the main checkout and the shared config keep true.
  assert.deepEqual([git(A, "config", "--get", "submodule.recurse"), git(REPO, "config", "--get", "submodule.recurse")], ["false", "true"]);
  assert.equal(git(REPO, "config", "--local", "--get", "submodule.recurse"), "true");
  // A plain checkout back past the gitlink's move leaves the station's submodule where the cook put it.
  git(A, "checkout", "-q", "--detach", "HEAD~1");
  assert.equal(git(ASUB, "rev-parse", "HEAD"), subHead);
  git(A, "checkout", "-q", "slice/A");
  // A plain checkout of one side of a conflict, as a cook resolves a merge.
  commit(A, "c.txt", "station\n");
  commit(REPO, "c.txt", "main\n");
  assert.notEqual(run(A, "merge", "-q", "main").status, 0);
  git(A, "checkout", "--theirs", "--", "c.txt");
  assert.equal(fs.readFileSync(path.join(A, "c.txt"), "utf8"), "main\n");
  git(A, "merge", "--abort");
});

test("STATION-8 station new links the kitchen's private setup", () => {
  fs.mkdirSync(path.join(REPO, ".omp"));
  fs.writeFileSync(path.join(REPO, ".omp", "cook.yml"), "cook\n");
  fs.writeFileSync(path.join(REPO, "notes.txt"), "the chef's\n");
  fs.appendFileSync(path.join(REPO, "kitchen.config"), '\n[paths.local]\nnotes = "notes.txt"\ntracked = ".gitignore"\n');
  const r = station(REPO, "new", "A", "--holder", "cook-a");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.env.data.linked, [".omp", "kitchen.config", "notes.txt"]);
  for (const p of r.env.data.linked) assert.equal(fs.readlinkSync(path.join(A, p)), path.join(fs.realpathSync(REPO), p));
  assert.equal(fs.readFileSync(path.join(A, ".omp", "cook.yml"), "utf8"), "cook\n");
  // A tracked file is the station's own, never a link.
  assert.ok(!fs.lstatSync(path.join(A, ".gitignore")).isSymbolicLink());
  assert.deepEqual([git(A, "status", "--porcelain"), git(REPO, "status", "--porcelain")], ["", ""]);
});
