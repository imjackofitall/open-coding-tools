// Tests for jstack commit: the pure parts (patterns, [commit], the message check, plan, learn) on data, and plan
// and apply on a throwaway repo in its own .scratch/test/commit-*/, removed after. Run: bun test jstack/cli/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bind } from "../dashboard/core/cards/binding.testkit.ts";
import { commit, type CommitConfig, type Entry, fits, fromText, learn, matches, plan, toToml } from "./commit.ts";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
fs.mkdirSync(path.join(ROOT, ".scratch", "test"), { recursive: true });
const REPO = path.join(fs.mkdtempSync(path.join(ROOT, ".scratch", "test", "commit-")), "repo");

const CONFIG = `[commit]
form = "{type}({scope}): {subject}"
types = ["feat", "fix", "docs", "test"]
never = [".env*"]

[[commit.record]]
scope = "trail"
paths = ["work/trail"]
form = "{scope}: {subject}"

[[commit.scope]]
scope = "board"
paths = ["app/board"]

[[commit.scope]]
scope = "app"
paths = ["app"]
`;
const config = (await fromText(CONFIG))!;

function git(...args: string[]) {
  const p = spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  return p.stdout.trim();
}
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(REPO, file)), { recursive: true });
  fs.writeFileSync(path.join(REPO, file), text);
};

beforeEach(() => {
  fs.rmSync(path.dirname(REPO), { recursive: true, force: true });
  fs.mkdirSync(REPO, { recursive: true });
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"], ["core.hooksPath", "hooks"], ["maintenance.auto", "false"], ["gc.auto", "0"]]) git("config", k, v);
  // The repo's own commit-msg hook: it refuses any commit to the board.
  write("hooks/commit-msg", '#!/bin/sh\nif grep -q "^feat(board)" "$1"; then echo "the board is frozen" >&2; exit 1; fi\n');
  fs.chmodSync(path.join(REPO, "hooks/commit-msg"), 0o755);
  write("kitchen.config", CONFIG);
  write("app/main.ts", "one\n");
  write("app/board/card.ts", "card\n");
  write("work/trail/t.tsv", "row\n");
  git("add", ".");
  git("commit", "-qm", "start");
});
after(() => fs.rmSync(path.dirname(REPO), { recursive: true, force: true }));

test("a pattern reads as .gitignore reads it", () => {
  const cases: [string, string, boolean][] = [
    [".env*", ".env", true],
    [".env*", "app/.env.local", true],
    [".env*", "app/env.ts", false],
    ["work/trail", "work/trail/t.tsv", true],
    ["work/trail", "old/work/trail/t.tsv", false],
    ["trail", "old/work/trail/t.tsv", true],
    ["/kitchen.config", "kitchen.config", true],
    ["/kitchen.config", "app/kitchen.config", false],
    ["app/**/*.test.ts", "app/board/card.test.ts", true],
    ["app/*", "app/board/card.ts", true],
    ["*.pem", "keys/a.pem", true],
  ];
  for (const [pattern, p, want] of cases) assert.equal(matches(pattern, p), want, `${pattern} on ${p}`);
});

test("[commit] reads whole, and a wrong one is refused naming what is wrong", async () => {
  assert.deepEqual(config, {
    form: "{type}({scope}): {subject}",
    types: ["feat", "fix", "docs", "test"],
    never: [".env*"],
    record: [{ scope: "trail", paths: ["work/trail"], form: "{scope}: {subject}" }],
    scope: [
      { scope: "board", paths: ["app/board"] },
      { scope: "app", paths: ["app"] },
    ],
  });
  assert.equal(await fromText("[team]\ncook = \"omp\"\n"), null);
  const bad: [string, RegExp][] = [
    ['[commit]\nform = "{scope}: {subject}"\nscopes = []\n', /has scopes/],
    ['[commit]\nform = "{scope}: {what}"\n', /\{what\}/],
    ['[commit]\nform = "{type}: {subject}"\n', /types must list/],
    ['[commit]\nform = "{type}({scope}): {subject}"\ntypes = ["feat"]\n[[commit.scope]]\nscope = "a"\npaths = ["a"]\ntype = "fix"\n', /type must be one of types/],
    ['[commit]\nform = "{scope}: {subject}"\n[[commit.scope]]\nscope = "a b"\npaths = ["a"]\n', /one word/],
    ['[commit]\nform = "{scope}: {subject}"\n[[commit.record]]\nscope = "a"\npaths = []\n', /names no paths/],
  ];
  for (const [text, why] of bad) await assert.rejects(fromText(text), why, text);
});

test("a message fits the form with one of its types, its scope optional in brackets", () => {
  assert.ok(fits("feat(board): cards move", config.form, config.types));
  assert.ok(fits("fix: a plain fix\n\nwith a body", config.form, config.types));
  assert.ok(!fits("chore(board): tidy", config.form, config.types));
  assert.ok(!fits("feat(board):no space", config.form, config.types));
  assert.ok(!fits("board cards move", config.form, config.types));
  assert.ok(fits("trail: three plates", "{scope}: {subject}", []));
  assert.ok(!fits("three plates", "{scope}: {subject}", []));
});

test("plan makes one commit a scope and one a record, and flags a path it cannot place", () => {
  const entries: Entry[] = [
    { path: "app/main.ts", change: "modified", tracked: true },
    { path: "app/board/card.ts", change: "modified", tracked: true },
    { path: "app/board/card.test.ts", change: "added", tracked: false },
    { path: "work/trail/t.tsv", change: "modified", tracked: true },
    { path: "README.md", change: "deleted", tracked: true },
    { path: "app/docs/a.md", change: "added", tracked: false },
  ];
  const p = plan(entries, new Map([["app/main.ts", { added: 2, deleted: 1 }]]), config, []);
  assert.deepEqual(
    p.commits.map((c) => [c.kind, c.message, c.flagged, c.paths]),
    [
      ["scope", "feat(app): change 2 files in app", false, ["app/docs/a.md", "app/main.ts"]],
      ["scope", "feat(board): change 2 files in app/board", false, ["app/board/card.test.ts", "app/board/card.ts"]],
      ["record", "trail: update work/trail/t.tsv", false, ["work/trail/t.tsv"]],
      ["alone", "docs: remove README.md", true, ["README.md"]],
    ],
  );
  assert.deepEqual(p.commits[0].files[1], { path: "app/main.ts", change: "modified", added: 2, deleted: 1 });
  // A group of only prose or only tests takes docs or test, when the repo has them.
  const docs = plan([{ path: "app/a.md", change: "added", tracked: false }], new Map(), config, []);
  assert.equal(docs.commits[0].message, "docs(app): add app/a.md");
});

test("COMMIT-1 a held path is in no commit, and apply refuses a plan that names one", async () => {
  write(".env", "SECRET=1\n");
  write("app/main.ts", "two\n");
  write("app/wip.ts", "the chef's\n");
  git("config", "--add", "jstack.commit.hold", "app/wip.ts");
  write("app/new.ts", "x\n");
  const p = await commit("plan", { cwd: REPO });
  assert.equal(p.exit, 0, JSON.stringify(p.errors));
  assert.deepEqual(p.data!.held, [
    { path: ".env", why: "never", rule: ".env*" },
    { path: "app/wip.ts", why: "hold", rule: "app/wip.ts" },
  ]);
  assert.deepEqual(p.data!.commits.flatMap((c: { paths: string[] }) => c.paths), ["app/main.ts", "app/new.ts"]);

  const head = git("rev-parse", "HEAD");
  const file = path.join(path.dirname(REPO), "plan.json");
  fs.writeFileSync(file, JSON.stringify({ commits: [{ message: "feat(app): two", paths: ["app/main.ts", ".env"] }] }));
  const r = await commit("apply", { cwd: REPO, plan: file });
  assert.equal(r.exit, 3);
  assert.equal(r.errors[0].code, "held-path");
  assert.equal(git("rev-parse", "HEAD"), head);
});

test("apply commits each group's paths alone, through the repo's hooks, and stops at the first refusal", async () => {
  write("app/main.ts", "two\n");
  write("app/new.ts", "new\n");
  write("app/board/card.ts", "card two\n");
  write("app/board/column.ts", "column\n");
  write("work/trail/t.tsv", "row\nrow two\n");
  write(".env", "SECRET=1\n");
  git("add", ".env");
  const file = path.join(path.dirname(REPO), "plan.json");
  const planned = (await commit("plan", { cwd: REPO })).data!;
  planned.commits[0].message = "feat(app): a second line and a new file";
  fs.writeFileSync(file, JSON.stringify(planned));

  const r = await commit("apply", { cwd: REPO, plan: file });
  assert.equal(r.exit, 3, JSON.stringify(r));
  assert.equal(r.errors[0].code, "commit-refused");
  assert.match(r.errors[0].message, /the board is frozen/);
  assert.deepEqual(r.data!.made.map((m: { message: string }) => m.message), ["feat(app): a second line and a new file"]);
  assert.deepEqual(r.data!.left, ["work/trail/t.tsv"]);
  assert.equal(git("log", "-1", "--format=%s"), "feat(app): a second line and a new file");
  assert.deepEqual(git("show", "--name-only", "--format=", "HEAD").split("\n"), ["app/main.ts", "app/new.ts"]);
  // The refused commit's new file is untracked again, and the secret someone staged is still staged, uncommitted.
  assert.deepEqual(git("status", "--porcelain", "--untracked-files=all").split("\n").sort(), ["A  .env", " M app/board/card.ts", " M work/trail/t.tsv", "?? app/board/column.ts"].sort());
});

test("apply without a plan file commits the plan as it stands", async () => {
  write("app/main.ts", "two\n");
  write("work/trail/t.tsv", "row\nrow two\n");
  const r = await commit("apply", { cwd: REPO });
  assert.equal(r.exit, 0, JSON.stringify(r));
  assert.deepEqual(git("log", "-2", "--format=%s").split("\n"), ["trail: update work/trail/t.tsv", "feat(app): update app/main.ts"]);
  assert.equal(git("status", "--porcelain"), "");
});

test("a bad message is refused before anything is committed", async () => {
  write("app/main.ts", "two\n");
  const file = path.join(path.dirname(REPO), "plan.json");
  fs.writeFileSync(file, JSON.stringify({ commits: [{ message: "made it better", paths: ["app/main.ts"] }] }));
  const head = git("rev-parse", "HEAD");
  const r = await commit("apply", { cwd: REPO, plan: file });
  assert.equal(r.errors[0].code, "bad-message");
  assert.equal(git("rev-parse", "HEAD"), head);
});

test("plan names the fix when kitchen.config has no [commit]", async () => {
  write("kitchen.config", "[team]\ncook = \"omp\"\n");
  const r = await commit("plan", { cwd: REPO });
  assert.equal(r.exit, 2);
  assert.equal(r.errors[0].code, "no-commit-config");
  assert.match(r.errors[0].fix, /commit learn >> /);
});

test("learn reads the form, the types, each scope's folders and the records off history", async () => {
  const log = [
    { subject: "feat(board): cards move", files: ["app/board/card.ts"] },
    { subject: "fix(board): cards stay", files: ["app/board/card.ts", "app/board/column.ts"] },
    { subject: "feat(app): a shell", files: ["app/main.ts", "app/shell.ts"] },
    { subject: "fix(app): the shell loads", files: ["app/shell.ts"] },
    { subject: "feat(app): the board's home", files: ["app/board/home.ts", "app/main.ts"] },
    { subject: "trail: one", files: ["work/trail/t.tsv"] },
    { subject: "trail: two", files: ["work/trail/t.tsv", "plans/p.md"] },
    { subject: "trail: three", files: ["work/trail/u.tsv"] },
    { subject: "Merge the thing", files: ["app/main.ts"] },
  ];
  const { config: c, forms } = learn(log);
  assert.deepEqual(forms, { typed: 5, area: 3, free: 1 });
  assert.equal(c.form, "{type}({scope}): {subject}");
  assert.deepEqual(c.types, ["feat", "fix"]);
  assert.deepEqual(c.record, [{ scope: "trail", paths: ["work/trail"], form: "{scope}: {subject}" }]);
  // The board's folder comes first: it sits inside the app's.
  assert.deepEqual(c.scope, [
    { scope: "board", paths: ["app/board"] },
    { scope: "app", paths: ["app"] },
  ]);
  // What learn writes reads back as the same [commit].
  assert.deepEqual(await fromText(toToml(c, "learnt")), c satisfies CommitConfig);
});

test("R-JSTK-18 apply is refused on a bound kitchen's integration ref and in a protected plans checkout, before git writes", async () => {
  write("app/main.ts", "two\n");
  write("app/new.ts", "new\n");
  const state = () => [git("for-each-ref", "--format=%(refname) %(objectname)"), git("status", "--porcelain"), fs.readFileSync(path.join(REPO, ".git", "index"))];
  bind(REPO, "live", "refs/heads/main");
  const before = state();
  const r = await commit("apply", { cwd: REPO });
  assert.deepEqual([r.exit, r.errors[0]?.code], [3, "bound"]);
  assert.match(r.errors[0]!.message, /refs\/heads\/main, the bound kitchen's integration ref.*from jstack level 3/);
  assert.deepEqual(state(), before);

  bind(REPO, "pending");
  const plans = await commit("apply", { cwd: REPO }, () => ({ state: "protected", destination: { kind: "plans", root: REPO, ref: "refs/heads/main", common: path.join(REPO, ".git"), device: "1", inode: "1" } }));
  assert.deepEqual([plans.exit, plans.errors[0]?.code], [3, "protected-destination"]);
  assert.match(plans.errors[0]!.message, /jstack plans write, or the kitchen display, from jstack level 1/);
  assert.deepEqual(state(), before);

  // On any other branch a bound kitchen's checkout commits as before.
  bind(REPO, "live", "refs/heads/main");
  git("switch", "-q", "-c", "slice/x");
  assert.equal((await commit("apply", { cwd: REPO })).exit, 0);
});
