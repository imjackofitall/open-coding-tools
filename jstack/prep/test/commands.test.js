// Prep uses the documented operations with the same pinned Bun options.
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
    // The git gates: the docs' hooks line with git as the runtime.
    const git = (argv) => bare(argv).replace("--runtime git", "--runtime claude-code");
    assert.ok(blocks.has(git(c.gitHooks)), `gitHooks: ${bare(c.gitHooks)}`);
    assert.deepEqual(c.gitHooks.slice(-3), ["--runtime", "git", "--json"]);
    assert.deepEqual(c.gitHooksDry.slice(-4), ["--runtime", "git", "--dry-run", "--json"]);
    // dash config --json, dash status and dash service remove are in the docs' prose, not a code block.
    assert.deepEqual(c.config, ["dashboard/bin/dash", "config", "--json"]);
    assert.deepEqual(c.status, ["dashboard/bin/dash", "status"]);
    assert.deepEqual(c.init.slice(2), ["--kitchen", card.name, "--chef", card.chef, "--port", String(card.port), "--modules", card.modules]);
  });
}

/** The commands with jstack's own owner-key lookup, not the stand-in helpers.js names for every other test. */
function withRealHelper(read) {
  const standIn = process.env.DASH_OWNER_KEY;
  delete process.env.DASH_OWNER_KEY;
  try {
    return read(commands({ j: "../open-coding-tools/jstack", card: { name: "plate" } }));
  } finally {
    process.env.DASH_OWNER_KEY = standIn;
  }
}
const HELPER = "/Library/Application Support/jstack/bin/owner-key";

test("prep finds the owner key with the account's helper, which asks nobody", () => {
  const [helper, ...args] = withRealHelper((c) => c.keychain);
  assert.deepEqual([helper.endsWith(HELPER), args], [true, ["has", "--account", "plate"]]);
});

test("prep's undo removes the owner key it made with the account's helper", () => {
  const [helper, ...args] = withRealHelper((c) => c.keychainDelete);
  assert.deepEqual([helper.endsWith(HELPER), args], [true, ["remove", "--account", "plate"]]);
});

test("the ignore lines: both, or only the one the repo lacks", () => {
  assert.equal(ignoreLine(false).show, "printf '.scratch/\\n*.md.lock\\n' >> .gitignore");
  assert.equal(ignoreLine(true, { scratch: false, locks: true }).show, "printf '\\n*.md.lock\\n' >> .gitignore");
  assert.deepEqual(ignoreLine(false, { scratch: true, locks: false }).lines, [".scratch/"]);
});

test("the gate smoke test runs the archive-not-delete hook", () => {
  assert.deepEqual(commands({ j: "x" }).smoke, ["bash", "kitchen/hooks/archive-not-delete.sh"]);
});
