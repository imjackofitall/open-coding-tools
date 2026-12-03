import { closeSync, openSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const stationName = /^[A-Za-z0-9][\w.-]*$/;
export const leaseName = "jstack-lease.json";

// Unlike station status, protected admission must not execute Git in the worktree.
export function beatProtectedLease(root: string, slice: string, holder: string) {
  const gitdir = join(root, ".git", "worktrees", slice);
  const pointer = readFileSync(join(gitdir, "gitdir"), "utf8").trim();
  if (resolve(gitdir, pointer) !== join(root, ".stations", slice, ".git"))
    throw new Error(`Station ${slice} does not match its registered Git worktree`);
  const file = join(gitdir, leaseName);
  const lease = JSON.parse(readFileSync(file, "utf8"));
  if (lease.slice !== slice || lease.holder !== holder)
    throw new Error(`Station ${slice} lease no longer belongs to ${holder}`);
  const now = new Date();
  utimesSync(file, now, now);
}

// Leave a crashed holder's lock in place: its confined file worker may still be running.
export function tryStationLock(root: string, slice: string): (() => void) | null {
  if (!stationName.test(slice)) throw new Error(`Invalid station name: ${slice}`);
  const file = join(root, ".git", `jstack-station-${slice}.lock`);
  let fd: number;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw e;
  }
  try {
    writeFileSync(fd, `${process.pid}\n`);
  } finally {
    closeSync(fd);
  }
  return () => unlinkSync(file);
}
