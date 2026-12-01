// Tests for stations in a kitchen whose code sits in a submodule, with submodule.recurse=true as plugin-studio has
// it: the main checkout's submodule keeps working whatever a station does, land takes a submodule detached at its
// main, and station new links the kitchen's private setup. Run: node --test jstack/cli/
// The kitchen lives in .scratch/test/submodule/ and is made fresh for each test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { integrate } from "../executive-chef/integrate.ts";
import { lineCheck } from "../executive-chef/line-check.ts";
import { station as stationVerb } from "./jstack.ts";
import { keepWorktrees } from "./submodule.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const HOME = path.join(ROOT, ".scratch", "test", "submodule");
const REPO = path.join(HOME, "repo");
const SUB = path.join(REPO, "core", "sub");
const A = path.join(REPO, ".stations", "A");
const ASUB = path.join(A, "core", "sub");
const CONFIG = path.join(REPO, ".git", "modules", "core", "sub", "config");

function station(cwd: string, ...args: string[]) {
  const p = spawnSync(process.execPath, [JSTACK, "station", ...args, "--json"], { cwd, encoding: "utf8", timeout: 30_000 });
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
const worktree = () => git(REPO, "config", "-f", CONFIG, "--get", "core.worktree");

// A kitchen with core/sub, each with a bare remote, the submodule on main, and submodule.recurse=true.
beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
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
  fs.writeFileSync(path.join(REPO, "kitchen.config"), '[paths.shared]\ntodos = "work/todos"\ntrail = "work/trail"\n');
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
  const home = worktree();
  const subHead = moveSub("x.txt");
  // Main moves while the slice is cooked, so integrate merges main into the station before it lands.
  commit(REPO, "m.txt", "m\n");
  const sh = { test: () => ({ status: 0, output: "PASS stand-in suite\n" }), rebuild: () => ({ status: 0, output: "" }), tidy: () => {} };
  const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: true, trail: "work/trail/o.tsv", cwd: REPO }, stationVerb, () => {}, sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(r.data!.merged, true);
  // The main checkout's submodule still works, still on main (not detached), at the slice's commit, and clean.
  assert.equal(worktree(), home);
  assert.equal(git(SUB, "branch", "--show-current"), "main");
  assert.deepEqual([git(SUB, "rev-parse", "HEAD"), git(REPO, "rev-parse", "main:core/sub")], [subHead, subHead]);
  assert.equal(git(REPO, "status", "--porcelain"), "");
});

test("STATION-6 a repointed core.worktree is put back, refused by station new and reported by line-check", () => {
  const home = worktree();
  moveSub("x.txt");
  // A cook's `git submodule update` in its station repoints the shared config at the station, as it did in
  // plugin-studio. During a station step, the step puts it back.
  const update = () => {
    commit(ASUB, "y.txt", "y\n");
    git(A, "submodule", "update");
  };
  keepWorktrees(REPO, update);
  assert.equal(worktree(), home);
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
  assert.equal(worktree(), home);
  git(SUB, "status");
  assert.deepEqual(lineCheck(stationVerb, REPO).errors, []);
  assert.equal(station(REPO, "new", "B", "--holder", "cook-b").code, 0);
});

test("STATION-7 detached at main lands, detached elsewhere is refused", () => {
  const subHead = moveSub("x.txt");
  const [parentBase, subBase] = [git(REPO, "rev-parse", "main"), git(SUB, "rev-parse", "main")];
  git(SUB, "checkout", "-q", "--detach", "main~1");
  const refused = station(REPO, "land", "A");
  assert.deepEqual([refused.code, refused.env.errors[0].code], [3, "not-on-main"]);
  assert.deepEqual([git(REPO, "rev-parse", "main"), git(SUB, "rev-parse", "main"), git(SUB, "rev-parse", "HEAD")], [parentBase, subBase, git(SUB, "rev-parse", "main~1")]);

  // Detached at main, as a recursing checkout leaves it: main and the detached HEAD move together, by ref.
  git(SUB, "checkout", "-q", "--detach", "main");
  const land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.deepEqual([git(SUB, "rev-parse", "main"), git(SUB, "rev-parse", "HEAD"), git(REPO, "rev-parse", "main:core/sub")], [subHead, subHead, subHead]);
  assert.equal(run(SUB, "symbolic-ref", "-q", "HEAD").status, 1);
  assert.equal(fs.readFileSync(path.join(SUB, "x.txt"), "utf8"), "x.txt\n");
  assert.deepEqual([git(SUB, "status", "--porcelain"), git(REPO, "status", "--porcelain")], ["", ""]);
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
