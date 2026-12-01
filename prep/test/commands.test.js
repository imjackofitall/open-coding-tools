// Test 1: every command the step table builds is one in adopting.md's or dashboard.md's code blocks, plus only
// --json and the asks' flags. A docs change that moves a command fails here until prep follows.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { shq } from "../src/run.js";
import { commands, ignoreLine } from "../src/steps.js";
import { REPO } from "./helpers.js";

const docs = ["adopting.md", "dashboard.md"].map((f) => fs.readFileSync(path.join(REPO, "docs", "jstack", f), "utf8"));
const blocks = new Set(
  docs.flatMap((md) => [...md.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n").map((l) => l.trim()).filter(Boolean))),
);
const prose = docs.join("\n");

/** argv less --json, --dry-run and the asks' flags with their values. */
function bare(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json" || argv[i] === "--dry-run") continue;
    if (["--kitchen", "--chef", "--port", "--modules"].includes(argv[i]) && argv[0].endsWith("/dash")) {
      i++;
      continue;
    }
    out.push(argv[i]);
  }
  return shq(out);
}

const cards = [
  { name: "makersketch", chef: "Ben", port: 3333, modules: "overview,git,machine" },
  { name: "plate two", chef: "the chef", port: 3340, modules: "overview" },
];

for (const card of cards) {
  test(`each command is the docs' (${card.name})`, () => {
    const c = commands({ j: "../open-coding-tools/jstack", card, version: "sha256:1a2b3c4d5e6f" });
    const docsOnes = ["sync", "syncDry", "check", "hooks", "hooksDry", "init", "initDry", "install", "start", "stop", "serviceInstall"];
    for (const k of docsOnes) assert.ok(blocks.has(bare(c[k])), `${k}: ${bare(c[k])} is in no code block of adopting.md or dashboard.md`);
    // The Keychain probe reads only the exit code, never the key: no -w.
    assert.deepEqual(c.keychain, ["security", "find-generic-password", "-s", "jstack dash owner", "-a", card.name]);
    assert.deepEqual(c.keychainDelete, ["security", "delete-generic-password", "-s", "jstack dash owner", "-a", card.name]);
    // The git gates: the docs' hooks line with git as the runtime.
    const git = (argv) => bare(argv).replace("--runtime git", "--runtime claude-code");
    assert.ok(blocks.has(git(c.gitHooks)), `gitHooks: ${bare(c.gitHooks)}`);
    assert.deepEqual(c.gitHooks.slice(-3), ["--runtime", "git", "--json"]);
    assert.deepEqual(c.gitHooksDry.slice(-4), ["--runtime", "git", "--dry-run", "--json"]);
    // dash config --json, dash status and dash service remove are in the docs' prose, not a code block.
    assert.ok(prose.includes(`\`${shq(c.serviceRemove)}\` takes it out again`));
    assert.deepEqual(c.config, ["dashboard/bin/dash", "config", "--json"]);
    assert.deepEqual(c.status, ["dashboard/bin/dash", "status"]);
    assert.ok(prose.includes("dashboard/bin/dash config") && prose.includes("`--json`"));
    assert.ok(prose.includes("`dash status` says whether it runs and answers (exit 0)"));
    assert.deepEqual(c.init.slice(2), ["--kitchen", card.name, "--chef", card.chef, "--port", String(card.port), "--modules", card.modules]);
  });
}

test("the ignore lines: both, or only the one the repo lacks", () => {
  assert.equal(ignoreLine(false).show, "printf '.scratch/\\n*.md.lock\\n' >> .gitignore");
  assert.equal(ignoreLine(true, { scratch: false, locks: true }).show, "printf '\\n*.md.lock\\n' >> .gitignore");
  assert.deepEqual(ignoreLine(false, { scratch: true, locks: false }).lines, [".scratch/"]);
});

test("the gate smoke test is the payload jstack's own test refuses", () => {
  const t = fs.readFileSync(path.join(REPO, "jstack", "hooks", "test", "archive-not-delete.test.sh"), "utf8");
  assert.match(t, /check 2 Bash 'git clean -fdx'/);
  assert.deepEqual(commands({ j: "x" }).smoke, ["bash", "kitchen/hooks/archive-not-delete.sh"]);
});
