// Tests for jstack station: new, list, lease, reclaim, land and done, with and without a submodule, in a throwaway repo. Run: bun test jstack/cli/
// The repo lives in .scratch/test/station/ and is made fresh for each test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type IntegrateArgs, integrate, type Shell } from "../executive-chef/integrate.ts";
import { station as stationVerb } from "./jstack.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REPO = path.join(ROOT, ".scratch", "test", "station", "repo");
const A = path.join(REPO, ".stations", "A");

function station(cwd: string, ...args: string[]) {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, "station", ...args, "--json"], { cwd, encoding: "utf8", timeout: 30_000 });
  const env = JSON.parse(p.stdout);
  assert.equal(env.exit, p.status, JSON.stringify(env));
  return { code: p.status, env };
}
// No hooks from the machine's git config, and no detached auto-maintenance writing into .git as the folder goes.
function git(cwd: string, ...args: string[]) {
  const p = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  return p.stdout.trim();
}
const commit = (cwd: string, file: string, text: string) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", file);
};

beforeEach(() => {
  fs.rmSync(path.dirname(REPO), { recursive: true, force: true });
  fs.mkdirSync(path.join(REPO, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(REPO, "node_modules", "dep", "index.js"), "main's\n");
  git(REPO, "init", "-q", "-b", "main");
  for (const [k, v] of [["core.hooksPath", "no-hooks"], ["maintenance.auto", "false"], ["gc.auto", "0"]]) git(REPO, "config", k, v);
  fs.writeFileSync(path.join(REPO, ".gitignore"), "node_modules/\n.scratch/\n");
  fs.writeFileSync(path.join(REPO, "package.json"), "{}\n");
  git(REPO, "add", ".");
  git(REPO, "commit", "-qm", "base");
});

test("STATION-3 new makes a worktree on its own branch with its own dependencies and a lease", () => {
  const r = station(REPO, "new", "A", "--holder", "cook-a");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual([r.env.data.path, r.env.data.branch, r.env.data.holder, r.env.data.ahead], [".stations/A", "slice/A", "cook-a", 0]);
  assert.deepEqual(r.env.data.dependencies, { cloned: ["node_modules"], missing: [] });
  assert.equal(git(A, "branch", "--show-current"), "slice/A");
  // A copy, not a link: Turbopack refuses a link out of its root, and the station's changes stay in the station.
  assert.ok(!fs.lstatSync(path.join(A, "node_modules")).isSymbolicLink());
  fs.writeFileSync(path.join(A, "node_modules", "dep", "index.js"), "the station's\n");
  assert.equal(fs.readFileSync(path.join(REPO, "node_modules", "dep", "index.js"), "utf8"), "main's\n");
  // The station folder is ignored, so the main checkout stays clean.
  assert.equal(git(REPO, "status", "--porcelain"), "");
  const again = station(REPO, "new", "A", "--holder", "cook-b");
  assert.deepEqual([again.code, again.env.errors[0].code], [3, "station-held"]);
});

test("list shows each station's holder, heartbeat age and commits ahead of main, and a lease check beats the heartbeat", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  commit(A, "a.txt", "a\n");
  const lease = git(A, "rev-parse", "--path-format=absolute", "--git-path", "jstack-lease.json");
  const hourAgo = new Date(Date.now() - 3600_000);
  fs.utimesSync(lease, hourAgo, hourAgo);
  let [s] = station(REPO, "list").env.data.stations;
  assert.deepEqual([s.slice, s.holder, s.ahead], ["A", "cook-a", 1]);
  assert.ok(s.age >= 3600, `age ${s.age}`);
  assert.equal(station(A, "lease", "--holder", "cook-a").code, 0);
  [s] = station(REPO, "list").env.data.stations;
  assert.ok(s.age < 60, `age ${s.age}`);
});

test("STATION-1 a reclaimed cook's lease check fails and it never takes the station back", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  assert.equal(station(A, "lease", "--holder", "cook-a").code, 0);
  assert.equal(station(A, "lease", "--holder", "cook-b").env.errors[0].code, "lease-gone");
  const r = station(REPO, "reclaim", "A");
  assert.deepEqual([r.code, r.env.data.was, r.env.data.holder], [0, "cook-a", null]);
  // Cook A wakes: its check before the next edit fails.
  let gone = station(A, "lease", "--holder", "cook-a");
  assert.deepEqual([gone.code, gone.env.errors[0].code], [3, "lease-gone"]);
  gone = station(REPO, "new", "A", "--holder", "cook-a");
  assert.deepEqual([gone.code, gone.env.errors[0].code], [3, "reclaimed-holder"]);
  // A fresh cook takes the same station, and its work.
  commit(A, "a.txt", "a\n");
  const b = station(REPO, "new", "A", "--holder", "cook-b");
  assert.deepEqual([b.code, b.env.data.holder, b.env.data.history, b.env.data.ahead], [0, "cook-b", ["cook-a", "cook-b"], 1]);
  assert.equal(station(A, "lease", "--holder", "cook-b").code, 0);
  assert.equal(station(A, "lease", "--holder", "cook-a").code, 3);
});

test("STATION-2 done refuses unlanded or uncommitted work and removes a landed station", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  fs.writeFileSync(path.join(A, "a.txt"), "a\n");
  let r = station(REPO, "done", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "station-dirty"]);
  git(A, "add", "a.txt");
  git(A, "commit", "-qm", "a");
  r = station(REPO, "done", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "unlanded"]);
  assert.ok(fs.existsSync(path.join(A, "a.txt")));
  // The executive chef lands it on main (integrate.md), then the cook's own done cleans up.
  assert.equal(station(REPO, "land", "A").code, 0);
  r = station(A, "done");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.ok(!fs.existsSync(A));
  assert.equal(git(REPO, "branch", "--list", "slice/*"), "");
  assert.deepEqual(station(REPO, "list").env.data.stations, []);
  assert.equal(station(REPO, "lease", "A", "--holder", "cook-a").env.errors[0].code, "lease-gone");
});

test("STATION-12 done refuses a station with commits main lacks, names them and leaves main where it was", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  commit(A, "a.txt", "a\n");
  commit(A, "b.txt", "b\n");
  const main = git(REPO, "rev-parse", "main");
  const r = station(REPO, "done", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "unlanded"]);
  const { message, fix } = r.env.errors[0];
  for (const c of ["slice/A~1", "slice/A"]) assert.ok(message.includes(git(REPO, "log", "-1", "--format=%h %s", c)), message);
  assert.match(message, /integrate lands work on main; done only removes a station/);
  assert.equal(fix, `bun --no-install --no-env-file ${JSTACK} integrate A`);
  assert.equal(git(REPO, "rev-parse", "main"), main);
});

test("STATION-13 done removes a station whose patches main has under rewritten shas", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  commit(A, "a.txt", "a\n");
  // main is rewritten: a new root with the same tree, then the station's patch, so no sha of the station is on it.
  git(REPO, "checkout", "-q", "--orphan", "rewritten");
  git(REPO, "commit", "-qm", "base, rewritten");
  git(REPO, "cherry-pick", "slice/A");
  git(REPO, "branch", "-M", "rewritten", "main");
  assert.equal(spawnSync("git", ["-C", REPO, "merge-base", "main", "slice/A"]).status, 1, "main shares no commit with the station");
  const r = station(REPO, "done", "A");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.ok(!fs.existsSync(A));
  assert.equal(git(REPO, "branch", "--list", "slice/*"), "");
});

test("STATION-4 land fast-forwards main to the slice's head and never overwrites uncommitted work", () => {
  station(REPO, "new", "A", "--holder", "cook-a");
  commit(A, "package.json", '{"name":"a"}\n');
  commit(REPO, "main.txt", "main\n");
  const base = git(REPO, "rev-parse", "main");
  // main moved on, so the slice is not current: the lanes never saw main's commit.
  let r = station(REPO, "land", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "not-current"]);
  git(A, "merge", "-q", "main");
  commit(A, "a.txt", "a\n");
  const head = git(A, "rev-parse", "HEAD");
  // The chef's uncommitted work: one change in a path the slice changes, one elsewhere, one untracked in its way.
  fs.writeFileSync(path.join(REPO, "package.json"), '{"name":"chef"}\n');
  fs.writeFileSync(path.join(REPO, ".gitignore"), "node_modules/\nchef/\n");
  r = station(REPO, "land", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "would-overwrite"]);
  assert.match(r.env.errors[0].message, /package\.json/);
  git(REPO, "checkout", "--", "package.json");
  fs.writeFileSync(path.join(REPO, "a.txt"), "the chef's\n");
  r = station(REPO, "land", "A");
  assert.deepEqual([r.code, r.env.errors[0].code], [3, "would-overwrite"]);
  assert.equal(git(REPO, "rev-parse", "main"), base);
  assert.equal(fs.readFileSync(path.join(REPO, "a.txt"), "utf8"), "the chef's\n");
  fs.rmSync(path.join(REPO, "a.txt"));

  r = station(REPO, "land", "A");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual([r.env.data.from, r.env.data.to, r.env.data.commits], [base, head, 3]);
  // main's head is the slice's own commit, with no merge commit, and the files followed it.
  assert.equal(git(REPO, "rev-parse", "main"), head);
  assert.equal(fs.readFileSync(path.join(REPO, "package.json"), "utf8"), '{"name":"a"}\n');
  assert.equal(git(REPO, "status", "--porcelain"), "M .gitignore");
  assert.equal(station(REPO, "land", "A").env.data.commits, 0);
});

test("STATION-5 a station's submodules are worktrees of the main checkout's, and land moves them before main", () => {
  const src = path.join(path.dirname(REPO), "sub");
  fs.mkdirSync(src);
  git(src, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(src, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(src, "package.json"), "{}\n");
  git(src, "add", ".");
  git(src, "commit", "-qm", "sub base");
  git(REPO, "-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "core/sub");
  git(REPO, "commit", "-qm", "sub");
  const SUB = path.join(REPO, "core", "sub");
  const ASUB = path.join(A, "core", "sub");
  git(SUB, "config", "core.hooksPath", "no-hooks");
  git(SUB, "checkout", "-q", "main");
  fs.mkdirSync(path.join(SUB, "node_modules"));
  const main = (repo: string) => git(repo, "rev-parse", "main");

  const r = station(REPO, "new", "A", "--holder", "cook-a");
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.env.data.dependencies.cloned, ["node_modules", "core/sub/node_modules"]);
  // One object store: the station's submodule commits are the main checkout's submodule's.
  assert.equal(git(ASUB, "branch", "--show-current"), "slice/A");
  assert.equal(git(ASUB, "rev-parse", "--path-format=absolute", "--git-common-dir"), git(SUB, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  assert.equal(git(A, "status", "--porcelain"), "");

  // Behind: the slice's gitlink is a commit the submodule's main has moved past.
  commit(ASUB, "x.txt", "x\n");
  git(A, "add", "core/sub");
  git(A, "commit", "-qm", "sub x");
  git(SUB, "merge", "-q", "--ff-only", "slice/A");
  commit(SUB, "y.txt", "y\n");
  const parentBase = main(REPO);
  let land = station(REPO, "land", "A");
  assert.deepEqual([land.code, land.env.errors[0].code], [3, "not-current"]);
  assert.match(land.env.errors[0].message, /^core\/sub: /);
  git(ASUB, "merge", "-q", "--ff-only", "main");
  // Diverged: each side has a commit the other lacks.
  commit(ASUB, "z.txt", "z\n");
  commit(SUB, "w.txt", "w\n");
  git(A, "add", "core/sub");
  git(A, "commit", "-qm", "sub z");
  land = station(REPO, "land", "A");
  assert.deepEqual([land.code, land.env.errors[0].code], [3, "not-current"]);
  git(ASUB, "merge", "-q", "--no-edit", "main");
  git(A, "add", "core/sub");
  commit(A, "a.txt", "a\n");
  const subBase = main(SUB);
  const subHead = git(ASUB, "rev-parse", "HEAD");

  // Dirty: the chef's uncommitted change in the submodule's way.
  fs.writeFileSync(path.join(SUB, "z.txt"), "the chef's\n");
  land = station(REPO, "land", "A");
  assert.deepEqual([land.code, land.env.errors[0].code], [3, "would-overwrite"]);
  assert.match(land.env.errors[0].message, /^core\/sub: .*z\.txt/s);
  fs.rmSync(path.join(SUB, "z.txt"));
  // In main's way, after the submodule moved: the submodule is put back too.
  fs.writeFileSync(path.join(REPO, "a.txt"), "the chef's\n");
  land = station(REPO, "land", "A");
  assert.deepEqual([land.code, land.env.errors[0].code], [3, "would-overwrite"]);
  assert.deepEqual([main(REPO), main(SUB), fs.existsSync(path.join(SUB, "z.txt"))], [parentBase, subBase, false]);
  fs.rmSync(path.join(REPO, "a.txt"));

  land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.deepEqual(land.env.data.submodules, [{ path: "core/sub", from: subBase, to: subHead, commits: 2 }]);
  assert.deepEqual([main(REPO), main(SUB), git(REPO, "rev-parse", "main:core/sub")], [git(A, "rev-parse", "HEAD"), subHead, subHead]);
  assert.equal(fs.readFileSync(path.join(SUB, "z.txt"), "utf8"), "z\n");
  assert.equal(git(REPO, "status", "--porcelain"), "");

  // done refuses uncommitted work in the station's submodule, then removes both worktrees and both branches.
  fs.writeFileSync(path.join(ASUB, "loose.txt"), "loose\n");
  assert.equal(station(REPO, "done", "A").env.errors[0].code, "station-dirty");
  fs.rmSync(path.join(ASUB, "loose.txt"));
  const done = station(REPO, "done", "A");
  assert.equal(done.code, 0, JSON.stringify(done.env));
  assert.ok(!fs.existsSync(A));
  assert.deepEqual([git(REPO, "branch", "--list", "slice/*"), git(SUB, "branch", "--list", "slice/*")], ["", ""]);
  assert.equal(git(SUB, "worktree", "list").split("\n").length, 1);
});

// --- integrate, end to end in the throwaway repo: stand-ins run the suite, rebuild the display and tidy the canvas,
// and the suite's stand-in commits on main as the executive chef does while a real suite runs. ---

const ORIGIN = path.join(path.dirname(REPO), "origin.git");
const TRAIL = "work/trail/o.tsv";
function shell(during: (call: number) => void = () => {}, rebuild = { status: 0, output: "" }) {
  const ran = { tests: 0, rebuilds: [] as string[] };
  const sh: Shell = {
    test: () => {
      during(++ran.tests);
      return { status: 0, output: "PASS stand-in suite\n" };
    },
    rebuild: (_root, command) => {
      ran.rebuilds.push(command);
      return rebuild;
    },
    tidy: () => {},
  };
  return { ran, sh };
}
const integrateA = (sh: Shell, more: Partial<IntegrateArgs> = {}) =>
  integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: TRAIL, cwd: REPO, ...more }, stationVerb, () => {}, sh);
// The main checkout as integrate sees it: a pushable remote, a [tests] command, a [display] rebuild, and a slice with one commit.
function kitchen(sliceFile = "a.txt") {
  git(path.dirname(REPO), "init", "-q", "--bare", ORIGIN);
  git(REPO, "remote", "add", "origin", ORIGIN);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"]]) git(REPO, "config", k, v);
  commit(REPO, "kitchen.config", '[tests]\ncommand = "the suite"\n\n[display]\nrebuild = "the display rebuild"\n');
  station(REPO, "new", "A", "--holder", "cook-a");
  fs.mkdirSync(path.dirname(path.join(A, sliceFile)), { recursive: true });
  commit(A, sliceFile, "a\n");
}
const onMain = (file: string) => {
  fs.mkdirSync(path.dirname(path.join(REPO, file)), { recursive: true });
  commit(REPO, file, `${file}\n`);
};
// Landed and pushed: main holds the slice's head, and the remote has main.
function landed(r: { data: Record<string, any> | null }) {
  assert.equal(r.data!.land.to, git(A, "rev-parse", "HEAD"));
  git(REPO, "merge-base", "--is-ancestor", r.data!.land.to, "main");
  assert.equal(git(REPO, "rev-parse", "main"), git(ORIGIN, "rev-parse", "main"));
}

test("INTEGRATE-1 main moving during the suite is merged in and landed, re-tested only for code", () => {
  kitchen();
  // A record lands on main during the suite: merged in and landed, with no second suite.
  let { ran, sh } = shell((n) => n === 1 && onMain("work/note.md"));
  let r = integrateA(sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.deepEqual([ran.tests, r.data!.tries, r.data!.tests.runs], [1, 2, 1]);
  assert.notEqual(r.data!.tests.at, r.data!.land.to);
  landed(r);
  assert.ok(fs.existsSync(path.join(REPO, "work", "note.md")));

  // Code lands on main during the suite: merged in, and the suite runs again before main moves.
  commit(A, "b.txt", "b\n");
  ({ ran, sh } = shell((n) => n === 1 && onMain("src/code.ts")));
  r = integrateA(sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.deepEqual([ran.tests, r.data!.tries], [2, 2]);
  assert.equal(r.data!.tests.at, r.data!.land.to);
  landed(r);

  // Main moves during every suite: three tries, then a refusal that says why, and main never takes the slice.
  commit(A, "c.txt", "c\n");
  ({ ran, sh } = shell((n) => onMain(`src/code${n}.ts`)));
  r = integrateA(sh);
  assert.deepEqual([r.exit, r.errors[0].code, ran.tests], [3, "main-kept-moving", 3]);
  assert.ok(!fs.existsSync(path.join(REPO, "c.txt")));
});

test("INTEGRATE-2 a display landing rebuilds the display, and a failed rebuild is an issue", () => {
  kitchen("jstack/dashboard/page.tsx");
  // A failed rebuild: the landing stands, and the failure is reported with what the rebuild said.
  let { ran, sh } = shell(undefined, { status: 1, output: "build: boom" });
  let r = integrateA(sh);
  assert.deepEqual([r.exit, r.errors.map((e) => e.code), ran.rebuilds], [1, ["rebuild-failed"], ["the display rebuild"]]);
  assert.match(r.errors[0].message, /build: boom/);
  landed(r);

  // --no-rebuild skips it; a landing that leaves the display alone runs none.
  commit(A, "jstack/dashboard/page.tsx", "b\n");
  ({ ran, sh } = shell());
  r = integrateA(sh, { noRebuild: true });
  assert.deepEqual([r.exit, r.data!.rebuilt.result, ran.rebuilds], [0, "skipped", []]);
  commit(A, "a.txt", "a\n");
  ({ ran, sh } = shell());
  r = integrateA(sh);
  assert.deepEqual([r.exit, r.data!.rebuilt, ran.rebuilds], [0, null, []]);
  commit(A, "jstack/dashboard/page.tsx", "c\n");
  ({ ran, sh } = shell());
  r = integrateA(sh);
  assert.deepEqual([r.exit, r.data!.rebuilt.result, ran.rebuilds], [0, "done", ["the display rebuild"]]);
  landed(r);
});

test("INTEGRATE-3 the order's records are committed and nothing else", () => {
  kitchen();
  fs.mkdirSync(path.join(REPO, "work", "orders", "o", "briefs"), { recursive: true });
  fs.writeFileSync(path.join(REPO, "work", "orders", "o", "briefs", "A.md"), "the brief\n");
  fs.writeFileSync(path.join(REPO, "chef.md"), "the chef's own\n");
  const r = integrateA(shell().sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  const records = ["work/orders/o/briefs/A.md", TRAIL];
  assert.deepEqual(r.data!.records, records);
  assert.match(git(REPO, "log", "-1", "--format=%s"), /^orders: A landed/);
  assert.deepEqual(git(REPO, "show", "--name-only", "--format=", "HEAD").split("\n"), records);
  assert.equal(git(REPO, "status", "--porcelain"), "?? chef.md");
  landed(r);
});

test("INTEGRATE-3 git-ignored records are kept local, never forced into a commit", () => {
  // A public repo's kitchen: its records are git-ignored, so they stay on this machine.
  kitchen();
  fs.appendFileSync(path.join(REPO, ".git", "info", "exclude"), "work/\n");
  fs.mkdirSync(path.join(REPO, "work", "orders", "o", "briefs"), { recursive: true });
  fs.writeFileSync(path.join(REPO, "work", "orders", "o", "briefs", "A.md"), "the brief\n");
  const said: string[] = [];
  const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: TRAIL, cwd: REPO }, stationVerb, (l) => said.push(l), shell().sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.deepEqual([r.data!.records, r.data!.local], [[], ["work/orders", TRAIL]]);
  assert.ok(said.includes(`records kept local: work/orders, ${TRAIL} git-ignored`), said.join("\n"));
  assert.doesNotMatch(git(REPO, "log", "-1", "--format=%s"), /^orders:/);
  assert.equal(git(REPO, "status", "--porcelain"), "");
  assert.ok(fs.existsSync(path.join(REPO, TRAIL)));
  landed(r);
});

const trailRows = () => fs.readFileSync(path.join(REPO, TRAIL), "utf8").trim().split("\n").slice(1).map((l) => l.split("\t"));

test("TASTE-1 integrate records a landing untasted, and tasted when a PASS names it", () => {
  kitchen();
  let r = integrateA(shell().sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(r.data!.tasted, false);
  assert.equal(trailRows().at(-1)![5], "untasted");
  const recorded = fs.readFileSync(path.join(REPO, ".scratch/orchestration/landings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(recorded.map((l) => [l.slice, l.from, l.to, l.head]), [["A", r.data!.land.from, r.data!.land.to, r.data!.land.to]]);

  // A taster passed the cook's next head before it landed: that landing is done.
  commit(A, "b.txt", "b\n");
  const lane = path.join(REPO, ".scratch/orchestration/lanes/L-A");
  fs.mkdirSync(lane, { recursive: true });
  fs.writeFileSync(path.join(lane, "verdict.md"), `PASS ${git(A, "rev-parse", "--short", "HEAD")}\n\nChecked by L-A, who did not cook it.\n`);
  r = integrateA(shell().sh);
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(r.data!.tasted, true);
  assert.equal(trailRows().at(-1)![5], "done");
});

test("INTEGRATE-5 the landing note comes from a pushed landing's commits, and never from a failed one", () => {
  kitchen("jstack/skill.md");
  commit(A, "a.txt", "a\n");
  let r = integrateA(shell().sh, { tell: "41700" });
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  // Only the commits that change jstack, by their subjects.
  assert.equal(r.data!.note, `From repo's executive chef: landed in jstack, A, main ${r.data!.land.to.slice(0, 12)}, pushed to origin:\n- jstack/skill.md`);

  // The push fails: main moved, but there is no note to claim it landed.
  commit(A, "jstack/two.md", "2\n");
  git(REPO, "remote", "set-url", "origin", path.join(path.dirname(REPO), "gone.git"));
  r = integrateA(shell().sh, { tell: "41700" });
  assert.deepEqual([r.data!.pushed, r.data!.note, r.errors[0].code], [false, null, "push-failed"]);
});

// --- a parent with a submodule, each with a bare remote, as a kitchen with submodules has. ---

const SUBGIT = path.join(path.dirname(REPO), "sub.git");
const SUB = path.join(REPO, "core", "sub");
/** The submodule at core/sub, cloned from its bare remote, and the parent's main pushed to its own. */
function withSub() {
  const seed = path.join(path.dirname(REPO), "seed");
  git(path.dirname(REPO), "init", "-q", "--bare", "-b", "main", SUBGIT);
  git(path.dirname(REPO), "init", "-q", "-b", "main", seed);
  commit(seed, "s.txt", "s\n");
  git(seed, "push", "-q", SUBGIT, "main");
  git(path.dirname(REPO), "init", "-q", "--bare", "-b", "main", ORIGIN);
  git(REPO, "remote", "add", "origin", ORIGIN);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"]]) git(REPO, "config", k, v);
  commit(REPO, "kitchen.config", '[tests]\ncommand = "the suite"\n');
  git(REPO, "-c", "protocol.file.allow=always", "submodule", "add", "-q", SUBGIT, "core/sub");
  git(REPO, "commit", "-qm", "sub");
  git(SUB, "config", "core.hooksPath", "no-hooks");
  git(REPO, "push", "-q", "-u", "origin", "main");
}
/** A commit on the submodule's remote that the kitchen does not have: someone else's push. */
function pushedElsewhere(file: string) {
  const other = path.join(path.dirname(REPO), `other-${file}`);
  git(path.dirname(REPO), "clone", "-q", SUBGIT, other);
  commit(other, file, `${file}\n`);
  git(other, "push", "-q", "origin", "main");
  return git(other, "rev-parse", "HEAD");
}
/** Station `slice` moves the submodule by one commit. */
function moveSub(slice: string, file: string) {
  const dir = path.join(REPO, ".stations", slice);
  station(REPO, "new", slice, "--holder", `cook-${slice}`);
  commit(path.join(dir, "core", "sub"), file, `${file}\n`);
  git(dir, "add", "core/sub");
  git(dir, "commit", "-qm", `sub ${file}`);
}
const integrateSlice = (slice: string) => integrate({ slice, keepOpen: true, dryRun: false, noRebuild: false, trail: TRAIL, cwd: REPO }, stationVerb, () => {}, shell().sh);

test("INTEGRATE-4 every submodule ahead of its remote is pushed before main, and a refused one holds main back", () => {
  withSub();
  // A plain station land moves the submodule and pushes nothing.
  moveSub("A", "x.txt");
  assert.equal(station(REPO, "land", "A").code, 0);
  // B leaves the submodule alone, and its landing still pushes the submodule commit main names.
  const B = path.join(REPO, ".stations", "B");
  station(REPO, "new", "B", "--holder", "cook-b");
  commit(B, "b.txt", "b\n");
  let r = integrateSlice("B");
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.deepEqual([git(SUBGIT, "rev-parse", "main"), git(ORIGIN, "rev-parse", "main")], [git(SUB, "rev-parse", "main"), git(REPO, "rev-parse", "main")]);
  const clone = path.join(path.dirname(REPO), "clone");
  git(path.dirname(REPO), "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", ORIGIN, clone);
  assert.equal(fs.readFileSync(path.join(clone, "core", "sub", "x.txt"), "utf8"), "x.txt\n");

  // The submodule's remote has moved on, so its push is refused: main stays unpushed.
  pushedElsewhere("o.txt");
  moveSub("C", "y.txt");
  const pushed = git(ORIGIN, "rev-parse", "main");
  r = integrateSlice("C");
  assert.deepEqual([r.exit, r.errors.map((e) => e.code)], [1, ["push-failed", "push-skipped"]]);
  assert.match(r.errors[0].message, /^core\/sub: /);
  assert.equal(git(ORIGIN, "rev-parse", "main"), pushed);
});

test("STATION-5 a gitlink only the submodule's remote has is refused with a fix line that works", () => {
  withSub();
  const theirs = pushedElsewhere("r.txt");
  station(REPO, "new", "A", "--holder", "cook-a");
  git(A, "update-index", "--cacheinfo", `160000,${theirs},core/sub`);
  git(A, "commit", "-qm", "sub r");
  let land = station(REPO, "land", "A");
  assert.deepEqual([land.code, land.env.errors[0].code], [3, "submodule-missing"]);
  const fix = spawnSync("bash", ["-c", land.env.errors[0].fix], { cwd: REPO, encoding: "utf8" });
  assert.equal(fix.status, 0, `${land.env.errors[0].fix}: ${fix.stderr}`);
  land = station(REPO, "land", "A");
  assert.equal(land.code, 0, JSON.stringify(land.env));
  assert.equal(git(SUB, "rev-parse", "main"), theirs);
});
