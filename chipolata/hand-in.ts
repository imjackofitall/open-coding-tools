import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { StationAllocation } from "../jstack/cli/station-lock.ts";
import { EVENTS, ORCH } from "../jstack/executive-chef/kitchen.ts";
import { checkLogs, type CheckOutput } from "./checks.ts";
import { Refusal } from "./refusal.ts";
import { inspectSession } from "./session-store.ts";

export const handInPathPattern = `/${ORCH.replaceAll(".", "[.]")}(/|$)`;

export type JournalLogStore = Readonly<{ directory: string; sessionId: string }>;
const gitEnv = {
  NODE_ENV: "development", PATH: "/usr/bin:/bin", HOME: "/private/var/empty", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
} satisfies NodeJS.ProcessEnv;

function git(cwd: string, args: string[], objects?: string) {
  const env = objects ? { ...gitEnv, GIT_OBJECT_DIRECTORY: objects } : gitEnv;
  const out = spawnSync("/usr/bin/git", args, { cwd, env, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL" });
  if (out.status !== 0) throw new Error("Trusted Git command failed during hand-in");
  return out.stdout.trim();
}

function syncPath(path: string, flags = 0) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | flags);
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

/** Called under a current jstack lease and the station operation lock. */
export async function handInCommit(root: string, { slice, holder, card, allocationId }: StationAllocation,
  commit: string, check: readonly string[], store: JournalLogStore,
  run: (argv: readonly string[], cwd: string) => Promise<CheckOutput>, verifyAssignment: () => void, signal?: AbortSignal) {
  const active = () => {
    if (signal?.aborted) throw new Refusal("hand-in-cancelled", "Station hand-in cancelled", "Review the station before retrying. No plate was published.");
  };
  active();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
    throw new Refusal("invalid-commit", "Hand-in requires a full commit ID", "Use the full ID from the trusted jstack commit result.");
  const gitDir = join(root, ".git");
  const branch = `refs/heads/slice/${slice}`;
  const headFile = join(gitDir, "worktrees", slice, "HEAD");
  const verifyHead = () => {
    if (readFileSync(headFile, "utf8").trim() !== `ref: ${branch}` ||
        git(root, ["--git-dir", gitDir, "rev-parse", "--verify", `${branch}^{commit}`]) !== commit)
      throw new Refusal("head-changed", "Requested commit is not the current station head", "Check the station head and hand in only the current commit.");
  };
  verifyHead();
  if (git(root, ["--git-dir", gitDir, "rev-list", "-1", commit, "--not", "refs/heads/main"]) !== commit)
    throw new Refusal("commit-required", "Hand-in requires a station commit not already on main", "Use jstack to commit the station's work before handing it in.");

  const workspace = join(root, ".stations", slice);
  const unavailable = () => new Refusal("log-unavailable", "The exact-commit check needs a private station journal log", "Inspect the session storage before retrying hand-in.");
  if (!store) throw unavailable();
  const { sessionId } = store;
  const directory = resolve(store.directory);
  const location = relative(workspace, directory);
  if (location === "" || !(location === ".." || location.startsWith(`..${sep}`))) throw unavailable();
  try {
    const journal = inspectSession(directory, sessionId);
    const ready = journal.events.findLast(event => event.type === "ready");
    const assignment = ready?.assignment;
    if (journal.workspace !== workspace || assignment?.slice !== slice || assignment.holder !== holder ||
        assignment.card !== card || assignment.allocationId !== allocationId) throw unavailable();
  } catch {
    throw unavailable();
  }

  const checkout = mkdtempSync("/private/tmp/chipolata-plate-");
  let result: CheckOutput;
  try {
    // Use a fresh Git config and index, not the worktree's ignored files or checkout hooks.
    git(checkout, ["init", "--quiet", "--template=", `--object-format=${commit.length === 40 ? "sha1" : "sha256"}`]);
    const objects = join(gitDir, "objects");
    git(checkout, ["read-tree", commit], objects);
    git(checkout, ["checkout-index", "--all"], objects);
    try {
      result = await run(check, checkout);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal("hand-in-check", "The exact-commit check could not complete", "Review the confined check before retrying hand-in.");
    }
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
  active();
  let log;
  try {
    log = checkLogs(directory, sessionId).spill(result);
    const folder = join(directory, `${sessionId}.logs`);
    syncPath(join(folder, `${log.id}.json`));
    syncPath(folder, constants.O_DIRECTORY);
    syncPath(directory, constants.O_DIRECTORY);
  } catch {
    throw unavailable();
  }
  if (result.status !== 0)
    throw new Refusal("check-failed", `Hand-in check failed (${result.status})`, `Review private check log ${log.id} in session ${sessionId} before retrying.`);

  let dir = root;
  for (const name of EVENTS.split("/")) {
    dir = join(dir, name);
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      mkdirSync(dir, { mode: 0o700 });
      syncPath(dirname(dir), constants.O_DIRECTORY);
    }
    if (!lstatSync(dir).isDirectory()) throw new Error("jstack pass directory must not contain symlinks");
  }
  const event = { key: slice, result: "pass", holder, card, allocationId, commit,
    check: createHash("sha256").update(JSON.stringify(check)).digest("hex"), fails: 0, status: 0,
    log: { sessionId, ...log } } as const;
  const file = join(dir, `${slice}.json`);
  const temp = join(dir, `.hand-in-${randomUUID()}`);
  active();
  verifyAssignment();
  verifyHead();
  writeFileSync(temp, `${JSON.stringify(event)}\n`, { flag: "wx", mode: 0o600, flush: true });
  try {
    linkSync(temp, file);
  } finally {
    unlinkSync(temp);
  }
  syncPath(dir, constants.O_DIRECTORY);
  return event;
}
