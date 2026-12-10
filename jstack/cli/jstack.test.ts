// Tests for jstack sync, check and hooks, and bin/dash init and config. Run: bun test jstack/cli/
// Uses a disposable fixture tree; the display tests sync the real source into a temporary kitchen.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { copyFixture } from "../prep/test/helpers.js";
import { publicOf } from "../dashboard/core/cards/proof.ts";
import { bind } from "../dashboard/core/cards/binding.testkit.ts";
import { nativeTool } from "./entry.ts";
import { q } from "./quote.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const NATIVE = nativeTool("jstack", JSTACK);
const J = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const ROOT = path.dirname(J);
const TEST_DIR = path.join(ROOT, ".scratch", "test");
fs.mkdirSync(TEST_DIR, { recursive: true });
const FIXTURE = fs.mkdtempSync(path.join(TEST_DIR, "j7-"));
const TMP = path.join(FIXTURE, "cases");
let copier: string | undefined;
after(() => fs.rmSync(FIXTURE, { recursive: true, force: true }));

function run(...args: string[]) {
  const p = args[0] === "card"
    ? spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, ...args, "--json"], { encoding: "utf8", timeout: 30_000 })
    : spawnSync(args[0] === "sync" || args[0] === "hooks" ? (copier ??= copyFixture(FIXTURE)) : NATIVE,
        [...args, "--json"], { encoding: "utf8", timeout: 30_000 });
  assert.ok(p.stdout, p.error?.message ?? p.stderr);
  const env = JSON.parse(p.stdout);
  assert.equal(env.exit, p.status, JSON.stringify(env));
  return { code: p.status, env };
}
const write = (dir: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
};
const read = (f: string) => fs.readFileSync(f, "utf8");

test("CLI-1 jstack's scripts run through a symlinked path", () => {
  // As /tmp is on macOS, or a symlinked checkout: every path to the scripts goes through a link.
  const link = path.join(FIXTURE, "linked-jstack");
  fs.rmSync(link, { force: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(J, link);
  try {
    const run = (script: string, ...args: string[]) => spawnSync(process.execPath, ["--no-install", "--no-env-file", path.join(link, script), ...args], { encoding: "utf8", timeout: 30_000 });
    const help = run("cli/jstack.ts", "--help");
    assert.deepEqual([help.status, help.stdout.startsWith("usage: jstack")], [0, true], help.stderr);
    // Each refuses a bad call out loud, where a skipped main exits 0 saying nothing.
    const trail = run("trail/trail.ts");
    assert.deepEqual([trail.status, /trail\.ts: error: say append or show/.test(trail.stderr)], [2, true], trail.stderr);
    const measure = run("executive-chef/measure.ts", "--no-such-flag");
    assert.deepEqual([measure.status, measure.stderr.startsWith("usage: measure.ts")], [2, true], measure.stderr);
  } finally {
    fs.rmSync(link, { force: true });
  }
});

test("CARD-10 after the cutover took the old board away, card move names the binding, not a missing card", () => {
  const k = path.join(TMP, "card-10");
  fs.mkdirSync(k, { recursive: true });
  assert.equal(spawnSync("git", ["-C", k, "init", "-q"]).status, 0);
  bind(k, "live");
  const { code, env } = run("card", "move", "PS-1", "doing", "--chef", "Ben", "--kitchen", k);
  assert.deepEqual([code, env.errors[0]?.code], [3, "bound"]);
  assert.match(env.errors[0].message, /kitchen display and Chiperus through its tools/);
});

test("FIX-1 every refusal's fix line is a command that would succeed, never the refused one", () => {
  const k = path.join(FIXTURE, "fix-1");
  fs.rmSync(k, { recursive: true, force: true });
  fs.cpSync(fileURLToPath(new URL("fixtures/kitchen/", import.meta.url)), k, { recursive: true });
  const git = (...args: string[]) => {
    const p = spawnSync("git", ["-C", k, ...args], { encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    return p.stdout.trim();
  };
  // line-check reads kitchen.config; an empty one is a kitchen with no stations.
  fs.writeFileSync(path.join(k, "kitchen.config"), "");
  git("init", "-q", "-b", "main");
  for (const [key, v] of [["user.name", "t"], ["user.email", "t@t"], ["core.hooksPath", "no-hooks"]]) git("config", key, v);
  git("add", "-A");
  git("commit", "-qm", "the kitchen");
  // The test runner can be invoked by absolute path, while a fix is run by name in a shell.
  const bin = path.join(k, ".git", "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, "bun"));
  const env = { ...process.env, PATH: [bin, process.env.PATH].join(path.delimiter) };
  const card = (...args: string[]) => run("card", ...args, "--kitchen", k);
  const chef = ["--chef", "exec-chef"];
  /** The refusal's fix line is not the refused command, and exits 0 where the refused one ran. */
  const refused = (code: string, ...args: string[]) => {
    const r = card(...args);
    assert.deepEqual([r.code, r.env.errors[0]?.code], [3, code], JSON.stringify(r.env));
    const fix: string = r.env.errors[0].fix;
    assert.ok(!fix.includes(args.map(q).join(" ")), fix);
    const ran = spawnSync("bash", ["-c", fix], { env, encoding: "utf8" });
    assert.equal(ran.status, 0, `${fix}\n${ran.stderr}`);
    return fix;
  };

  // An archived card: the chef's fix brings it back, and then his edit goes through; an agent's lists the ready cards.
  assert.equal(card("archive", "PS-13", ...chef).code, 0);
  const edit = ["edit", "PS-13", "--check", "a1", "--how", "command", "--command", "npm test -- a1", ...chef];
  assert.match(refused("archived", ...edit), /card archive PS-13 --back --chef exec-chef/);
  assert.equal(card(...edit).code, 0);
  assert.equal(card("archive", "PS-13", ...chef).code, 0);
  assert.match(refused("archived", "take", "PS-13", "--agent", "cook-1"), /card list --ready/);
  assert.equal(card("archive", "PS-13", "--back", ...chef).code, 0);

  // A check the card does not have, and a suggestion that is no check: the card as it is now.
  assert.match(refused("refused", "edit", "PS-13", "--check", "s9", "--command", "x", ...chef), /card show PS-13/);
  assert.equal(card("suggest", "PS-13", "Show", "the", "name", "--agent", "cook-1").code, 0);
  assert.match(refused("refused", "edit", "PS-13", "--check", "s1", "--command", "x", ...chef), /card show PS-13/);

  // A claim on a ready card nobody has taken: the fix takes it, and the claim then goes through.
  const claim = ["claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "y", "--agent", "cook-1"];
  assert.match(refused("not-taken", ...claim), /card take PS-13 --agent cook-1/);
  assert.equal(card(...claim).code, 0);

  // An undo with a later change in its way: the fix undoes that one, and the undo then goes through.
  assert.equal(card("priority", "PS-12", "P2", ...chef).code, 0);
  const first = git("rev-parse", "HEAD");
  assert.equal(card("priority", "PS-12", "P3", ...chef).code, 0);
  refused("card-changed", "undo", first, ...chef);
  assert.equal(card("undo", first, ...chef).code, 0);

  // Verify at a commit no taster passed: the fix lists what waits on a taster.
  assert.match(refused("untasted", "verify", "PS-12", "--agent", "taster-1"), /line-check$/);
  // Verify off main: the fix verifies at the commit main is on, once a taster has passed it.
  git("checkout", "-q", "-b", "side");
  git("commit", "-q", "--allow-empty", "-m", "not landed");
  const side = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  const main = git("rev-parse", "HEAD");
  fs.mkdirSync(path.join(k, ".scratch/orchestration/lanes/taste-1"), { recursive: true });
  fs.writeFileSync(path.join(k, ".scratch/orchestration/lanes/taste-1/verdict.md"), `PASS ${main.slice(0, 7)}\n`);
  assert.match(refused("not-landed", "verify", "PS-12", "--agent", "taster-1", "--at", side), new RegExp(`--at ${main.slice(0, 12)}`));

  // Edits nobody committed: the fix shows them.
  fs.appendFileSync(path.join(k, ".plans/studio/cards/PS-12.md"), "A hand edit.\n");
  assert.match(refused("card-dirty", "priority", "PS-12", "P1", ...chef), /git -C .* diff -- \.plans\/studio\/cards\/PS-12\.md/);
  fs.rmSync(k, { recursive: true, force: true });
});

describe("sync and check", () => {
  const js = path.join(TMP, "jstack");
  const k = path.join(TMP, "kitchen");
  const sync = (...extra: string[]) => run("sync", "--from", js, "--to", k, ...extra);
  const check = () => run("check", "--kitchen", k);

  beforeEach(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
    write(js, { "worker.md": "rules\n", "hooks/gate.sh": "exit 0\n", "executive-chef/loop.md": "loop\n", "cli/jstack.ts": "export {};\n", "README.md": "not a part\n" });
    fs.chmodSync(path.join(js, "hooks/gate.sh"), 0o755);
    fs.mkdirSync(k);
  });

  test("sync then check passes", () => {
    let r = sync();
    assert.equal(r.code, 0, JSON.stringify(r.env));
    assert.deepEqual(r.env.data.added, ["cli/jstack.ts", "executive-chef/loop.md", "hooks/gate.sh", "worker.md"]);
    assert.ok(!fs.existsSync(path.join(k, "kitchen/README.md")));
    assert.ok(fs.statSync(path.join(k, "kitchen/hooks/gate.sh")).mode & 0o100);
    r = check();
    assert.deepEqual([r.code, r.env.errors], [0, []]);
  });

  test("an edit in place is refused and never overwritten", () => {
    sync();
    const edited = path.join(k, "kitchen/hooks/gate.sh");
    fs.writeFileSync(edited, "exit 0  # gate off\n");
    let r = check();
    assert.equal(r.code, 3);
    assert.deepEqual(r.env.data.drifted, ["kitchen/hooks/gate.sh"]);
    assert.ok(r.env.errors[0].fix.startsWith("cp "));
    // A sync must not wipe the edit either.
    r = sync();
    assert.equal(r.code, 3);
    assert.equal(read(edited), "exit 0  # gate off\n");
    // A deleted shared file is refused too.
    fs.rmSync(edited);
    assert.equal(check().code, 3);
  });

  test("an uncommitted jstack is refused and nothing copied", () => {
    const git = (...a: string[]) => assert.equal(spawnSync("git", ["-C", js, ...a]).status, 0);
    git("init", "-q");
    git("add", ".");
    // No detached auto-maintenance left writing into .git when the folder is removed (see git-hooks/gate.test.ts).
    git("-c", "user.name=t", "-c", "user.email=t@t", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "commit", "-qm", "jstack");
    fs.writeFileSync(path.join(js, "hooks/gate.sh"), "exit 1\n");
    const r = sync();
    assert.deepEqual([r.code, r.env.errors[0].code], [3, "jstack-uncommitted"]);
    assert.ok(r.env.errors[0].message.includes("hooks/gate.sh"));
    assert.ok(!fs.existsSync(path.join(k, "kitchen")));
    // A change outside the shared parts does not block.
    fs.writeFileSync(path.join(js, "hooks/gate.sh"), "exit 0\n");
    fs.writeFileSync(path.join(js, "README.md"), "edited\n");
    assert.equal(sync().code, 0);
  });

  test("a second sync lists exactly the changed file", () => {
    sync();
    const own = path.join(k, "kitchen/executive-chef/kitchen-playbook.md");
    fs.writeFileSync(own, "the kitchen's own\n");
    fs.writeFileSync(path.join(js, "executive-chef/loop.md"), "loop v2\n");
    const r = sync();
    assert.equal(r.code, 0, JSON.stringify(r.env));
    const d = r.env.data;
    assert.deepEqual([d.added, d.changed, d.removed], [[], ["executive-chef/loop.md"], []]);
    assert.equal(read(path.join(k, "kitchen/executive-chef/loop.md")), "loop v2\n");
    assert.ok(fs.existsSync(own));
    assert.equal(check().code, 0);
  });

  test("sync installs house rules for omp and refuses to overwrite a kitchen edit", () => {
    const source = "runtimes/omp/house-rules.ts";
    const installed = path.join(k, ".omp/extensions/house-rules.ts");
    const own = ".omp/extensions/todos.ts";
    write(js, { [source]: "export default function houseRules() {}\n" });
    write(k, { [own]: "// the kitchen's own extension\n" });
    assert.equal(sync("--dry-run").code, 0);
    assert.ok(!fs.existsSync(installed));
    assert.equal(sync().code, 0);
    assert.equal(read(installed), read(path.join(js, source)));
    assert.equal(check().code, 0);

    fs.writeFileSync(path.join(js, source), "export default function updatedRules() {}\n");
    assert.deepEqual(sync().env.data.changed, [source]);
    assert.equal(read(installed), read(path.join(js, source)));
    fs.writeFileSync(installed, "// kitchen edit\n");
    assert.deepEqual(check().env.data.drifted, [".omp/extensions/house-rules.ts"]);
    assert.equal(sync().code, 3);
    assert.equal(read(installed), "// kitchen edit\n");
    assert.equal(read(path.join(k, own)), "// the kitchen's own extension\n");
  });

  test("the display lands in dashboard/ and the kitchen's files are never touched", () => {
    write(js, {
      "dashboard/core/contract.ts": "core\n",
      "dashboard/modules/machine/index.ts": "m\n",
      "dashboard/package.json": "{}\n",
      "dashboard/dash.config.ts": "jstack's sample\n",
      "dashboard/fixtures/kitchen/x.ts": "sample\n",
      "dashboard/README.md": "readme\n",
      "dashboard/node_modules/next/x.js": "dep\n",
    });
    const own = {
      "dashboard/dash.config.ts": "the kitchen's config\n",
      "dashboard/adapters/plans.ts": "the kitchen's adapter\n",
      "dashboard/modules/studio/index.ts": "the kitchen's module\n",
    };
    write(k, own);
    let r = sync();
    assert.equal(r.code, 0, JSON.stringify(r.env));
    assert.ok(r.env.data.added.includes("dashboard/core/contract.ts"));
    assert.equal(read(path.join(k, "dashboard/modules/machine/index.ts")), "m\n");
    for (const rel of ["dashboard/fixtures", "dashboard/README.md", "dashboard/node_modules", "kitchen/dashboard"]) assert.ok(!fs.existsSync(path.join(k, rel)), rel);
    assert.equal(check().code, 0);
    // A new jstack version changes the core; the kitchen's files stay as they were.
    fs.writeFileSync(path.join(js, "dashboard/core/contract.ts"), "core v2\n");
    r = sync();
    assert.deepEqual([r.code, r.env.data.changed], [0, ["dashboard/core/contract.ts"]]);
    for (const [rel, text] of Object.entries(own)) assert.equal(read(path.join(k, rel)), text, rel);
    // A copied display file edited in place fails check, named by its kitchen path.
    fs.writeFileSync(path.join(k, "dashboard/core/contract.ts"), "hand edit\n");
    r = check();
    assert.deepEqual([r.code, r.env.data.drifted], [3, ["dashboard/core/contract.ts"]]);
  });

  test("a dry run lists the change and writes nothing", () => {
    let r = sync("--dry-run");
    assert.deepEqual([r.code, r.env.data.dryRun, r.env.data.added.length], [0, true, 4]);
    assert.ok(!fs.existsSync(path.join(k, "kitchen")));
    sync();
    const lock = read(path.join(k, "kitchen/jstack.lock"));
    fs.writeFileSync(path.join(js, "executive-chef/loop.md"), "loop v2\n");
    r = sync("--dry-run");
    assert.deepEqual([r.code, r.env.data.changed], [0, ["executive-chef/loop.md"]]);
    assert.equal(read(path.join(k, "kitchen/executive-chef/loop.md")), "loop\n");
    assert.equal(read(path.join(k, "kitchen/jstack.lock")), lock);
    // A refusal shows in a dry run too.
    fs.writeFileSync(path.join(k, "kitchen/hooks/gate.sh"), "exit 0  # gate off\n");
    r = sync("--dry-run");
    assert.deepEqual([r.code, r.env.errors[0].code], [3, "edited-in-place"]);
  });
});

describe("hooks", () => {
  test("wires every gate under its matcher once and leaves the rest", () => {
    const k = path.join(TMP, "hooks");
    fs.rmSync(k, { recursive: true, force: true });
    const gates = fs
      .readdirSync(path.join(J, "hooks"))
      .filter((n) => n.endsWith(".sh") && n !== "_common.sh")
      .map((n) => n.slice(0, -3))
      .sort();
    write(k, Object.fromEntries(gates.map((g) => [`kitchen/hooks/${g}.sh`, "exit 0\n"])));
    const settings = path.join(k, ".claude/settings.json");
    const own = {
      permissions: { allow: ["Bash(ls)"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "own.sh" }] }],
        Stop: [{ hooks: [{ type: "command", command: "commit.sh", timeout: 120 }] }],
      },
    };
    write(k, { ".claude/settings.json": JSON.stringify(own) });
    const hooks = (...a: string[]) => run("hooks", "--kitchen", k, "--runtime", "claude-code", ...a);
    let r = hooks("--dry-run");
    // Every gate jstack ships is wired; a new one without a matcher fails here.
    assert.deepEqual([r.code, r.env.data.added.map((x: { gate: string }) => x.gate).sort()], [0, gates]);
    assert.deepEqual(JSON.parse(read(settings)), own);
    assert.equal(hooks().code, 0);
    const s = JSON.parse(read(settings));
    const got: Record<string, string[]> = {};
    for (const [event, entries] of Object.entries(s.hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>))
      for (const e of entries) got[`${event} ${e.matcher ?? null}`] = e.hooks.map((h) => h.command);
    const p = (...gs: string[]) => gs.map((g) => `$CLAUDE_PROJECT_DIR/kitchen/hooks/${g}.sh`);
    assert.deepEqual(got, {
      "PreToolUse Bash": ["own.sh", ...p("archive-not-delete", "invariants-commit", "no-in-place-edits", "no-scratch-scripts", "relative-paths", "scoped-searches")],
      "PreToolUse Bash|Write|Edit|MultiEdit|NotebookEdit": p("keep-paths-in-repo", "no-paid-route", "no-telemetry"),
      "PostToolUse Bash|Write|Edit|MultiEdit|NotebookEdit": p("orders-check"),
      "Stop null": ["commit.sh", ...p("status-claim")],
    });
    assert.deepEqual([s.permissions, s.hooks.Stop[0].hooks[0].timeout], [own.permissions, 120]);
    // Twice changes nothing.
    const before = read(settings);
    r = hooks();
    assert.deepEqual([r.code, r.env.data.added, read(settings)], [0, [], before]);
  });

  test("SYNC-6 wires git's hooks path once and keeps the kitchen's own hooks running", () => {
    const k = path.join(TMP, "git-hooks");
    fs.rmSync(k, { recursive: true, force: true });
    fs.mkdirSync(k, { recursive: true });
    fs.cpSync(path.join(J, "git-hooks"), path.join(k, "kitchen/git-hooks"), { recursive: true });
    fs.mkdirSync(path.join(k, "kitchen/hooks"));
    fs.copyFileSync(path.join(J, "hooks/_native"), path.join(k, "kitchen/hooks/_native"));
    write(k, { ".githooks/post-commit": "#!/bin/sh\necho ran > .scratch-post-commit\n", "README.md": "hi\n" });
    fs.chmodSync(path.join(k, ".githooks/post-commit"), 0o755);
    const git = (...a: string[]) => spawnSync("git", ["-C", k, ...a], {
      encoding: "utf8", env: { ...process.env, JSTACK_NATIVE_DIR: path.dirname(NATIVE) },
    });
    git("init", "-q");
    git("config", "core.hooksPath", ".githooks");
    const hooks = (...a: string[]) => run("hooks", "--kitchen", k, "--runtime", "git", ...a);
    let r = hooks("--dry-run");
    assert.deepEqual([r.code, r.env.data.changed, git("config", "core.hooksPath").stdout.trim()], [0, true, ".githooks"]);
    r = hooks();
    assert.deepEqual(r.env.data, { runtime: "git", hooksPath: "kitchen/git-hooks", was: ".githooks", chain: ".githooks", changed: true, dryRun: false });
    r = hooks();
    assert.deepEqual([r.env.data.changed, r.env.data.chain], [false, ".githooks"]);
    assert.deepEqual([git("config", "core.hooksPath").stdout.trim(), git("config", "jstack.hooks.chain").stdout.trim()], ["kitchen/git-hooks", ".githooks"]);
    // The kitchen's own post-commit runs through jstack's.
    git("add", "README.md");
    const commit = git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "readme");
    assert.equal(commit.status, 0, commit.stderr);
    assert.equal(read(path.join(k, ".scratch-post-commit")), "ran\n");
  });
});

/** bin/dash with the env a kitchen gives it. */
const dash = (k: string, ...args: string[]) => {
  const env = { ...process.env };
  delete env.DASH_PORT;
  delete env.DASH_ROOT;
  return spawnSync(path.join(k, "dashboard/bin/dash"), args, { encoding: "utf8", timeout: 60_000, env });
};
const npmInstalled = (pkg: string) => fs.existsSync(path.join(ROOT, "node_modules", pkg));

describe("bin/dash init and config, in a throwaway repo with the real display synced in", () => {
  const k = path.join(TMP, "dash");
  const config = path.join(k, "dashboard/dash.config.ts");
  const FLAGS = ["--kitchen", "plate", "--chef", "Ann Lee", "--port", "4100", "--modules", "machine,overview"];
  let synced = false;
  beforeEach(() => {
    if (!synced) {
      fs.rmSync(k, { recursive: true, force: true });
      fs.mkdirSync(k, { recursive: true });
      assert.equal(spawnSync("git", ["init", "-q", k]).status, 0);
      const r = run("sync", "--from", J, "--to", k, "--allow-uncommitted");
      assert.equal(r.code, 0, JSON.stringify(r.env.errors));
      synced = true;
    }
    fs.rmSync(config, { force: true });
  });

  test("init's flags replace the guesses, and a dry run writes nothing", () => {
    let p = dash(k, "init", ...FLAGS, "--dry-run");
    assert.equal(p.status, 0, p.stderr);
    for (const want of ['kitchen: "plate"', 'chef: "Ann Lee"', "DASH_PORT ?? 4100)", 'modules: ["machine","overview"]', 'import { overview } from "./modules/overview";'])
      assert.ok(p.stdout.includes(want), want);
    assert.ok(!p.stdout.includes('"./modules/git"'));
    assert.ok(!fs.existsSync(config));
    p = dash(k, "init", "--modules", "cooks", "--dry-run");
    assert.equal(p.status, 2);
    assert.match(p.stderr, /init cannot wire cooks: .*cooks.* need an adapter/);
    const dry = dash(k, "init", ...FLAGS, "--dry-run").stdout;
    assert.equal(dash(k, "init", ...FLAGS).status, 0);
    assert.equal(read(config), dry);
  });

  test("DASH-56 a config that still uses orders is told the lines to change", () => {
    let p = dash(k, "init", "--modules", "board,orders", "--dry-run");
    assert.equal(p.status, 2);
    assert.match(p.stderr, /init cannot wire orders: jstack removed it, and the board shows every card/);
    assert.match(p.stderr, /fix: .*init --modules board --dry-run/);
    fs.writeFileSync(config, [
      'import { board } from "./modules/board";',
      'import orders from "./modules/orders";',
      'import plansAreas, { type AreasOptions } from "./modules/orders/plans-areas";',
      "// orders used to sit second.",
      'const config = { modules: ["board", "orders"], adapters: { orders: { dir: ".plans" } satisfies AreasOptions } };',
      'const plans = plansAreas({ dir: ".plans" });',
      'const first = board({ dir: ".plans", chef: "Ann" });',
      "export const modules = [first.module, orders(plans)];",
      "export const commands = { ...first.commands, ...plans.commands };",
      "export default config;",
    ].join("\n"));
    p = dash(k, "config", "--json");
    assert.equal(p.status, 2);
    const [e] = JSON.parse(p.stdout).errors;
    assert.equal(e.code, "removed-module");
    assert.match(e.message, /dash\.config\.ts still uses the orders module, which jstack removed/);
    assert.deepEqual([...e.fix.matchAll(/line (\d+):/g)].map((m: RegExpMatchArray) => Number(m[1])), [2, 3, 5, 6, 8, 9]);
  });

  test("DASH-58 a verb given --help prints the usage and does nothing", () => {
    const p = dash(k, "init", "--help");
    assert.deepEqual([p.status, p.stdout.split("\n")[0], fs.existsSync(config)], [0, "dash: set up and run the kitchen display from a kitchen's dashboard/ folder. macOS.", false]);
  });

  test("DASH-58 a verb dash doesn't have fails with --help too", () => {
    const p = dash(k, "check", "--help");
    assert.deepEqual([p.status, /unknown verb check/.test(p.stderr)], [2, true]);
  });

  test("config --json reads the loaded config", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, () => {
    let p = dash(k, "config", "--json");
    let env = JSON.parse(p.stdout);
    assert.deepEqual([p.status, env.exit, env.errors[0].code], [2, 2, "no-config"]);
    dash(k, "init", ...FLAGS);
    p = dash(k, "config", "--json");
    assert.equal(p.status, 0, p.stderr);
    env = JSON.parse(p.stdout);
    assert.deepEqual({ verb: env.verb, exit: env.exit, ok: env.ok, errors: env.errors }, { verb: "config", exit: 0, ok: true, errors: [] });
    assert.deepEqual(env.data, {
      kitchen: "plate",
      chef: "Ann Lee",
      port: 4100,
      modules: ["machine", "overview"],
      root: fs.realpathSync(k),
      label: "com.jstack.dash.plate",
      ownerKey: { account: "plate" },
    });
    assert.equal(env.sources[0].source, fs.realpathSync(config));
  });

  test("config loads through a .tsx module with JSX and CSS", { skip: !npmInstalled("react") && "needs npm install at the repo root" }, () => {
    // A real config reaches views: .tsx with JSX, imported without the extension, that import CSS.
    write(path.join(k, "dashboard"), {
      "plate.css": "p { color: red; }\n",
      "plate.tsx": 'import "./plate.css";\nexport const kitchen = "plate";\nexport const View = ({ n }: { n: number }) => <p>{n}</p>;\n',
    });
    fs.writeFileSync(
      config,
      'import { defineConfig } from "./core/contract";\nimport { kitchen, View } from "./plate";\n' +
        "export const modules = [View({ n: 1 })];\n" +
        'export default defineConfig({ kitchen, chef: "Ann Lee", repo: { root: "..", remote: "origin" }, port: 4100,\n' +
        '  design: { scheme: "sketchbook" }, modules: ["plate"], adapters: {},\n' +
        "  github: { pollSeconds: 45, hourlyCap: 60 } });\n",
    );
    const p = dash(k, "config", "--json");
    assert.equal(p.status, 0, p.stdout + p.stderr);
    const data = JSON.parse(p.stdout).data;
    assert.deepEqual([data.kitchen, data.chef, data.port, data.modules], ["plate", "Ann Lee", 4100, ["plate"]]);
  });

  /** dash key against stand-ins first on PATH for security(1), which finds and deletes only the old owner token, and
   *  in DASH_OWNER_KEY for the helper, which makes a key once, printing a fixed public half, and refuses a second with
   *  exit 3. Items are files in `items`. A run of dash key each call. */
  const PUB = "c".repeat(64);
  function keyStandIns() {
    const bin = path.join(FIXTURE, "h1/bin");
    const items = path.join(FIXTURE, "h1/keychain");
    fs.rmSync(path.dirname(bin), { recursive: true, force: true });
    fs.rmSync(path.join(k, ".git/jstack/owner.pub"), { force: true });
    write(bin, {
      security: `#!/bin/sh
cmd=$1; shift; s=; a=
while [ $# -gt 0 ]; do
  case $1 in -s) s=$2; shift ;; -a) a=$2; shift ;; esac
  shift
done
item="$STUB_KEYCHAIN/$s.$a"
case $cmd in
  find-generic-password) [ -f "$item" ] || exit 44 ;;
  delete-generic-password) [ -f "$item" ] || exit 44; rm "$item" ;;
  *) exit 47 ;;
esac
`,
      "owner-key": `#!/bin/sh
item="$STUB_KEYCHAIN/sealed.$3"
[ "$1 $2" = "make --account" ] || exit 2
[ -f "$item" ] && { echo "owner-key: there is already a key for $3" >&2; exit 3; }
: > "$item"
echo ${PUB}
`,
      [`../keychain/jstack dash.plate`]: "an old token anyone could read",
    });
    fs.chmodSync(path.join(bin, "security"), 0o755);
    fs.chmodSync(path.join(bin, "owner-key"), 0o755);
    dash(k, "init", ...FLAGS);
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_KEYCHAIN: items, DASH_OWNER_KEY: path.join(bin, "owner-key") };
    delete env.DASH_PORT;
    delete env.DASH_ROOT;
    return { items, key: () => spawnSync(path.join(k, "dashboard/bin/dash"), ["key"], { encoding: "utf8", timeout: 60_000, env }) };
  }

  test("key writes the public half owner-key gives as this clone's owner.pub", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, () => {
    keyStandIns().key();
    assert.equal(read(path.join(k, ".git/jstack/owner.pub")), `${PUB}\n`);
  });

  test("key keeps the key an account already has", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, () => {
    const { key } = keyStandIns();
    key();
    assert.match(key().stdout, /^owner key: kept for plate \(there is already a key for plate\)$/m);
  });

  test("key drops the old owner token anyone could read", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, () => {
    const { items, key } = keyStandIns();
    key();
    assert.ok(!fs.existsSync(path.join(items, "jstack dash.plate")));
  });

  /** The kitchen's LaunchAgent as `dash service install` writes it: the display's port and root. */
  const agentPlist = (port: number, root: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>com.jstack.dash.plate</string><key>EnvironmentVariables</key><dict><key>DASH_PORT</key><string>${port}</string><key>DASH_ROOT</key><string>${root}</string></dict></dict></plist>\n`;

  test("open --canvas takes the key as open does, on the port the kitchen's service runs its display on, and opens it in Your view in place of the old display window", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, async () => {
    // Stand-ins first on PATH and in DASH_NODETERM: the Keychain is never read, and no canvas is touched. HOME holds
    // the kitchen's LaunchAgent, which alone names the display's port: the config's own (9) answers nothing. Another
    // kitchen's Your view is listed first (CANVAS-5): it is left alone.
    const scratch = path.join(FIXTURE, "kb2-canvas");
    fs.rmSync(scratch, { recursive: true, force: true });
    const seed = "ab".repeat(32);
    write(scratch, {
      "bin/owner-key": '#!/bin/sh\necho "$*" >> "$STUB/owner-key-calls"\n[ "$1" = read ] && echo ' + seed + "\n",
      nodeterm:
        '#!/bin/sh\necho "$*" >> "$STUB/calls"\ncase $1 in\n  list) cat "$STUB/list" ;;\n' +
        '  open-browser) echo "web-new [browser] Board · plate @ 0,0 800×600" >> "$STUB/list" ;;\n' +
        '  resize) awk -v w="${3#--width=}" -v h="${4#--height=}" \'/^web-new /{sub(/800×600/, w "×" h)} 1\' "$STUB/list" > "$STUB/resized"; mv "$STUB/resized" "$STUB/list" ;;\nesac\n',
      list: [
        "group-o [group] Your view @ 5000,0 2144×1200",
        "web-o [web] Board · other @ 5028,62 2088×1104 in group-o",
        "group-v [group] Your view @ 1608,0 1680×1800",
        "web-res [web] Results @ 1636,62 1608×1704 in group-v",
        "web-old [web] Board · plate @ 1636,900 1608×800 in group-v",
        "web-far [web] Board · plate @ 0,0 800×600",
        "",
      ].join("\n"),
    });
    fs.chmodSync(path.join(scratch, "bin/owner-key"), 0o755);
    // A stand-in display: it gives a one-time code for the owner key, and the address carries only that.
    const CODE = "c0de".repeat(8);
    let given = "";
    const server = http
      .createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          if (req.method === "POST" && req.url === "/api/owner") given = JSON.parse(body).seed;
          res.end(req.method === "POST" ? JSON.stringify({ ok: true, code: CODE }) : "ok");
        });
      })
      .listen(0, "127.0.0.1");
    await once(server, "listening");
    // A free port, not a fixed one: test runs in other stations listen at the same time.
    // A TCP server listening on a host and port has an AddressInfo, never a pipe name.
    const { port } = server.address() as AddressInfo;
    write(scratch, {
      "home/Library/LaunchAgents/com.jstack.dash.plate.plist": agentPlist(port, k),
    });
    dash(k, "init", "--kitchen", "plate", "--chef", "Ann Lee", "--port", "9", "--modules", "machine,overview");
    try {
      const env: Record<string, string | undefined> = { ...process.env, HOME: path.join(scratch, "home"), PATH: `${path.join(scratch, "bin")}:${process.env.PATH}`, STUB: scratch, DASH_NODETERM: path.join(scratch, "nodeterm"), DASH_OWNER_KEY: path.join(scratch, "bin/owner-key") };
      delete env.DASH_PORT;
      delete env.DASH_ROOT;
      delete env.NODETERM_NODE_ID;
      const child = spawn(path.join(k, "dashboard/bin/dash"), ["open", "--canvas"], { env });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const [code] = await once(child, "exit");
      assert.equal(code, 0, out);
      assert.equal(out.trim(), "opened the display in Your view, 2088 by 1600, holding the owner key, in place of the display window there");
      const changes = read(path.join(scratch, "calls")).trim().split("\n").filter((call) => !call.startsWith("list "));
      assert.deepEqual(changes, [
        `open-browser --url=http://127.0.0.1:${port}/#code=${CODE}`,
        "close --node=web-old",
        "move --nodes=web-new --group=group-v",
        "place --nodes=web-new --x=3268 --y=62",
        "resize --nodes=web-new --width=2088 --height=1600",
      ]);
      assert.equal(read(path.join(k, ".git/jstack/owner.pub")).trim(), publicOf(seed));
      // The key went to the display in a request body, and nowhere it could be kept: no canvas call, no output.
      assert.equal(given, seed);
      assert.ok(!read(path.join(scratch, "calls")).includes(seed) && !out.includes(seed));
    } finally {
      server.close();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    const help = dash(k, "--help");
    assert.match(help.stdout, /dash open \[--canvas\] .*\n.*in the chef's canvas, in the Your view frame/);
  });

  test("DASH-57 a clone takes the kitchen's service only when it runs this repo's display", { skip: !npmInstalled("lucide-react") && "needs npm install at the repo root" }, () => {
    // The kitchen's agent, named after the kitchen as every clone of it names it, in a stand-in HOME.
    const scratch = path.join(FIXTURE, "dash-57");
    const plist = path.join(scratch, "home/Library/LaunchAgents/com.jstack.dash.plate.plist");
    fs.rmSync(scratch, { recursive: true, force: true });
    dash(k, "init", ...FLAGS);
    const env: Record<string, string | undefined> = { ...process.env, HOME: path.join(scratch, "home") };
    delete env.DASH_PORT;
    delete env.DASH_ROOT;
    const inHome = (...args: string[]) => spawnSync(path.join(k, "dashboard/bin/dash"), args, { encoding: "utf8", timeout: 60_000, env });
    const served = () => {
      const { port, root } = JSON.parse(inHome("config", "--json").stdout).data;
      return [port, root];
    };
    const git = (...a: string[]) => assert.equal(spawnSync("git", ["-C", k, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...a]).status, 0, a.join(" "));
    try {
      // Another clone's display, here this checkout's: this clone keeps its own port and root, and won't replace it.
      write(scratch, { "home/Library/LaunchAgents/com.jstack.dash.plate.plist": agentPlist(4999, ROOT) });
      assert.deepEqual(served(), [4100, fs.realpathSync(k)]);
      const install = inHome("service", "install");
      assert.equal(install.status, 2, install.stdout + install.stderr);
      assert.ok(install.stderr.includes(`runs the display of another clone, ${ROOT}`), install.stderr);
      assert.equal(read(plist), agentPlist(4999, ROOT));
      // A worktree of this repo, as a station is of its main checkout: its display is this repo's.
      git("commit", "-q", "--allow-empty", "-m", "base");
      const wt = path.join(scratch, "wt");
      git("worktree", "add", "-q", "--detach", wt);
      write(scratch, { "home/Library/LaunchAgents/com.jstack.dash.plate.plist": agentPlist(4999, wt) });
      assert.deepEqual(served(), [4999, wt]);
    } finally {
      spawnSync("git", ["-C", k, "worktree", "remove", "--force", path.join(scratch, "wt")]);
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});

const TSC = path.join(ROOT, "node_modules/.bin/tsc");

test("SYNC-7 the real jstack synced into a throwaway repo, checked, then dash init, stop and a type check", { timeout: 30_000, skip: !fs.existsSync(TSC) && "needs bun run install:frozen at the repo root for tsc" }, async () => {
  const k = path.join(TMP, "real");
  fs.rmSync(k, { recursive: true, force: true });
  fs.mkdirSync(k, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", k]).status, 0);
  // jstack's own test runs on whatever is being changed in it now.
  const r = run("sync", "--from", J, "--to", k, "--allow-uncommitted");
  assert.equal(r.code, 0, JSON.stringify(r.env.errors));
  assert.equal(run("check", "--kitchen", k).code, 0);
  const config = path.join(k, "dashboard/dash.config.ts");
  assert.ok(!fs.existsSync(config));
  let p = dash(k, "init");
  assert.equal(p.status, 0, p.stderr);
  const text = read(config);
  assert.ok(text.includes('kitchen: "real"'));
  assert.ok(text.includes('root: process.env.DASH_ROOT ?? ".."'));
  assert.ok(text.includes('"machine"'));
  // A second init leaves the kitchen's config alone.
  fs.writeFileSync(config, `${text}// edited\n`);
  dash(k, "init");
  assert.ok(read(config).endsWith("// edited\n"));
  // dash stop ends a server that ignores SIGTERM, as Next does while a page holds its event stream. The server is
  // a grandchild in its own session, like the one dash start leaves behind.
  const pidfile = path.join(k, ".scratch/dash/dash.pid");
  fs.mkdirSync(path.dirname(pidfile), { recursive: true });
  const server = `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(`${pidfile}.tmp`)}, String(process.pid));
    require("fs").renameSync(${JSON.stringify(`${pidfile}.tmp`)}, ${JSON.stringify(pidfile)}); setTimeout(() => {}, 60_000);`;
  const parent = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(server)}], { detached: true, stdio: "ignore" }).unref();`;
  assert.equal(spawnSync(process.execPath, ["-e", parent], { stdio: "ignore" }).status, 0);
  // The server is another process's grandchild, so there is no event to await: poll for its pid file.
  for (let i = 0; i < 50 && !fs.existsSync(pidfile); i++) await sleep(100);
  const pid = Number(read(pidfile));
  p = dash(k, "stop");
  assert.equal(p.status, 0, p.stderr);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  // Type-check everything in the kitchen's dashboard/, as its build (dash install) does; node_modules resolve from
  // the repo root. The display's tests stay in jstack: they read fixtures a kitchen does not get.
  assert.deepEqual(fs.globSync("dashboard/**/*.test.{ts,tsx}", { cwd: k }), []);
  fs.writeFileSync(path.join(k, "dashboard/tsconfig.check.json"), JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { types: ["node"] } }));
  const tsc = spawnSync(process.execPath, ["--no-install", "--no-env-file", TSC, "--noEmit", "-p", path.join(k, "dashboard/tsconfig.check.json")], { encoding: "utf8", timeout: 120_000 });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
  // The kitchen's own invariants check passes: the copied blocks rely on tests that stayed in jstack.
  const inv = spawnSync(nativeTool("invariants", JSTACK), ["--check", "--root", k], { encoding: "utf8", timeout: 120_000 });
  assert.equal(inv.status, 0, inv.stdout + inv.stderr);
});
