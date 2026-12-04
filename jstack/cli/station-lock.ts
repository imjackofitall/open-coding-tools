import { closeSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const stationName = /^[A-Za-z0-9][\w.-]*$/;
export const leaseName = "jstack-lease.json";

export type StationAllocation = Readonly<{ slice: string; card: string; holder: string; allocationId: string }>;

// Unlike station status, protected admission must not execute Git in the worktree.
export function beatProtectedLease(root: string, { slice, card, holder, allocationId }: StationAllocation) {
  const gitdir = join(root, ".git", "worktrees", slice);
  const stationGit = join(root, ".stations", slice, ".git");
  if (realpathSync(stationGit) !== stationGit || !lstatSync(stationGit).isFile())
    throw new Error(`Station ${slice} does not match its registered Git worktree`);
  const pointer = readFileSync(join(gitdir, "gitdir"), "utf8").trim();
  const back = /^gitdir: (.+)$/.exec(readFileSync(stationGit, "utf8").trim())?.[1];
  if (resolve(gitdir, pointer) !== stationGit || !back ||
      resolve(root, ".stations", slice, back) !== gitdir)
    throw new Error(`Station ${slice} does not match its registered Git worktree`);
  const file = join(gitdir, leaseName);
  if (realpathSync(file) !== file || !lstatSync(file).isFile())
    throw new Error(`Station ${slice} lease must be a protected regular file`);
  const lease = JSON.parse(readFileSync(file, "utf8"));
  if (!allocationId || lease.slice !== slice || lease.holder !== holder || lease.card !== card || lease.allocationId !== allocationId)
    throw new Error(`Station ${slice} lease no longer belongs to ${holder} for this Card and allocation`);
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
