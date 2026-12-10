// jstack's TypeScript calls libc from the system's own copy, never one the working directory holds (LIBC-1). A child
// Bun runs the account lookup and the old source lock in a folder holding a planted libc.dylib, whose getuid,
// getpwuid and flock answer with markers, and must answer exactly as it does from a folder without one.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "account-libc-")));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("the account lookup and the old source lock", () => {
  it("LIBC-1 a libc.dylib in the working directory never answers the account lookup or the old source lock", () => {
    const planted = path.join(tmp, "planted"), clean = path.join(tmp, "clean"), repo = path.join(tmp, "repo");
    for (const dir of [planted, clean, repo]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(planted, "libc.c"), `#include <pwd.h>
#include <sys/types.h>
static struct passwd planted = { .pw_name = "planted", .pw_dir = "/planted" };
uid_t getuid(void) { return 4242; }
struct passwd *getpwuid(uid_t uid) { return &planted; }
int flock(int fd, int op) { return -1; }
`);
    const cc = spawnSync("/usr/bin/cc", ["-dynamiclib", "-o", path.join(planted, "libc.dylib"), path.join(planted, "libc.c")], { encoding: "utf8" });
    expect(cc.status, cc.stderr).toBe(0);
    expect(spawnSync("/usr/bin/git", ["-C", repo, "init", "-q"]).status).toBe(0);
    const account = fileURLToPath(new URL("account.ts", import.meta.url));
    const binding = fileURLToPath(new URL("cards/binding.ts", import.meta.url));
    const lookup = (cwd: string) => spawnSync(process.execPath, ["--no-install", "--no-env-file", "-e",
      `const { accountHome } = await import(${JSON.stringify(account)});
const { holdOldSource } = await import(${JSON.stringify(binding)});
holdOldSource(${JSON.stringify(repo)}, "LIBC-1")();
console.log(accountHome());`], { cwd, env: { PATH: "/usr/bin:/bin", HOME: tmp, NODE_ENV: "test" }, encoding: "utf8" });
    const system = lookup(clean), here = lookup(planted);
    expect(system.status, system.stderr).toBe(0);
    expect(here.status, here.stderr).toBe(0);
    expect(here.stdout).toBe(system.stdout);
    expect(here.stdout.trim()).not.toBe("/planted");
  });
});
