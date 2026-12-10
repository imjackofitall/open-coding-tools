// Whether a module is the script the runtime was asked to run, so a file that is both a library and a command runs its
// main only as the command.
//
// Requirement: CLI-1 A jstack script runs from any path to it
// A jstack script SHALL run its main when invoked by any path to it, a path through a symlink included (/tmp on
// macOS, a symlinked checkout), and MUST NOT run it when it is imported. Compare the path Bun ran to the module's
// real path, not to the path as typed.
// Scenario: WHEN jstack.ts, trail.ts and measure.ts are run through a symlinked jstack folder THEN each answers as it does from its real path, never silently with exit 0.
// Relied on: CLI-1 jstack's scripts run through a symlinked path
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as Account from "../dashboard/core/account.ts";

/** True when `url` (the caller's import.meta.url) is the script the runtime is running. */
export function isMain(url: string): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  // argv[1] need not be a file when the runtime reads a script from stdin.
  try {
    return fs.realpathSync(arg) === fileURLToPath(url);
  } catch {
    return false;
  }
}

export function nativeTool(name: string, entry: string): string {
  const dir = process.env.JSTACK_NATIVE_DIR;
  if (dir) return path.join(dir, name);
  const root = path.resolve(path.dirname(entry), "../..");
  const local = path.join(root, ".scratch/jstack-bin", name);
  if (fs.statSync(path.join(root, ".git"), { throwIfNoEntry: false })?.isFile() && !fs.existsSync(local)) {
    const common = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
    if (common.status === 0) return path.join(path.dirname(common.stdout.trim()), ".scratch/jstack-bin", name);
  }
  return local;
}

export function nativeInstall(file: string): string {
  return `${file}: native tool unavailable; from the source checkout run bash jstack/harness/go/install.sh [KITCHEN_ROOT] with Go 1.27.4`;
}

/** The display's account module (dashboard/core/account.ts), at ../dashboard in jstack and ../../dashboard in a
 *  kitchen. Literal paths, so the installed bundle carries it inside. */
function account(): typeof Account {
  try {
    return require("../dashboard/core/account.ts");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "MODULE_NOT_FOUND")) throw e;
    return require("../../dashboard/core/account.ts");
  }
}

/** The login account's jstack folder and its launcher, from the account's user record, never $HOME. */
export const installationDir = (): string => account().installationDir();
export const managedJstack = (): string => account().installedLauncher();

/** The chef's key for `kitchen`, once he approves with his fingerprint (R-JSTK-51); dashboard/core/account.ts. */
export const ownerSeed = (kitchen: string): string => account().ownerSeed(kitchen);

/** The installed launcher is outside the checkout and runs as the login user. */
export function ownerJstack(): string {
  if (process.platform !== "darwin") throw new Error("the managed launcher requires Docker Desktop on the Mac");
  const uid = process.getuid?.();
  if (uid === undefined || uid === 0) throw new Error("use the managed launcher as your Mac login user, not root");
  const launcher = managedJstack();
  for (let p = launcher; ; p = path.dirname(p)) {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st || (st.uid !== 0 && st.uid !== uid) || (st.mode & 0o022) !== 0 ||
        !(p === launcher ? st.uid === uid && st.isFile() : st.isDirectory())) {
      throw new Error(`install your user-owned jstack launcher at ${launcher}`);
    }
    if (p === "/") return launcher;
  }
}
