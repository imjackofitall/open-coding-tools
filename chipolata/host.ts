import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, mkdtempSync, opendirSync, readFileSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { beatProtectedLease, stationName, tryStationLock, type StationAllocation } from "../jstack/cli/station-lock.ts";
import { owns, SENT } from "../jstack/executive-chef/kitchen.ts";
import { handInCommit, handInPathPattern } from "./hand-in.ts";
import { Refusal } from "./refusal.ts";

export type Grant =
  | { root: string; mode: "read-only" }
  | { root: string; mode: "workspace-write"; paths?: readonly string[] }
  | (StationAllocation & Readonly<{ root: string; mode: "station-write"; paths: readonly string[];
      brief: string; check: readonly string[] }>);

export type ProjectRule = Readonly<{ source: string; scope: string; text: string }>;

type SourceLine = { line: number; text: string };
export type DirectoryListing = { entries: { path: string; kind: "file" | "directory" }[]; truncated: boolean };
export type SourceSearch = { matches: { path: string; snapshot: string; total: number; lines: SourceLine[] }[]; truncated: boolean };

type CommandOutput = "stdout" | "stderr";
type CommandOptions = { signal?: AbortSignal; onOutput?: (stream: CommandOutput, chunk: Buffer) => void };

const worker = realpathSync(fileURLToPath(new URL("./file-worker.ts", import.meta.url)));
const flags = ["--no-install", "--no-env-file"];
const sandbox = "/usr/bin/sandbox-exec";
const maxBytes = 1024 * 1024;
const system = ["/System/Library", "/System/Cryptexes/OS", "/usr/bin", "/usr/lib", "/usr/libexec", "/usr/share", "/bin", "/private/var/db/dyld"];
const secret = "[^/]*[.]git|[.]((omp|claude|chipolata-codex|chipolata-sessions|ssh|aws|gnupg|netrc|npmrc)|env([.][^/]*)?)|[^/]+[.](pem|p12|key)";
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

function hasExactName(directory: string, name: string) {
  const dir = opendirSync(directory);
  try {
    for (let entry; (entry = dir.readSync());) if (entry.name === name) return true;
    return false;
  } finally {
    dir.closeSync();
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
  const cook = grant.mode === "station-write" ? {
    slice: grant.slice, holder: grant.holder, card: grant.card, allocationId: grant.allocationId, brief: grant.brief,
  } : null;
  const check = grant.mode === "station-write" && Array.isArray(grant.check) ? [...grant.check] : undefined;
  const declaredPaths = grant.mode === "workspace-write" ? grant.paths :
    grant.mode === "station-write" && Array.isArray(grant.paths) ? [...grant.paths] : undefined;
  if (cook && (!stationName.test(cook.slice) || !cook.holder?.trim() || !cook.card?.trim() ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(cook.allocationId)))
    throw new Error("A valid station, holder, Card and allocation ID are required");
  // Use the same kitchen brief as the Git gate, never a copy from the cook's workspace.
  const briefFile = cook && join(root, SENT, `${cook.slice}.md`);
  const briefBytes = cook && typeof cook.brief === "string" ? Buffer.from(cook.brief) : null;
  const owned = briefBytes && cook ? owns(cook.brief) : null;
  if (cook && (!owned?.length || declaredPaths?.length !== owned.length ||
      !declaredPaths.every((path, i) => path === owned[i])))
    throw new Error("The station scope must match the assigned brief's Owns list");
  const commandPath = [dirname(bun), "/usr/bin", "/bin"];
  function verifyCheck() {
    const executable = check?.[0];
    if (typeof executable !== "string" || !executable || executable.startsWith("-") ||
        !check?.every(arg => typeof arg === "string" && !arg.includes("\0")))
      throw new Error("An approved station check is required");
    const candidates = isAbsolute(executable) ? [executable] :
      executable.includes("/") ? [] : commandPath.map(dir => join(dir, executable));
    for (const candidate of candidates) {
      if (!lstatSync(candidate, { throwIfNoEntry: false })) continue;
      const resolved = realpathSync(candidate);
      if (resolved !== bun && !within("/usr/bin", resolved) && !within("/bin", resolved)) continue;
      accessSync(resolved, constants.X_OK);
      if (lstatSync(resolved).isFile()) return;
    }
    throw new Error("The approved station check executable is unavailable");
  }
  function verifyAssignment() {
    if (!cook || !briefFile || !briefBytes) return;
    try {
      beatProtectedLease(root, cook);
      if (realpathSync(briefFile) !== briefFile || !lstatSync(briefFile).isFile() ||
          !readFileSync(briefFile).equals(briefBytes))
        throw new Error("The assigned station brief has changed");
      verifyCheck();
    } catch (e) {
      throw Refusal.from(e, "station-authority", "Stop working in this station. Ask jstack for a current assignment.");
    }
  }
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
      verifyAssignment();
      return release;
    } catch (e) {
      release();
      throw e;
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

  function pathParts(relative: string, write: boolean, exact = false) {
    if (!relative || isAbsolute(relative) || relative.includes("\0") || (exact && /[\\\x00-\x1f\x7f]/.test(relative)))
      throw new Error("Use a workspace-relative path");
    const parts = relative.split(sep);
    if (parts.some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".stations" ||
      hidden.test(part) || (write && policyFiles.test(part))) || hiddenPath.test(join(workspace, relative)))
      throw new Error(`Protected or invalid workspace path: ${relative}`);
    return parts;
  }

  function filePath(relative: string, write: boolean, declaredScope = false) {
    const exact = write && declaredPaths !== undefined;
    const parts = pathParts(relative, write, exact);
    let file = workspace;
    for (const [i, part] of parts.entries()) {
      const parent = file;
      file = join(parent, part);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat && declaredScope) return join(workspace, relative);
      // Filesystem lookups may fold case or Unicode. A scope grants the stored spelling only.
      if (exact && stat && !hasExactName(parent, part)) throw new Error(`Aliased workspace path: ${relative}`);
      if (stat?.isSymbolicLink() || (i < parts.length - 1 && !stat?.isDirectory())) throw new Error(`Invalid or linked path: ${relative}`);
    }
    return file;
  }

  function validateWrite(text: string, snapshot: string | null) {
    if (!writable) throw new Refusal("read-only", "This workspace grant is read-only", "Keep inspecting or request a workspace-write grant.");
    if (Buffer.byteLength(text) > maxBytes) throw new Refusal("file-too-large", "Write exceeds 1 MiB", "Keep the file under the protected write limit.");
    if (snapshot !== null && !/^[a-f0-9]{64}$/.test(snapshot)) throw new Refusal("invalid-snapshot", "The write has no valid snapshot", "Read the file and use the returned snapshot before writing.");
  }

  function writeTarget(relative: string) {
    if (writePaths && !writePaths.some(({ path, subtree }) => subtree ? relative.startsWith(path + sep) : relative === path))
      throw new Refusal("write-out-of-scope", "This path is outside the workspace write scope", "Use an authorised file or ask for an updated grant.");
    return filePath(relative, true);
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
    if (result.status !== 0) throw new Refusal("file-unavailable", result.stderr.toString().trim() || `Confined file operation exited ${result.status}`,
      argv[0] === "check-snapshot" ? "Use narrower declared check paths within the workspace." : "Check that the path is a regular file within the grant.");
    return result.stdout;
  }

  function discover(action: "list" | "search", path: string, query = "") {
    return withAccess(() => {
      if (path !== ".") filePath(path, false);
      return JSON.parse(fileTool([action, workspace, path, privatePath], [], query).toString());
    });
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

  function scopedPaths() {
    return declaredPaths?.map(entry => {
      const path = cook ? entry.replace(/^(?:\.?\/)|\/+$/g, "") : entry.endsWith(sep) ? entry.slice(0, -1) : entry;
      const stat = lstatSync(filePath(path, true, true), { throwIfNoEntry: false });
      const subtree = entry.endsWith(sep) || !!(cook && stat?.isDirectory());
      if (stat && !(subtree ? stat.isDirectory() : stat.isFile()))
        throw new Error(`Write scope must name a file, or a directory with a trailing slash: ${entry}`);
      return { path, subtree };
    });
  }
  const writePaths = cook ? withAccess(scopedPaths) : scopedPaths();
  withAccess(() => rejectHardLinks(workspace, join(workspace, ".stations")));
  function sourceSnapshot(paths: readonly string[]) {
    if (!paths.length || paths.length > 128) throw new Error("Declare between 1 and 128 check paths");
    for (const path of paths) {
      if (Buffer.byteLength(path) > 4096) throw new Error("Check path exceeds 4 KiB");
      if (path !== ".") pathParts(path, false, true);
    }
    return fileTool(["check-snapshot", workspace, privatePath], [], JSON.stringify(paths)).toString("ascii");
  }
  return {
    rulesFor(path: string | undefined, seen: ReadonlySet<string>): ProjectRule[] {
      return withAccess(() => {
        if (path !== undefined) filePath(path, false);
        const scopes = path?.split(sep).slice(0, -1) ?? [];
        const rules: ProjectRule[] = [];
        let scope = ".";
        for (let i = 0; i <= scopes.length; i++) {
          if (i > 0) scope = join(scope, scopes[i - 1]!);
          const source = join(scope, "AGENTS.md");
          if (seen.has(source)) continue;
          const file = join(workspace, source);
          const stat = lstatSync(file, { throwIfNoEntry: false });
          if (!stat) continue;
          const next = "Ask the workspace owner to fix the rule file before retrying.";
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192)
            throw new Refusal("rule-source-invalid", `${source} must be a regular, unlinked file of at most 8 KiB`, next);
          const bytes = fileTool(["read", filePath(source, false)]);
          if (bytes.length > 8192) throw new Refusal("rule-source-invalid", `${source} exceeds 8 KiB`, next);
          let text: string;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
          catch { throw new Refusal("rule-source-invalid", `${source} is not UTF-8 Markdown`, next); }
          if (text.trim()) rules.push({ source, scope, text });
        }
        return rules;
      });
    },
    list(path = "."): DirectoryListing {
      return discover("list", path);
    },
    search(query: string, path = "."): SourceSearch {
      if (!query || query.includes("\n") || query.includes("\r") || query.includes("\0") || Buffer.byteLength(query) > 2048)
        throw new Refusal("invalid-query", "Search requires literal text on one line (up to 2 KiB)", "Supply a non-empty, case-sensitive search string.");
      return discover("search", path, query);
    },
    read(relative: string) {
      return withAccess(() => {
        const bytes = fileTool(["read", filePath(relative, false)]);
        return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), snapshot: createHash("sha256").update(bytes).digest("hex") };
      });
    },
    /** Compare source state before and after a trusted check; never use tool arguments as roots. */
    checkSnapshot(paths: readonly string[] = ["."]): string {
      return withAccess(() => sourceSnapshot(paths));
    },
    preflightWrite(relative: string, text: string, snapshot: string): void {
      withAccess(() => {
        validateWrite(text, snapshot);
        const bytes = fileTool(["read", writeTarget(relative)]);
        if (createHash("sha256").update(bytes).digest("hex") !== snapshot)
          throw new Refusal("stale-snapshot", "Stale file snapshot", "Read the file again and plan the edit against its current snapshot.");
      });
    },
    write(relative: string, text: string, snapshot: string | null) {
      validateWrite(text, snapshot);
      withAccess(() => {
        const file = writeTarget(relative);
        const temp = join(dirname(file), `.chipolata-${randomUUID()}`);
        fileTool(["write", file, snapshot ?? "new", temp], [literal(file), literal(temp)], text);
      });
    },
    run(argv: readonly string[], options?: CommandOptions) {
      return withCommandAccess(() => {
        if (cook && (!check || argv.length !== check.length || check.some((arg, i) => argv[i] !== arg)))
          throw new Refusal("check-not-approved", "Only the assigned station check may run", "Use the approved check from the kitchen grant.");
        return runAt(check ?? argv, workspace, options);
      });
    },
    commitVerified(expectedSnapshot: string | undefined, commit: () => string) {
      if (!cook) throw new Error("A station grant is required to commit");
      const release = holdLease();
      try {
        if (expectedSnapshot === undefined || sourceSnapshot(["."]) !== expectedSnapshot)
          throw new Refusal("station-unverified", "The station no longer matches its approved check", "Rerun the approved check before asking the kitchen for a commit.");
        verifyAssignment();
        return commit();
      } finally { release?.(); }
    },
    async handIn(expectedCommit: string, signal?: AbortSignal) {
      if (!cook || !check?.length) throw new Refusal("check-required", "Hand-in requires an assigned station and an authorised check", "Ask jstack to assign the station and its required check.");
      return withCommandAccess(() => handInCommit(root, cook.slice, cook.holder, expectedCommit, check,
        async (argv, cwd) => {
          const result = await runAt(argv, cwd, { signal });
          verifyAssignment();
          return result;
        }, signal), "hand-in");
    },
  };
}
