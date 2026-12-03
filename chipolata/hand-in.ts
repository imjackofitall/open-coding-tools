import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EVENTS, ORCH } from "../jstack/executive-chef/kitchen.ts";
import { Refusal } from "./refusal.ts";

export const handInPathPattern = `/${ORCH.replaceAll(".", "[.]")}(/|$)`;

type CheckResult = { status: number; stdout: string; stderr: string };
const gitEnv = {
  NODE_ENV: "development", PATH: "/usr/bin:/bin", HOME: "/private/var/empty", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
} satisfies NodeJS.ProcessEnv;

function git(cwd: string, args: string[], objects?: string) {
  const env = objects ? { ...gitEnv, GIT_OBJECT_DIRECTORY: objects } : gitEnv;
  const out = spawnSync("/usr/bin/git", args, { cwd, env, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL" });
  if (out.status !== 0) throw new Error(out.error?.message ?? (out.stderr.trim() || `Git exited ${out.status}`));
  return out.stdout.trim();
}

/** Called under a current jstack lease and the station operation lock. */
export async function handInCommit(root: string, slice: string, holder: string, commit: string, check: readonly string[],
  run: (argv: readonly string[], cwd: string) => Promise<CheckResult>, signal?: AbortSignal) {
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

  const checkout = mkdtempSync("/private/tmp/chipolata-plate-");
  let result: CheckResult;
  try {
    // Use a fresh Git config and index, not the worktree's ignored files or checkout hooks.
    git(checkout, ["init", "--quiet", "--template=", `--object-format=${commit.length === 40 ? "sha1" : "sha256"}`]);
    const objects = join(gitDir, "objects");
    git(checkout, ["read-tree", commit], objects);
    git(checkout, ["checkout-index", "--all"], objects);
    result = await run(check, checkout);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
  active();
  if (result.status !== 0)
    throw new Refusal("check-failed", `Hand-in check failed (${result.status}): ${(result.stderr || result.stdout).trim().slice(-1000)}`,
      "Fix the failure, commit through jstack, then hand in the new commit.");
  verifyHead();

  let dir = root;
  for (const name of EVENTS.split("/")) {
    dir = join(dir, name);
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("jstack pass directory must not contain symlinks");
  }
  const event = { key: slice, result: "pass", holder, commit, check: JSON.stringify(check), fails: 0, output: result.stdout.slice(-16_384) } as const;
  const file = join(dir, `${slice}.json`);
  const temp = join(dir, `.hand-in-${randomUUID()}`);
  writeFileSync(temp, `${JSON.stringify(event)}\n`, { flag: "wx", mode: 0o600 });
  try {
    linkSync(temp, file);
  } finally {
    unlinkSync(temp);
  }
  return event;
}
