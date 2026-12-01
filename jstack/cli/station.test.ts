// Tests for jstack station: new, list, lease, reclaim, land and done, in a throwaway repo. Run: node --test jstack/cli/
// The repo lives in .scratch/test/station/ and is made fresh for each test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REPO = path.join(ROOT, ".scratch", "test", "station", "repo");
const A = path.join(REPO, ".stations", "A");

function station(cwd: string, ...args: string[]) {
  const p = spawnSync(process.execPath, [JSTACK, "station", ...args, "--json"], { cwd, encoding: "utf8", timeout: 30_000 });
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
  fs.writeFileSync(path.join(REPO, ".gitignore"), "node_modules/\n");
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
