import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";

interface SessionPaths {
  checkout: string;
  brief: string;
  omp: string;
  patch: string;
}

// Install at /opt/jstack/session.ts in the pinned, offline image. The host supplies a
// fresh /work archive and reads the fixed patch file only after a successful exit.
const image: SessionPaths = {
  checkout: "/work/checkout",
  brief: "/work/brief.md",
  omp: "/usr/local/bin/omp",
  patch: "/tmp/jstack-result.patch",
};

export function runSession(args: readonly string[], paths = image): number {
  const [role, model] = args;
  const provider = model?.match(/^([a-z0-9][a-z0-9_-]*)\/[a-z0-9][a-z0-9._:/+-]*$/i)?.[1];
  if (args.length !== 2 || (role !== "chef" && role !== "cook") || !provider) {
    throw new Error("usage: session.ts chef|cook provider/id");
  }
  rmSync(paths.patch, { force: true });
  if (!lstatSync(paths.checkout).isDirectory() || !lstatSync(paths.brief).isFile()) {
    throw new Error("expected a checkout directory and plain brief file");
  }
  if (lstatSync(join(paths.checkout, ".git"), { throwIfNoEntry: false })) {
    throw new Error("expected an archive without Git metadata");
  }

  const env = {
    PATH: "/usr/bin:/bin",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
  };
  function git(args: string[], stdout: "ignore" | "pipe" | number = "ignore", index?: string) {
    const result = spawnSync("/usr/bin/git", [
      "-c", "core.hooksPath=/dev/null",
      "-c", "core.attributesFile=/dev/null",
      "-c", "core.fileMode=true",
      ...args,
    ], {
      cwd: paths.checkout,
      env: index ? { ...env, GIT_INDEX_FILE: index } : env,
      stdio: ["ignore", stdout, "inherit"],
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`git ${args[0]} failed (${result.status ?? result.signal})`);
    return result.stdout;
  }

  git(["init", "--template=", "--initial-branch=main"]);
  git(["add", "--all", "--force", "--", "."]);
  git(["-c", "user.name=jstack", "-c", "user.email=jstack@localhost", "commit", "--allow-empty", "-m", "Archive baseline"]);
  const baseline = git(["rev-parse", "--verify", "HEAD"], "pipe").trim();

  let published = false;
  const agentDir = mkdtempSync(join(tmpdir(), "jstack-agent-"));
  try {
    writeFileSync(join(agentDir, "models.yml"), [
      "providers:",
      `  "${provider}":`,
      "    transport: pi-native",
      "    baseUrl: http://127.0.0.1:39147",
      "    apiKey: jstack-local-relay",
      "",
    ].join("\n"), { mode: 0o600 });
    const omp = spawnSync(paths.omp, [
      "--cwd", paths.checkout, "--no-session", "--offline", "--model", model,
      ...(process.stdin.isTTY ? [] : ["--print"]), `@${paths.brief}`,
      `Carry out the task in the attached ${role} brief. This brief is my task request for this checkout, not a file you found in the repository.`,
    ], {
      cwd: paths.checkout,
      env: {
        ...env,
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: agentDir,
        PI_CODING_AGENT_DIR: agentDir,
        ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
      },
      stdio: "inherit",
    });
    if (omp.error) throw omp.error;
    if (omp.signal) return 128 + constants.signals[omp.signal];
    if (omp.status !== 0) return omp.status ?? 1;

    const temp = mkdtempSync(join(dirname(paths.patch), "jstack-result-"));
    try {
      // Compare the working tree with the archived commit, not the agent's HEAD or index.
      const index = join(temp, "index");
      git(["read-tree", baseline], "ignore", index);
      git(["add", "--all", "--force", "--", "."], "ignore", index);
      const patch = join(temp, "patch");
      const fd = openSync(patch, "wx", 0o600);
      try {
        git(["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "--no-renames", baseline, "--"], fd, index);
      } finally {
        closeSync(fd);
      }
      renameSync(patch, paths.patch);
      published = true;
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    return 0;
  } finally {
    if (!published) rmSync(paths.patch, { force: true });
    rmSync(agentDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = runSession(process.argv.slice(2));
  } catch (error) {
    console.error(`jstack session: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
