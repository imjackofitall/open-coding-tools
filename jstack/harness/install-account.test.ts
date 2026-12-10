// install-account.sh against a stand-in login account, never the real one: the account's jstack folder, its bin/ and
// its grants/ end up the owner's alone, as the Git gate requires of an installation it will run. The installer reads
// the account from its user record, so a wrapper Bun preloads the stand-in account (dashboard/core/account.testkit.ts)
// into the installer's own Bun calls; HOME names a decoy that must stay untouched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("go/install-account.sh", import.meta.url));
const ACCOUNT = fileURLToPath(new URL("../dashboard/core/account.testkit.ts", import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "install-account-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A stand-in launcher: the installer only copies it.
const launcher = path.join(tmp, "jstack");
fs.writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
// The Bun the installer runs: the real one, with the stand-in account preloaded whenever the test names one.
const bun = path.join(tmp, "bun");
fs.writeFileSync(bun, `#!/bin/sh\n[ -n "$JSTACK_ACCOUNT_STAND_IN" ] && exec ${JSON.stringify(process.execPath)} --preload ${JSON.stringify(ACCOUNT)} "$@"\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
const mode = (p: string) => fs.statSync(p).mode & 0o777;
const decoy = path.join(tmp, "decoy");
fs.mkdirSync(decoy);

// Each install compiles owner-key, which takes about half a minute with a cold compiler.
function install(home: string) {
  const r = spawnSync("bash", [SCRIPT, launcher, bun], { env: { HOME: decoy, JSTACK_ACCOUNT_STAND_IN: home, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 180_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return path.join(home, "Library/Application Support/jstack");
}

test("the installer makes the account's jstack folder, bin/ and grants/ the owner's alone, and installs the launcher", { timeout: 360_000 }, () => {
  const account = install(path.join(tmp, "fresh"));
  assert.deepEqual([account, `${account}/bin`, `${account}/grants`].map(mode), [0o700, 0o700, 0o700]);
  assert.deepEqual(fs.readdirSync(`${account}/bin`).sort(), ["bun", "jstack", "jstack-project-read.js", "owner-key"]);
  assert.equal(fs.readFileSync(`${account}/bin/jstack`, "utf8"), fs.readFileSync(launcher, "utf8"));
  // The gate reads the protected destinations of an installation, and refuses one it cannot read: a new one has none.
  assert.deepEqual(JSON.parse(fs.readFileSync(`${account}/managed-destinations.json`, "utf8")), { version: 1, destinations: [] });
  assert.equal(mode(`${account}/managed-destinations.json`), 0o600);
  // Installing again keeps the list as it is.
  const before = fs.statSync(`${account}/managed-destinations.json`).mtimeMs;
  install(path.join(tmp, "fresh"));
  assert.equal(fs.statSync(`${account}/managed-destinations.json`).mtimeMs, before);
});

test("the installer takes back a folder another user could read or change, keeping the grants", { timeout: 180_000 }, () => {
  const home = path.join(tmp, "loose");
  const loose = path.join(home, "Library/Application Support/jstack");
  fs.mkdirSync(path.join(loose, "grants"), { recursive: true, mode: 0o755 });
  fs.chmodSync(loose, 0o755);
  fs.writeFileSync(path.join(loose, "grants/kept"), "a grant\n");
  install(home);
  assert.deepEqual([loose, `${loose}/bin`, `${loose}/grants`].map(mode), [0o700, 0o700, 0o700]);
  assert.equal(fs.readFileSync(path.join(loose, "grants/kept"), "utf8"), "a grant\n");
});

test("DEST-1 the installer installs into the login account's folder, whatever HOME says", { timeout: 180_000 }, () => {
  const account = install(path.join(tmp, "account"));
  assert.ok(fs.existsSync(`${account}/bin/jstack`));
  // Bun keeps its own cache under HOME; no installation lands there.
  assert.equal(fs.existsSync(path.join(decoy, "Library/Application Support/jstack")), false);
});

/** owner-key as one install built it, shared by the tests of the build. */
let built: string | undefined;
const ownerKey = () => (built ??= path.join(install(path.join(tmp, "built")), "bin/owner-key"));

test("the installer signs owner-key with the hardened runtime, so no other code loads into it", { timeout: 180_000 }, () => {
  assert.match(spawnSync("codesign", ["-dv", ownerKey()], { encoding: "utf8" }).stderr, /Identifier=dev\.opencodingtools\.owner-key\n[\s\S]*flags=0x\w+\([^)]*runtime\)/);
});

test("the installed owner-key runs, answering a bad command with its usage", { timeout: 180_000 }, () => {
  const result = spawnSync(ownerKey(), ["read"], { encoding: "utf8" });
  assert.equal(result.status, 2, result.error?.message ?? result.signal ?? result.stderr);
  assert.match(result.stderr, /^owner-key: usage: owner-key /);
});
