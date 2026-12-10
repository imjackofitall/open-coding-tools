// The team (step 5) and the board (step 6): a run writes kitchen.config's [paths.shared] and [team] from prep's own
// sample, never the checkout's, and seeds the board with one idea card through the card library; a re-run skips both
// and leaves the chef's files alone; undo takes both back out, the board's commits included, unless someone built on them.
// The display steps are off (mac false), and security, owner-key and launchctl are stubs on the PATH, so the chef's
// key and launchd are never touched.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, commit, git, gitState, kitchen, scripted, tree } from "./helpers.js";

const { parent, oct } = checkout(undefined, { approved: true });
const { Run } = await import(path.join(oct, "jstack/prep/src/flow.js"));
const { undo } = await import(path.join(oct, "jstack/prep/src/manifest.js"));
const SKIP = [".git", ".scratch/prep"];

const bin = path.join(parent, "stub-bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "owner-key"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "launchctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const PATH = process.env.PATH;
process.env.PATH = `${bin}:${PATH}`;

async function run(dir, answers) {
  const { events, seen } = scripted(answers);
  const r = new Run({}, events, { oct, cwd: dir });
  r.mac = false;
  const exit = await r.go();
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
  return seen;
}

/** The board as the card library reads it. */
const cards = (dir) =>
  JSON.parse(execFileSync(process.execPath, [path.join(oct, "jstack/cli/jstack.ts"), "card", "list", "--kitchen", dir, "--json"], { encoding: "utf8" })).data.cards;

/** kitchen.config's sections, each as its non-blank lines. */
function sections(text) {
  const out = {};
  let cur = null;
  for (const line of text.split("\n")) {
    const head = /^\[([^\]]+)\]/.exec(line);
    if (head) out[(cur = head[1])] = [];
    else if (cur && line.trim()) out[cur].push(line);
  }
  return out;
}

const cardKey = (dir) => path.join(dir, ".git", "jstack", "card.key");

test("a run with every default, as --yes takes them, writes the team, seeds the board and commits", async () => {
  // The fixture checkout has no kitchen.config, as a fresh clone has none: prep must not need one.
  assert.equal(fs.existsSync(path.join(oct, "kitchen.config")), false);
  const dir = kitchen(parent, "team-run");
  const head = git(dir, "rev-parse", "HEAD");
  const seen = await run(dir, { chef: "Ben O'Hara" });
  for (const n of [5, 6, 12]) assert.ok(seen.some((e) => e.type === "done" && e.n === n), `step ${n} ran`);

  const mine = sections(fs.readFileSync(path.join(dir, "kitchen.config"), "utf8"));
  assert.deepEqual(Object.keys(mine), ["paths.shared", "team"]);
  assert.deepEqual(mine["paths.shared"], ['trail = "work/trail"', 'faults = "work/faults.tsv"', 'todos = "work/todos"']);
  assert.ok(mine.team.some((l) => /^cook = "[^"]+"$/.test(l)), "open-cook needs [team] cook");
  // The display opens on its first module: the board.
  assert.match(fs.readFileSync(path.join(dir, "dashboard/dash.config.ts"), "utf8"), /^\s*modules: \["board",/m);

  const board = cards(dir);
  assert.equal(board.length, 1);
  assert.deepEqual(
    { id: board[0].id, title: board[0].title, status: board[0].status, owner: board[0].owner, agent: board[0].agent },
    { id: "KIT-1", title: "Write the first order", status: "idea", owner: "Ben O'Hara", agent: null },
  );
  // Through the library: its own commit, with the proof git's card gate checks, on the area's own commit. Then
  // step 12 commits the rest, so nothing prep wrote is left uncommitted.
  const subjects = git(dir, "log", "--format=%s", `${head}..HEAD`).split("\n");
  assert.deepEqual(subjects.slice(1), ["card: KIT-1 created", "Open the kitchen's board"]);
  assert.match(subjects[0], /^Build the kitchen from jstack /);
  assert.match(git(dir, "log", "-1", "--format=%B", "HEAD~1"), /^Card-Write: 0+ [0-9a-f]+ [0-9a-f]{64} \.plans\/kitchen\/cards\/KIT-1\.md$/m);
  assert.match(git(dir, "ls-tree", "HEAD", "--", ".omp/skills/fast-checks"), /^120000 blob \w+\t/);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("the team step proposes how the repo commits, and adds it to kitchen.config only on a yes", async () => {
  const dir = kitchen(parent, "team-commit");
  const seen = await run(dir, { convention: true });
  const ask = seen.find((e) => e.type === "ask" && e.id === "convention");
  assert.match(ask.text, /^Add the \[commit\] in \.scratch\/prep\/commit\.toml to kitchen\.config\? Read from your last commit, /);
  assert.equal(ask.default, false, "no means nothing is written, so --yes never adds it");
  const proposal = fs.readFileSync(path.join(dir, ".scratch/prep/commit.toml"), "utf8");
  const text = fs.readFileSync(path.join(dir, "kitchen.config"), "utf8");
  assert.ok(text.endsWith(`\n\n${proposal}`));
  assert.deepEqual(Object.keys(sections(text)), ["paths.shared", "team", "commit"]);
  // One commit, "fixture", in no form: the proposal takes the subject as it is.
  assert.match(proposal, /^form = "\{subject\}"$/m);
});

test("a re-run skips the team and the board, and leaves the chef's own kitchen.config alone", async () => {
  const dir = kitchen(parent, "team-rerun");
  const own = "# mine\n\n[team]\ncoordinator = \"claude\"\n";
  fs.writeFileSync(path.join(dir, "kitchen.config"), own);
  commit(dir, "the chef's own kitchen.config");
  const first = await run(dir, { commit: true });
  assert.ok(first.some((e) => e.type === "skipped" && e.n === 5));
  assert.ok(first.some((e) => e.type === "done" && e.n === 6));
  const board = tree(path.join(dir, ".plans"));

  // Give the gates work again, so the run goes past the sheet.
  git(dir, "config", "--unset", "core.hooksPath");
  const again = await run(dir, { commit: true });
  const sheet = again.find((e) => e.type === "sheet").steps;
  assert.deepEqual(sheet.filter((s) => s.n === 5 || s.n === 6).map((s) => s.state), ["done", "done"]);
  assert.ok(again.some((e) => e.type === "skipped" && e.n === 5 && e.why === "kitchen.config is there, and it's yours"));
  assert.ok(again.some((e) => e.type === "skipped" && e.n === 6 && e.why === "the board has cards"));
  assert.ok(again.some((e) => e.type === "done" && e.n === 7), "the gates ran");
  assert.equal(fs.readFileSync(path.join(dir, "kitchen.config"), "utf8"), own);
  assert.deepEqual(tree(path.join(dir, ".plans")), board);
  assert.equal(cards(dir).length, 1);
});

test("undo takes out kitchen.config, the board, its commits and the card key", async () => {
  const dir = kitchen(parent, "team-undo");
  const before = { tree: tree(dir, SKIP), git: gitState(dir) };
  await run(dir, { commit: false });
  assert.ok(fs.existsSync(path.join(dir, "kitchen.config")));
  assert.ok(fs.existsSync(cardKey(dir)));
  assert.notEqual(git(dir, "rev-parse", "HEAD"), before.git.split("\n")[0]);

  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 0, JSON.stringify(u.seen.filter((e) => e.type === "failed")));
  assert.ok(u.seen.some((e) => e.type === "note" && /^run git update-ref .*: the run committed the board$/.test(e.text)));
  assert.deepEqual(tree(dir, SKIP), before.tree);
  const after = gitState(dir).split("\n").filter((l) => !l.startsWith("!! .scratch/")).join("\n");
  assert.equal(after.trimEnd(), before.git.trimEnd());
  assert.equal(fs.existsSync(cardKey(dir)), false);
});

test("undo keeps the board once someone has committed on top of it", async () => {
  const dir = kitchen(parent, "team-built-on");
  await run(dir, { commit: false });
  git(dir, "commit", "-q", "--allow-empty", "--no-verify", "-m", "the chef's next commit");
  const head = git(dir, "rev-parse", "HEAD");
  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 0);
  assert.ok(u.seen.some((e) => e.type === "note" && e.level === "warn" && e.text === "keep .plans/kitchen: edited since the run"));
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(cards(dir).length, 1);
  assert.ok(fs.existsSync(cardKey(dir)));
  assert.equal(fs.existsSync(path.join(dir, "kitchen.config")), false, "the team step's file still goes");
});

test("a run that failed part way carries on where it stopped, and undo takes both runs back", async () => {
  const dir = kitchen(parent, "team-resume");
  const before = { tree: tree(dir, SKIP), git: gitState(dir) };
  const go = async (answers) => {
    const { events, seen } = scripted(answers);
    const r = new Run({}, events, { oct, cwd: dir });
    r.mac = false;
    return { exit: await r.go(), seen };
  };
  const first = await go({ modules: "nope" });
  assert.equal(first.exit, 1);
  assert.ok(first.seen.some((e) => e.type === "failed" && e.n === 8), "dash init refused the module");

  // The chef's own edit where prep writes still refuses the run, naming only that file.
  const config = path.join(dir, "kitchen.config");
  const text = fs.readFileSync(config, "utf8");
  fs.appendFileSync(config, "# mine\n");
  const refused = await go();
  assert.equal(refused.exit, 3);
  assert.equal(refused.seen.find((e) => e.type === "failed").message.split(". ")[0], "uncommitted changes where prep writes: kitchen.config");
  fs.writeFileSync(config, text);

  const again = await run(dir, { commit: false });
  for (const n of [4, 5, 6, 7]) assert.ok(again.some((e) => e.type === "skipped" && e.n === n), `step ${n} skipped`);
  assert.ok(again.some((e) => e.type === "done" && e.n === 8));
  assert.equal(fs.readdirSync(path.join(dir, ".scratch/prep/runs")).length, 1, "one run, carried on");

  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 0, JSON.stringify(u.seen.filter((e) => e.type === "failed")));
  assert.deepEqual(tree(dir, SKIP), before.tree);
  const after = gitState(dir).split("\n").filter((l) => !l.startsWith("!! .scratch/")).join("\n");
  assert.equal(after.trimEnd(), before.git.trimEnd());
});

test.after(() => {
  process.env.PATH = PATH;
  fs.rmSync(parent, { recursive: true, force: true });
});
