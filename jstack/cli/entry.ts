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
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export const managedJstack = path.join(os.userInfo().homedir, "Library/Application Support/jstack/bin/jstack");

/** The installed launcher is outside the checkout and runs as the login user. */
export function ownerJstack(): string {
  if (process.platform !== "darwin") throw new Error("the managed launcher requires Docker Desktop on the Mac");
  const uid = process.getuid?.();
  if (uid === undefined || uid === 0) throw new Error("use the managed launcher as your Mac login user, not root");
  for (let p = managedJstack; ; p = path.dirname(p)) {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st || (st.uid !== 0 && st.uid !== uid) || (st.mode & 0o022) !== 0 ||
        !(p === managedJstack ? st.uid === uid && st.isFile() : st.isDirectory())) {
      throw new Error(`install your user-owned jstack launcher at ${managedJstack}`);
    }
    if (p === "/") return managedJstack;
  }
}
