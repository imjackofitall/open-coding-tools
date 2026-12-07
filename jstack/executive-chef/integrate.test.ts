// What would make integrate close the wrong window, land past a red suite, test the wrong tree, or write a trail
// row that hides an issue. Nothing here pushes or touches the canvas.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { station as stationVerb, type Envelope } from "../cli/jstack.ts";
import { readRows } from "../trail/trail.ts";
import type { Node } from "./canvas.ts";
import { kitchenConfig } from "./measure.ts";
import { failures, integrate, NO_TESTS, staleBy, steps, testAt, trailRow, windowsOf } from "./integrate.ts";
import { LANES, ORDERS, SENT } from "./kitchen.ts";

const node = (id: string, kind: string, title: string): Node => ({ id, kind, title, x: 0, y: 0, w: 1028, h: 1100, parent: null });

test("the cook's window is its recorded node or a terminal naming the slice, never another slice's", () => {
  const nodes = [
    node("term-a-1", "terminal", "KX1 the chef's knives"),
    node("term-b-2", "terminal", "L-KX1 review"),
    node("term-c-3", "terminal", "KX10 more knives"),
    node("term-d-4", "terminal", "plain words"),
    node("group-e-5", "group", "KX1"),
  ];
  assert.deepEqual(windowsOf(nodes, "KX1", null), ["term-a-1"]);
  assert.deepEqual(windowsOf(nodes, "KX1", "term-d-4"), ["term-a-1", "term-d-4"]);
  assert.deepEqual(windowsOf(nodes, "L-KX1", null), ["term-b-2"]);
});

test("any FAIL line in test.sh's output is a failure", () => {
  const out = "PASS cli/*.test.ts: ℹ pass 3\nFAIL tsc --erasableSyntaxOnly (exit 2): x [log: y]\nPASS invariants --check: ok\n";
  assert.deepEqual(failures(out), ["FAIL tsc --erasableSyntaxOnly (exit 2): x [log: y]"]);
});

test("the trail row says landed, the commits and the test result, and an issue makes it ISSUES", () => {
  const land = { from: "a".repeat(40), to: "b".repeat(40), commits: 2 };
  const tests = { at: "b".repeat(40), passed: 9, command: "jstack/test.sh" };
  const row = trailRow("KX1", land, tests, [], true);
  assert.deepEqual(row, ["integrate", "landed", "9 suites PASS at bbbbbbbbbbbb", "jstack integrate KX1: aaaaaaaaaaaa..bbbbbbbbbbbb, 2 commits; jstack/test.sh at bbbbbbbbbbbb", "done", "KX1"]);
  // A kitchen's own command prints no PASS lines: its exit said it passed.
  assert.equal(trailRow("KX1", land, { ...tests, passed: 0, command: "npm test" }, [], true)[2], "tests passed at bbbbbbbbbbbb");
  assert.equal(trailRow("KX1", land, tests, [{ code: "push-failed", message: "", fix: "" }], true)[4], "ISSUES");
  // A landing no taster has passed yet is untasted, not done.
  assert.equal(trailRow("KX1", land, tests, [], false)[4], "untasted");
});

test("--keep-open leaves the window and the station", () => {
  const kept = steps("KX1", { keepOpen: true, noRebuild: false }, "jstack/test.sh", ".plans/trail/o.tsv", null);
  assert.match(kept[5], /^close +skipped/);
  assert.match(kept[6], /^done +skipped/);
  assert.doesNotMatch(steps("KX1", { keepOpen: false, noRebuild: false }, "jstack/test.sh", ".plans/trail/o.tsv", null)[6], /skipped/);
});

test("a passed suite holds across main's records, but not across code, .omp or the slice's own files", () => {
  const slice = ["jstack/cli/jstack.ts", "work/handover/x.md"];
  assert.deepEqual(staleBy([".plans/trail/o.tsv", "plans/p.md", ".plans/a/cards/A-1.md"], slice), []);
  assert.deepEqual(staleBy([".plans/trail/o.tsv", "jstack/test.sh", ".omp/cook.yml", "work/handover/x.md", "workshop.md"], slice), ["jstack/test.sh", ".omp/cook.yml", "work/handover/x.md", "workshop.md"]);
});

test("the display's rebuild is kitchen.config's [display] rebuild, and none is named when it has none", () => {
  const config = '[paths.shared]\ntrail = ".plans/trail"\n\n[display] # the chef\'s\nrebuild = "cd ~/d && bin/dash start"\n[budgets]\nx = []\n';
  assert.equal(kitchenConfig(config).display.rebuild, "cd ~/d && bin/dash start");
  assert.equal(kitchenConfig('[team]\ncook = "omp"\n').display.rebuild, undefined);
  assert.match(steps("KX1", { keepOpen: false, noRebuild: false }, "t", "o.tsv", "cd ~/d && bin/dash start")[4], /^rebuild if the landing changes .*dashboard\/: cd ~\/d/);
  assert.match(steps("KX1", { keepOpen: false, noRebuild: true }, "t", "o.tsv", "x")[4], /--no-rebuild/);
});

/** A throwaway repo with one commit of a.txt, `committed`; removed by the caller. */
function repo(): { root: string; head: string; git: (...a: string[]) => string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "integrate-")));
  const git = (...a: string[]) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8" }).stdout.trim();
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"], ["maintenance.auto", "false"]]) git("config", k, v);
  fs.writeFileSync(path.join(root, "a.txt"), "committed\n");
  fs.writeFileSync(path.join(root, ".gitignore"), ".scratch/\n");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "a");
  return { root, head: git("rev-parse", "HEAD"), git };
}

test("INTEGRATE-6 a kitchen with no [tests] command is refused before anything moves", () => {
  assert.match(steps("KX1", { keepOpen: false, noRebuild: false }, null, "o.tsv", null)[1], /^test +none: kitchen\.config has no \[tests\] command/);
  const { root, head, git } = repo();
  try {
    fs.writeFileSync(path.join(root, "kitchen.config"), '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook = "omp"\n');
    const station = (verb: string): Envelope => ({ verb, exit: 0, ok: true, data: { stations: [{ slice: "A", path: ".stations/A", head, branch: "slice/A" }] } as never, errors: [], sources: [] });
    const ran: string[] = [];
    const sh = { test: () => (ran.push("test"), { status: 0, output: "" }), rebuild: () => (ran.push("rebuild"), { status: 0, output: "" }), tidy: () => void ran.push("tidy") };
    const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: ".plans/trail/o.tsv", cwd: root }, station, () => {}, sh);
    assert.equal(r.exit, 2);
    assert.equal(r.errors[0].code, "no-tests");
    assert.equal(r.errors[0].message, NO_TESTS);
    assert.match(r.errors[0].fix, /\[tests\] then command = /);
    assert.deepEqual([ran, git("rev-parse", "main")], [[], head]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("INTEGRATE-6 the tests run on a clean copy of the head, not the root's working tree", () => {
  const { root, head, git } = repo();
  try {
    fs.writeFileSync(path.join(root, "a.txt"), "edited, not committed\n");
    fs.writeFileSync(path.join(root, "junk.txt"), "untracked\n");
    const r = testAt(root, "grep -qx committed a.txt && test ! -e junk.txt && echo PASS clean", head);
    assert.deepEqual([r.status, r.output], [0, "PASS clean\n"]);
    assert.equal(testAt(root, "exit 3", head).status, 3);
    // The copy is gone after each run, passed or failed.
    assert.equal(git("worktree", "list").split("\n").length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("INTEGRATE-3 records kitchen.config's [paths] private names are kept local, even when .gitignore misses them", () => {
  // A kitchen owner who lists work/ and .plans/ private but forgets .gitignore: the pre-push gate would refuse a records commit.
  const { root, head, git } = repo();
  const origin = `${root}.git`;
  try {
    spawnSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    git("branch", "slice/A");
    fs.writeFileSync(path.join(root, "kitchen.config"), '[tests]\ncommand = "true"\n\n[paths]\nprivate = ["work/", ".plans/"]\n');
    fs.mkdirSync(path.join(root, ORDERS), { recursive: true });
    fs.writeFileSync(path.join(root, ORDERS, "A.md"), "the brief\n");
    const data = (verb: string) => (verb === "list" ? { stations: [{ slice: "A", path: ".", head, branch: "slice/A" }] } : { from: head, to: head, commits: 0 });
    const station = (verb: string): Envelope => ({ verb, exit: 0, ok: true, data: data(verb) as never, errors: [], sources: [] });
    const sh = { test: () => ({ status: 0, output: "" }), rebuild: () => ({ status: 0, output: "" }), tidy: () => {} };
    const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: ".plans/trail/o.tsv", cwd: root }, station, () => {}, sh);
    assert.deepEqual([r.exit, r.data!.records, r.data!.local, git("rev-parse", "main")], [0, [], [ORDERS, ".plans/trail/o.tsv"], head]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});

function candidate(t: TestContext, options: { file?: string; check?: string | null; legacy?: "heading" | "--card" | "--serves"; submodule?: boolean } = {}) {
  const { file = "a.txt", check = "grep -qx candidate a.txt && test ! -e private.txt && echo PASS card", legacy, submodule } = options;
  const { root, git } = repo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const save = (rel: string, body: string | Buffer) => {
    const to = path.join(root, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, body);
  };
  const commit = (cwd: string, rel: string, body: string) => {
    save(path.join(cwd, rel), body);
    for (const args of [["add", "--", rel], ["commit", "-qm", rel]]) {
      const r = spawnSync("git", ["-C", path.join(root, cwd), ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    }
  };
  const suite = `grep -qx candidate ${file} && test ! -e private.txt && echo PASS suite`;
  const config = `[tests]\ncommand = ${JSON.stringify(suite)}\n`;
  commit(".", "kitchen.config", config);
  git("init", "-q", "--bare", "-b", "main", ".scratch/origin.git");
  git("remote", "add", "origin", path.join(root, ".scratch/origin.git"));
  if (submodule) {
    const base = git("rev-parse", "main");
    git("clone", "-q", "--bare", ".", ".scratch/sub-origin.git");
    git("clone", "-q", ".scratch/sub-origin.git", ".scratch/sub");
    git("update-index", "--add", "--cacheinfo", `160000,${base},.scratch/sub`);
    git("commit", "-qm", "track submodule");
    git("-C", ".scratch/sub", "checkout", "-q", "--detach");
    const ahead = git("-C", ".scratch/sub", "-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", `${base}^{tree}`, "-p", base, "-m", "unpushed submodule main");
    git("-C", ".scratch/sub", "update-ref", "refs/heads/main", ahead);
  }
  const main = git("rev-parse", "main");
  save(".plans/test/cards/KT-9.md", `---
id: KT-9
title: Land only checked changes
area: test
status: doing
owner: Chef
agent: cook-a
estimate: null
created: "2026-11-30T12:05:00Z"
updated: "2026-11-30T12:05:00Z"
acceptance:
  - id: a1
    text: The candidate passes its command
    how: command
    command: ${JSON.stringify(check)}
    claim: null
    verified: null
suggestions: []
log: []
---
`);
  const made = stationVerb("new", { slice: "A", cwd: root, holder: "cook-a", card: legacy ? undefined : "KT-9" });
  assert.equal(made.exit, 0, JSON.stringify(made.errors));
  if (legacy)
    save(`${SENT}/A.md`, legacy === "heading" ? "# KT-9: Land only checked changes\n" : `# Land only checked changes\n\nnode jstack/executive-chef/open-cook.ts A ${legacy} KT-9 --brief .scratch/brief.md\n`);
  commit(".stations/A", file, "candidate\n");
  save("private.txt", "not in the candidate\n");
  const head = git("rev-parse", "slice/A");
  const review = `${LANES}/A/review.md`;
  const verdict = (state: string, at = head, by = "taster", rel = review) =>
    save(rel, `${state} ${at}\nBy: ${by}\nCommand: inspect the candidate\n`);
  const said: string[] = [];
  const land = (advance?: () => void, beforeLand?: () => void) =>
    integrate({ slice: "A", cwd: root, keepOpen: true, dryRun: false, noRebuild: true, trail: ".plans/trail/o.tsv" }, stationVerb, (s) => {
      said.push(s);
      if (s.startsWith("land ")) beforeLand?.();
    }, {
      test: (repo, command, sha) => {
        const result = testAt(repo, command, sha);
        if (command === suite && advance) {
          advance();
          advance = undefined;
        }
        return result;
      },
      rebuild: () => ({ status: 0, output: "" }),
      tidy: () => {},
    });
  return { root, git, head, main, review, verdict, land, save, said, commit, config, advance: (rel: string) => commit(".", rel, "new on main\n") };
}

test("LAND-EVIDENCE-1 a red card command leaves main and the station in place", (t) => {
  const c = candidate(t, { check: "exit 7" });
  c.verdict("PASS");
  const raw = stationVerb("land", { slice: "A", cwd: c.root });
  assert.deepEqual([raw.exit, raw.errors[0]?.code], [3, "integrate-required"]);
  const r = c.land();
  assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main"), c.git("-C", ".stations/A", "rev-parse", "HEAD")],
    [3, "card-command-failed", c.main, c.head]);
  assert.match(r.errors[0].message, /KT-9 a1.*exit 7/);
});

test("LAND-EVIDENCE-2 missing, self-authored and inconclusive reviews hold main before any checks run", (t) => {
  const c = candidate(t);
  assert.equal(stationVerb("reclaim", { slice: "A", cwd: c.root }).exit, 0);
  assert.equal(stationVerb("new", { slice: "A", cwd: c.root, holder: "Cook B" }).exit, 0);
  c.verdict("PASS", c.head, "taster", `${LANES}/A.review/verdict.md`);
  const refused = (reason: RegExp) => {
    const r = c.land();
    assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main"), c.said], [3, "lane-evidence", c.main, []]);
    assert.match(r.errors[0].message, reason);
    return r.errors[0].fix;
  };
  const fix = refused(/review\.md is missing/);
  assert.ok(fix.includes(`PASS ${c.head}\nBy: <reviewer name>\nCommand: <check run>\n`));
  c.save(c.review, `PASS ${c.head}, By: taster and Command: inspection\n`);
  refused(/first line/);
  c.save(c.review, `PASS ${c.head}\nCommand: inspection\n`);
  refused(/no author/);
  c.save(c.review, `PASS ${c.head}\nBy: taster\n`);
  refused(/no check/);
  c.verdict("PASS", c.head, "Cook-A.");
  refused(/cooked the slice/);
  c.verdict("PASS", c.head, "cook b");
  refused(/cooked the slice/);
  c.verdict("BLOCKED");
  refused(/says BLOCKED/);
  c.verdict("ISSUES");
  refused(/says ISSUES/);
  const rows = readRows(path.join(c.root, ".plans/trail/o.tsv"));
  assert.deepEqual(rows.slice(-2).map(({ phase, result, slice }) => [phase, result, slice]), [["lane", "BLOCKED", "A"], ["lane", "ISSUES", "A"]]);
  assert.match(rows.at(-1)!.evidence, new RegExp(`${c.head}.*inspect the candidate`));

  c.verdict("PASS");
  const retry = fix.split("\n").find((line) => line.startsWith("Then run: "))!.slice("Then run: ".length);
  const landed = spawnSync("bash", ["-c", retry], { cwd: c.root, encoding: "utf8", env: { ...process.env, HOME: c.root, NODETERM_NODE_ID: "" } });
  assert.equal(landed.status, 0, landed.stderr);
  assert.equal(c.git("-C", ".stations/A", "rev-parse", "HEAD"), c.head);
  assert.equal(c.git("show", "main:a.txt"), "candidate");
});

test("LAND-EVIDENCE-1 an unreadable card or a command check with no command refuses before testing", async (t) => {
  for (const [name, message] of [["missing card", /KT-9/], ["missing command", /KT-9 a1 has no command/]] as const) {
    await t.test(name, (t) => {
      const c = candidate(t, { check: null });
      c.verdict("PASS");
      if (name === "missing card") fs.unlinkSync(path.join(c.root, ".plans/test/cards/KT-9.md"));
      const r = c.land();
      assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main"), c.said], [3, "card-evidence", c.main, []]);
      assert.match(r.errors[0].message, message);
    });
  }
});

test("LAND-EVIDENCE-4 stations opened before leases carried a card still land with review and card checks", async (t) => {
  for (const legacy of ["heading", "--card", "--serves"] as const) {
    await t.test(legacy, (t) => {
      const c = candidate(t, { legacy });
      const raw = stationVerb("land", { slice: "A", cwd: c.root });
      assert.deepEqual([raw.exit, raw.errors[0]?.code], [3, "integrate-required"]);
      assert.equal(c.land().errors[0]?.code, "lane-evidence");
      c.verdict("PASS");
      const r = c.land();
      assert.equal(r.exit, 0, JSON.stringify(r.errors));
      assert.deepEqual(c.said.filter((line) => line.startsWith("PASS ")), ["PASS card", "PASS suite"]);
    });
  }
});

test("LAND-EVIDENCE-3 a PASS on another code commit does not cover the candidate", (t) => {
  const c = candidate(t);
  c.verdict("PASS", c.main);
  const r = c.land();
  assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main")], [3, "lane-evidence", c.main]);
  assert.match(r.errors[0].message, /stale/);
});

test("LAND-EVIDENCE-3 a station commit made at handoff cannot replace the tested one", (t) => {
  const c = candidate(t);
  c.verdict("PASS");
  const r = c.land(undefined, () => c.commit(".stations/A", "a.txt", "untested\n"));
  assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main")], [3, "moved", c.main]);
});

test("LAND-EVIDENCE-2 an independent reviewer can withdraw a PASS while the suite runs", (t) => {
  const c = candidate(t);
  c.verdict("PASS");
  const r = c.land(() => c.verdict("ISSUES"));
  assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main")], [3, "lane-evidence", c.main]);
  assert.match(r.errors[0].message, /says ISSUES/);
});

test("LAND-EVIDENCE-4 the card command and suite pass on the clean candidate, and the lane lets it land", (t) => {
  const c = candidate(t);
  c.verdict("PASS", c.head.slice(0, 12));
  const r = c.land();
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(r.data?.tasted, true);
  assert.equal(c.git("show", "main:a.txt"), "candidate");
  assert.deepEqual(c.said.filter((line) => line.startsWith("PASS ")), ["PASS card", "PASS suite"]);
  const rows = readRows(path.join(c.root, ".plans/trail/o.tsv"));
  assert.deepEqual(rows.map(({ phase, result, slice }) => [phase, result, slice]), [["lane", "PASS", "A"], ["integrate", "done", "A"]]);
});

test("INTEGRATE-4 a local-only landing requires review and checks but leaves root and submodule remotes unchanged", (t) => {
  const c = candidate(t, { submodule: true });
  const refs = (remote: string) => c.git("--git-dir", `.scratch/${remote}.git`, "for-each-ref");
  const before = [refs("origin"), refs("sub-origin")];
  assert.match(before[1], /refs\/heads\/main/);
  assert.equal(c.git("-C", ".scratch/sub", "rev-list", "--count", "origin/main..main"), "1");
  assert.match(c.git("ls-tree", "main", ".scratch/sub"), /^160000 commit /);
  assert.equal(c.land().errors[0]?.code, "lane-evidence");
  c.verdict("PASS");
  const r = c.land();
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.deepEqual([r.data?.land.to, r.data?.pushed, r.data?.note], [c.head, false, null]);
  assert.equal(c.git("show", "main:a.txt"), "candidate");
  assert.deepEqual(c.said.filter((line) => line.startsWith("PASS ")), ["PASS card", "PASS suite"]);
  assert.match(c.said.join("\n"), /push {4}none: no signed push \(--push FILE\), so the landing stays local/);
  assert.deepEqual([refs("origin"), refs("sub-origin")], before);
});

test("LAND-EVIDENCE-5 a record-only advance retains evidence; a code advance needs fresh evidence", async (t) => {
  await t.test("records only", (t) => {
    const c = candidate(t);
    c.verdict("PASS");
    const r = c.land(() => c.advance("work/note.md"));
    assert.equal(r.exit, 0, JSON.stringify(r.errors));
    assert.equal(c.git("show", "main:work/note.md"), "new on main");
    assert.deepEqual(c.said.filter((line) => line.startsWith("PASS ")), ["PASS card", "PASS suite"]);
  });
  await t.test("records only, after restarting integrate", (t) => {
    const c = candidate(t);
    c.verdict("PASS");
    c.advance("work/note.md");
    c.save("kitchen.config", '[tests]\ncommand = "exit 7"\n');
    assert.equal(c.land().errors[0]?.code, "tests-failed");
    assert.notEqual(c.git("rev-parse", "slice/A"), c.head, "the first run merged the record");
    c.save("kitchen.config", c.config);
    const r = c.land();
    assert.equal(r.exit, 0, JSON.stringify(r.errors));
    assert.equal(c.git("show", "main:a.txt"), "candidate");
  });
  await t.test("code", (t) => {
    const c = candidate(t);
    c.verdict("PASS");
    let updated = "";
    const r = c.land(() => {
      c.advance("code.ts");
      updated = c.git("rev-parse", "main");
    });
    assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main")], [3, "lane-evidence", updated]);
    assert.deepEqual(c.said.filter((line) => line.startsWith("PASS ")), ["PASS card", "PASS suite"]);
    c.verdict("PASS", c.git("rev-parse", "slice/A"));
    assert.equal(c.land().exit, 0);
    assert.equal(c.git("show", "main:a.txt"), "candidate");
  });
});

test("LAND-EVIDENCE-6 visible changes need an independent review and both screenshots before they land", (t) => {
  const file = "jstack/dashboard/modules/verify/page.tsx";
  const c = candidate(t, { file, check: `grep -qx candidate ${file}` });
  const dir = `${LANES}/A`;
  const refused = (reason: RegExp) => {
    const r = c.land();
    assert.deepEqual([r.exit, r.errors[0]?.code, c.git("rev-parse", "main")], [3, "surface-review", c.main]);
    assert.match(r.errors[0].message, reason);
    assert.match(r.errors[0].fix, /before\.png and after\.png/);
  };
  c.verdict("PASS");
  refused(/before\.png/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv1sAAAAASUVORK5CYII=", "base64");
  c.save(`${dir}/before.png`, png);
  refused(/after\.png/);
  c.save(`${dir}/after.png`, "not a screenshot");
  refused(/after\.png.*not a PNG/);
  c.save(`${dir}/after.png`, png);
  const r = c.land();
  assert.equal(r.exit, 0, JSON.stringify(r.errors));
  assert.equal(c.git("show", `main:${file}`), "candidate");
});
