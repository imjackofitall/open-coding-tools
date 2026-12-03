import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { beatProtectedLease, stationName, tryStationLock } from "../jstack/cli/station-lock.ts";
import { handInCommit, handInPathPattern } from "./hand-in.ts";
import { Refusal } from "./refusal.ts";

export type Grant =
  | { root: string; mode: "read-only" | "workspace-write" }
  | { root: string; mode: "station-write"; slice: string; holder: string; check?: readonly string[] };

type CommandOutput = "stdout" | "stderr";
type CommandOptions = { signal?: AbortSignal; onOutput?: (stream: CommandOutput, chunk: Buffer) => void };

const worker = realpathSync(fileURLToPath(new URL("./file-worker.ts", import.meta.url)));
const flags = ["--no-install", "--no-env-file"];
const sandbox = "/usr/bin/sandbox-exec";
const maxBytes = 1024 * 1024;
const system = ["/System/Library", "/System/Cryptexes/OS", "/usr/bin", "/usr/lib", "/usr/libexec", "/usr/share", "/bin", "/private/var/db/dyld"];
const secret = "[^/]*[.]git|[.]((omp|claude|ssh|aws|gnupg|netrc|npmrc)|env([.][^/]*)?)|[^/]+[.](pem|p12|key)";
const hidden = new RegExp(`^(${secret})$`, "i");
const privatePath = `/(${secret})(/|$)|${handInPathPattern}`;
const hiddenPath = new RegExp(privatePath, "i");
// Seatbelt accepts character classes but does not reliably apply (?i) to paths.
const sandboxSecret = privatePath.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
const policyFiles = /^(AGENTS\.md|\.agents|kitchen\.config|worker\.md)$/i;
const literal = (p: string) => `(literal ${JSON.stringify(p)})`;
const subpath = (p: string) => `(subpath ${JSON.stringify(p)})`;
const within = (root: string, file: string) => file === root || file.startsWith(root + sep);

function rejectHardLinks(dir: string, skip: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (hidden.test(entry.name) || entry.isSymbolicLink()) continue;
    const file = join(dir, entry.name);
    if (file === skip || hiddenPath.test(file)) continue;
    if (entry.isDirectory()) rejectHardLinks(file, skip);
    else if (entry.isFile() && lstatSync(file).nlink !== 1)
      throw new Refusal("workspace-hard-link", `Hard-linked file in workspace: ${file}`,
        "Use a private copy of the workspace with independent files.");
  }
}

function sandboxProfile(bun: string, root: string, writes: string[], scratch?: string) {
  const executables = [literal(bun), ...(scratch ? [subpath("/bin"), subpath("/usr/bin")] : [])];
  const read = [...system, root, ...(scratch ? [scratch] : [])].map(subpath);
  return [
    "(version 1)", "(deny default)", "(allow sysctl-read)",
    ...(scratch ? ["(allow process-fork)"] : []),
    `(allow process-exec ${executables.join(" ")})`,
    `(allow file-read* ${read.join(" ")} ${[bun, ...(scratch ? [] : [dirname(worker), worker]), "/", "/dev/null", "/dev/urandom"].map(literal).join(" ")})`,
    ...(writes.length ? [`(allow file-write* ${writes.join(" ")})`] : []),
    `(deny file-read* file-write* (regex #"${sandboxSecret}") ${subpath(join(root, ".stations"))})`,
  ].join("\n");
}

/** Open from trusted launch code, never with grants from tool arguments or repository data. */
export function openHost(grant: Grant) {
  try {
    return admit(grant);
  } catch (e) {
    throw Refusal.from(e, "workspace-unavailable", "Choose a supported workspace or request a current jstack grant.");
  }
}

function admit(grant: Grant) {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !("bun" in process.versions))
    throw new Error("Chipolata confinement requires Bun on Apple Silicon macOS");
  const bun = realpathSync(process.execPath);
  const root = realpathSync(grant.root);
  const writable = grant.mode === "workspace-write" || grant.mode === "station-write";
  if (!writable && grant.mode !== "read-only") throw new Error("Unknown workspace grant");
  const cook = grant.mode === "station-write" ? { slice: grant.slice, holder: grant.holder } : null;
  const check = grant.mode === "station-write" && grant.check ? [...grant.check] : undefined;
  if (cook && (!stationName.test(cook.slice) || !cook.holder.trim())) throw new Error("A valid station and holder are required");
  const workspace = cook ? join(root, ".stations", cook.slice) : root;
  if (hiddenPath.test(workspace)) throw new Error("Protected paths cannot be workspaces");
  if (cook && realpathSync(join(root, ".git")) !== join(root, ".git"))
    throw new Error("The kitchen must own its Git directory");
  if (workspace === "/" || realpathSync(workspace) !== workspace || !lstatSync(workspace).isDirectory())
    throw new Error("The workspace must be a real directory, not a link or filesystem root");
  if (writable && within(workspace, worker))
    throw new Error("Install Chipolata outside its writable workspace");
  if (!cook && grant.mode === "workspace-write" && workspace.split(sep).some((name) => name.toLowerCase() === ".stations" || hidden.test(name)))
    throw new Error("A station requires a station grant; protected paths cannot be workspaces");

  function holdLease() {
    if (!cook) return;
    const release = tryStationLock(root, cook.slice);
    if (!release) throw new Refusal("station-busy", `Station ${cook.slice} is busy`, "Wait for the active operation to finish before retrying.");
    try {
      beatProtectedLease(root, cook.slice, cook.holder);
      return release;
    } catch (e) {
      release();
      throw Refusal.from(e, "lease-unavailable", "Stop working in this station. Ask jstack for a current lease.");
    }
  }

  function withAccess<T>(work: () => T): T {
    let release: (() => void) | undefined;
    try {
      release = holdLease();
      return work();
    } catch (e) {
      throw Refusal.from(e, "file-refused", "Use a regular, non-protected path inside the current workspace grant.");
    } finally {
      release?.();
    }
  }

  async function withCommandAccess<T>(work: () => Promise<T>, kind: "command" | "hand-in" = "command"): Promise<T> {
    let release: (() => void) | undefined;
    try {
      release = holdLease();
      return await work();
    } catch (e) {
      throw Refusal.from(e, `${kind}-refused`, kind === "command"
        ? "Review the confined command error before retrying."
        : "Check the current lease, commit and existing jstack pass evidence before retrying.");
    } finally {
      release?.();
    }
  }

  function filePath(relative: string, write: boolean) {
    if (!relative || isAbsolute(relative) || relative.includes("\0")) throw new Error("Use a workspace-relative path");
    let file = workspace;
    const parts = relative.split(sep);
    for (const [i, part] of parts.entries()) {
      if (!part || part === "." || part === ".." || part.toLowerCase() === ".stations" || hidden.test(part) || (write && policyFiles.test(part)))
        throw new Error(`Protected or invalid workspace path: ${relative}`);
      file = join(file, part);
      if (hiddenPath.test(file)) throw new Error(`Protected workspace path: ${relative}`);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() || (i < parts.length - 1 && !stat?.isDirectory())) throw new Error(`Invalid or linked path: ${relative}`);
    }
    return file;
  }

  function sandboxEnv(scratch?: string) {
    return { NODE_ENV: "development", PATH: `${dirname(bun)}:/usr/bin:/bin`, HOME: scratch ?? "/private/var/empty", TMPDIR: scratch ?? "/private/var/empty" } satisfies NodeJS.ProcessEnv;
  }

  function confined(profile: string, argv: readonly string[], { input, scratch, cwd = dirname(worker) }: {
    input?: string; scratch?: string; cwd?: string;
  } = {}) {
    // File workers must not load a workspace's Bun preloads or package configuration.
    const out = spawnSync(sandbox, ["-p", profile, ...argv], { cwd, env: sandboxEnv(scratch), input, timeout: 5_000, killSignal: "SIGKILL", maxBuffer: maxBytes });
    if (out.error) throw new Error(`Confined process failed: ${out.error.message}`);
    if (out.status === null) throw new Error(`Confined process stopped: ${out.signal}`);
    return { status: out.status, stdout: out.stdout, stderr: out.stderr };
  }

  function fileTool(argv: string[], writes: string[] = [], input?: string) {
    const result = confined(sandboxProfile(bun, workspace, writes), [bun, ...flags, worker, ...argv], { input });
    if (result.status === 3) throw new Refusal("stale-snapshot", "Stale file snapshot", "Read the file again and plan the edit against its current snapshot.");
    if (result.status !== 0) throw new Refusal("file-unavailable", result.stderr.toString().trim() || `Confined file operation exited ${result.status}`, "Check that the path is a regular file within the grant.");
    return result.stdout;
  }

  async function runAt(argv: readonly string[], cwd: string, { signal, onOutput }: CommandOptions = {}) {
    if (!argv.length || !argv[0] || argv[0].startsWith("-"))
      throw new Refusal("invalid-command", "A command executable is required", "Supply the executable followed by its arguments.");
    const cancelled = () => new Refusal("command-cancelled", "Command cancelled", "Retry only if you still need the command.");
    if (signal?.aborted) throw cancelled();
    const scratch = mkdtempSync("/private/tmp/chipolata-");
    const profile = sandboxProfile(bun, cwd, [subpath(scratch)], scratch);
    try {
      const refused = (error: Error) => new Refusal("sandbox-unavailable", `Confined process failed: ${error.message}`,
        "Repair the macOS sandbox launcher. Do not run the command unrestricted.");
      const child = (() => {
        try {
          return spawn(sandbox, ["-p", profile, ...argv], {
            cwd, env: sandboxEnv(scratch), detached: true, stdio: ["ignore", "pipe", "pipe"],
          });
        } catch (e) {
          throw refused(e as Error);
        }
      })();
      const done = once(child, "close");
      const buffers = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      let size = 0;
      let failure: Refusal | undefined;
      function stop(refusal: Refusal) {
        if (failure) return;
        failure = refusal;
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
          }
        }
        child.stdout.destroy();
        child.stderr.destroy();
      }
      for (const stream of ["stdout", "stderr"] as const) {
        child[stream].on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) return stop(new Refusal("command-output-limit", "Confined command exceeded 1 MiB of output", "Run a narrower command or limit its output."));
          buffers[stream].push(chunk);
          onOutput?.(stream, chunk);
        });
      }
      const abort = () => stop(cancelled());
      const timer = setTimeout(() => stop(new Refusal("command-timeout", "Confined command timed out", "Narrow the command or split the check.")), 30_000);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const [status, exitSignal] = await done.catch((error: Error) => {
          throw refused(error);
        });
        if (failure) throw failure;
        if (status === null) throw new Error(`Confined process stopped: ${exitSignal}`);
        return { status, stdout: Buffer.concat(buffers.stdout).toString(), stderr: Buffer.concat(buffers.stderr).toString() };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    } finally {
      try {
        rmdirSync(scratch);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOTEMPTY") {
          // Keep recursive cleanup inside the boundary, even if a child is still alive.
          const cleanup = confined(profile, ["/bin/rm", "-rf", "--", scratch], { scratch, cwd });
          if (cleanup.status !== 0) throw new Error(`Could not clean private scratch: ${cleanup.stderr.toString().trim()}`);
        } else if (code !== "ENOENT") throw e;
      }
    }
  }

  withAccess(() => rejectHardLinks(workspace, join(workspace, ".stations")));
  return {
    read(relative: string) {
      return withAccess(() => {
        const bytes = fileTool(["read", filePath(relative, false)]);
        return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), snapshot: createHash("sha256").update(bytes).digest("hex") };
      });
    },
    write(relative: string, text: string, snapshot: string | null) {
      if (!writable) throw new Refusal("read-only", "This workspace grant is read-only", "Keep inspecting or request a workspace-write grant.");
      if (Buffer.byteLength(text) > maxBytes) throw new Refusal("file-too-large", "Write exceeds 1 MiB", "Keep the file under the protected write limit.");
      if (snapshot !== null && !/^[a-f0-9]{64}$/.test(snapshot)) throw new Refusal("invalid-snapshot", "The write has no valid snapshot", "Read the file and use the returned snapshot before writing.");
      withAccess(() => {
        const file = filePath(relative, true);
        const temp = join(dirname(file), `.chipolata-${randomUUID()}`);
        fileTool(["write", file, snapshot ?? "new", temp], [literal(file), literal(temp)], text);
      });
    },
    run(argv: readonly string[], options?: CommandOptions) {
      return withCommandAccess(() => runAt(argv, workspace, options));
    },
    async handIn(expectedCommit: string) {
      if (!cook || !check?.length) throw new Refusal("check-required", "Hand-in requires an assigned station and an authorised check", "Ask jstack to assign the station and its required check.");
      return withCommandAccess(() => handInCommit(root, cook.slice, cook.holder, expectedCommit, check, runAt), "hand-in");
    },
  };
}
