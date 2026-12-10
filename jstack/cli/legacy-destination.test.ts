// The destination check's installation is the login account's, never one a caller names with HOME. The test makes an
// installation under a throwaway HOME that protects a throwaway checkout, then checks that checkout under that HOME,
// with a stand-in login account (dashboard/core/account.testkit.ts) that has no installation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { managedDestinationStatus, provisionManagedDestinations } from "./legacy-destination.ts";

const MODULE = fileURLToPath(new URL("legacy-destination.ts", import.meta.url));
const ACCOUNT = fileURLToPath(new URL("../dashboard/core/account.testkit.ts", import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "legacy-destination-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("DEST-1 a HOME of the caller's choosing never supplies the destinations a landing trusts", () => {
  const home = path.join(tmp, "home");
  const installation = path.join(home, "Library/Application Support/jstack");
  fs.mkdirSync(installation, { recursive: true, mode: 0o700 });
  const repo = path.join(tmp, "repo");
  const git = (...args: string[]) => {
    const r = spawnSync("/usr/bin/git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", DEVELOPER_DIR: process.env.DEVELOPER_DIR, TMPDIR: tmp, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
  };
  fs.mkdirSync(repo);
  git("init", "-qb", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  provisionManagedDestinations(installation, "initialise", [{ kind: "code", root: repo, ref: "refs/heads/main" }]);
  // Named outright, that installation protects the checkout.
  assert.equal(managedDestinationStatus(repo, installation).state, "protected");

  // Under that HOME, the check reads the login account's installation, here a stand-in account with none.
  const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "--preload", ACCOUNT, "-e",
    "const m = await import(process.argv[1]); console.log(JSON.stringify([m.managedDestinationStatus(process.argv[2]).state, m.legacyLandingRefusal(process.argv[2], 'S1')]))",
    MODULE, repo], { env: { HOME: home, JSTACK_ACCOUNT_STAND_IN: path.join(tmp, "account"), PATH: "/usr/bin:/bin", NODE_ENV: "test" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ["unmanaged", ""]);
});
