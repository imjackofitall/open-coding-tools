// Test 4, the fence: a full run in a temp kitchen, with HOME and the npm cache in temp dirs and the service on,
// changes files only under the kitchen, $HOME/Library/LaunchAgents/ and the npm cache. It runs a real npm install
// and next build, so it's on demand: PREP_FENCE=1 npm test. security, owner-key and launchctl are stubs on the PATH,
// so the chef's key and launchd are never touched.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, gitState, kitchen, REPO, scripted, tmp, tree } from "./helpers.js";

const on = Boolean(process.env.PREP_FENCE) && process.platform === "darwin";

test("a full run writes only the kitchen, the LaunchAgent and the npm cache", { skip: !on && "on demand, macOS: PREP_FENCE=1", timeout: 900_000 }, async () => {
  const { parent, oct } = checkout(undefined, { approved: true });
  const { Run } = await import(path.join(oct, "jstack/prep/src/flow.js"));
  // dash install copies the design files from the checkout the lock names.
  const tar = execFileSync("git", ["-C", REPO, "archive", "HEAD", "packages/design"], { maxBuffer: 1 << 28 });
  execFileSync("tar", ["-x", "-C", oct], { input: tar });
  execFileSync("git", ["-C", oct, "add", "-A"]);
  execFileSync("git", ["-C", oct, "commit", "-q", "--no-verify", "-m", "design"]);
  const home = tmp("prep-home-");
  const bin = path.join(home, "stub-bin");
  fs.mkdirSync(bin);
  // The sealed key is this file; security finds no old owner token.
  const keys = path.join(parent, "keychain");
  fs.writeFileSync(path.join(bin, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "owner-key"), `#!/bin/sh
case "$1" in
  has) [ -f "${keys}" ] ;;
  make) [ -f "${keys}" ] && exit 3; : > "${keys}"; echo ${"ab".repeat(32)} ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "launchctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  Object.assign(process.env, { HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: path.join(home, ".npm") });

  const dir = kitchen(parent, "fence");
  const before = { parent: fs.readdirSync(parent).sort(), home: tree(home), oct: gitState(oct) };
  const { events, seen } = scripted({ login: true });
  const r = new Run({}, events, { oct, cwd: dir });
  const exit = await r.go();
  try {
    assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
    assert.ok(seen.some((e) => e.type === "result" && e.cmd === "dashboard/bin/dash status" && e.exit === 0));
    assert.deepEqual(fs.readdirSync(parent).sort(), [...before.parent, "keychain"].sort());
    assert.equal(gitState(oct), before.oct);
    const home2 = tree(home);
    const changed = Object.keys({ ...before.home, ...home2 }).filter((p) => before.home[p] !== home2[p]);
    const outside = changed.filter((p) => !p.startsWith(`Library${path.sep}LaunchAgents${path.sep}`) && !p.startsWith(`.npm${path.sep}`));
    assert.deepEqual(outside, []);
    assert.ok(changed.some((p) => p.endsWith(".plist")));
  } finally {
    execFileSync(path.join(dir, "dashboard/bin/dash"), ["stop"], { cwd: dir, stdio: "ignore" });
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
