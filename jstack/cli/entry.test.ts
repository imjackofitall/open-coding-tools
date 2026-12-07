// The CLI's installed launcher is the login account's, read from its user record: a throwaway HOME holding a launcher
// never supplies it. The login account is a stand-in (dashboard/core/account.testkit.ts), so the test never reads the
// real one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const MODULE = fileURLToPath(new URL("entry.ts", import.meta.url));
const ACCOUNT = fileURLToPath(new URL("../dashboard/core/account.testkit.ts", import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "entry-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("DEST-1 the CLI's installed launcher is the login account's, whatever HOME says", () => {
  const account = path.join(tmp, "account");
  const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "--preload", ACCOUNT, "-e",
    "const m = await import(process.argv[1]); console.log(m.managedJstack())", MODULE],
    { env: { HOME: path.join(tmp, "home"), JSTACK_ACCOUNT_STAND_IN: account, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), path.join(account, "Library/Application Support/jstack/bin/jstack"));
});
