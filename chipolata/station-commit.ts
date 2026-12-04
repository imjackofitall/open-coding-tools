import { spawnSync } from "node:child_process";
import { closeSync, constants, copyFileSync, cpSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, renameSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Commit, Held } from "../jstack/cli/commit.ts";
import { stationName } from "../jstack/cli/station-lock.ts";
import { SENT } from "../jstack/executive-chef/kitchen.ts";
import type { Grant } from "./host.ts";
import { Refusal } from "./refusal.ts";

type Options = Readonly<{ git: string; nativeDir: string; head: string }>;
type Config = [string, string][];
const trusted = fileURLToPath(new URL("../jstack", import.meta.url));
const commitModule = new URL("../jstack/cli/commit.ts", import.meta.url).href;
const driver = `import {commit} from ${JSON.stringify(commitModule)};
const verb = process.argv.at(-1);
const out = await commit(verb, verb === "apply" ? {plan: "-"} : {});
console.log(JSON.stringify(out)); process.exitCode = out.exit;`;
const wrapper = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "_gate", "_chain"];
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const within = (root: string, path: string) => path === root || path.startsWith(`${root}/`);
const literal = (path: string) => `(literal ${JSON.stringify(path)})`;
const subpath = (path: string) => `(subpath ${JSON.stringify(path)})`;
const system = ["/System/Library", "/System/Cryptexes/OS", "/usr/bin", "/usr/lib", "/usr/libexec", "/usr/share", "/bin", "/private/var/db/dyld"];
const objects = { mode: constants.COPYFILE_FICLONE, recursive: true, verbatimSymlinks: true } as const;

function refuse(message: string): never {
  throw new Refusal("station-commit", message, "Inspect the station and its Git configuration before retrying. The station was not handed in.");
}

function plain(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || realpathSync(file) !== file) refuse(`Expected a regular, unlinked file: ${file}`);
  return readFileSync(file);
}

function copyPath(from: string, to: string, path: string) {
  if (path.split("/").some(part => !part || part === "." || part === ".." || /^\.git$/i.test(part)) || /[\x00-\x1f\x7f\\]/.test(path))
    refuse(`Unsupported Git path: ${path}`);
  const source = join(from, path), target = join(to, path);
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat) return;
  if (realpathSync(dirname(source)) !== dirname(source)) refuse(`Git path has a linked parent: ${path}`);
  mkdirSync(dirname(target), { recursive: true });
  if (stat.isFile()) copyFileSync(source, target, constants.COPYFILE_FICLONE);
  else if (stat.isSymbolicLink()) {
    const link = readlinkSync(source);
    if (isAbsolute(link) || !within(from, resolve(dirname(source), link))) refuse(`Git link leaves its checkout: ${path}`);
    symlinkSync(link, target);
  } else refuse(`Unsupported Git file: ${path}`);
}

function settings(raw: string) {
  const config: Config = [];
  const values = new Map<string, string>();
  for (const entry of raw.split("\0").filter(Boolean)) {
    const at = entry.indexOf("\n");
    const name = at < 0 ? entry : entry.slice(0, at);
    const value = at < 0 ? "true" : entry.slice(at + 1);
    values.set(name, value);
    if (/^(core\.(filemode|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|checkstat|trustctime|abbrev|protecthfs|protectntfs|quotepath|commentchar|commentstring|logallrefupdates)|(?:user|author|committer)\.(name|email|useconfigonly)|commit\.(cleanup|verbose|status)|jstack\.commit\.hold)$/.test(name))
      config.push([name, value]);
    else if (/^(branch\.|credential\.|fetch\.|init\.|pull\.|push\.|remote\.(?!.*\.(?:promisor|partialclonefilter)$)|safe\.directory$)/.test(name)) continue;
    else if (/^(core\.(hookspath|repositoryformatversion)|extensions\.(objectformat|worktreeconfig)|jstack\.hooks\.chain)$/.test(name)) continue;
    else if (/^(core\.(bare|fsmonitor|untrackedcache|sparsecheckout|sparsecheckoutcone|splitindex)|commit\.gpgsign|submodule\.recurse)$/.test(name) && /^(false|no|off|0)$/i.test(value)) continue;
    else refuse(`Unsupported Git setting for unattended commits: ${name}`);
  }
  return { config, values };
}

function configEnv(config: Config): NodeJS.ProcessEnv {
  return Object.fromEntries([["GIT_CONFIG_COUNT", String(config.length)], ...config.flatMap(([key, value], i) =>
    [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])]);
}

/** The host has already checked the lease and approved snapshot and holds the station lock. */
export function stationCommit(grant: Extract<Grant, { mode: "station-write" }>, options: Options, signal: AbortSignal): string {
  signal.throwIfAborted();
  if (process.platform !== "darwin" || process.arch !== "arm64" || !stationName.test(grant.slice) || !oid.test(options.head))
    refuse("A current Apple Silicon station head is required");
  if (![options.git, options.nativeDir].every(isAbsolute)) refuse("The kitchen must supply absolute installed tool paths");
  const root = realpathSync(grant.root), bun = realpathSync(process.execPath), git = realpathSync(options.git);
  const nativeDir = realpathSync(options.nativeDir);
  const native = ["git-gate", "invariants", "jstack"].map(name => join(nativeDir, name));
  if ([git, bun, nativeDir, trusted].some(path => within(root, path)) || basename(git) !== "git" || git === "/usr/bin/git")
    refuse("Use trusted installed tools and the native Git binary, not the Git launcher");
  const station = join(root, ".stations", grant.slice), common = join(root, ".git"), admin = join(common, "worktrees", grant.slice);
  const branch = `refs/heads/slice/${grant.slice}`, index = join(admin, "index");
  if ([station, common, admin, join(common, "objects")].some(path => realpathSync(path) !== path) ||
      plain(join(station, ".git")).toString().trimEnd() !== `gitdir: ${admin}` ||
      plain(join(admin, "commondir")).toString().trimEnd() !== "../.." ||
      plain(join(admin, "gitdir")).toString().trimEnd() !== join(station, ".git"))
    refuse("Unsupported station Git layout");
  for (const path of ["shallow", "info/grafts", "objects/info/alternates", "objects/info/http-alternates"].map(path => join(common, path))
    .concat(["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer"].map(path => join(admin, path))))
    if (lstatSync(path, { throwIfNoEntry: false })) refuse(`Unsupported Git state: ${basename(path)}`);
  plain(join(common, "config"));
  const worktreeConfig = join(admin, "config.worktree");
  if (lstatSync(worktreeConfig, { throwIfNoEntry: false })) plain(worktreeConfig);
  const initialIndex = plain(index);
  const temp = mkdtempSync("/private/tmp/chipolata-commit-");
  try {
    const mirror = join(temp, "kitchen"), work = join(mirror, ".stations", grant.slice), mirrorGit = join(mirror, ".git");
    const mirrorIndex = join(mirrorGit, "worktrees", grant.slice, "index");
    const home = join(temp, "home"), scratch = join(temp, "tmp");
    for (const dir of [mirror, home, scratch]) mkdirSync(dir);
    const userHome = homedir(), xdg = process.env.XDG_CONFIG_HOME;
    if (xdg && !isAbsolute(xdg)) refuse("XDG_CONFIG_HOME must be absolute");
    for (const name of ["attributes", "ignore"]) {
      const source = join(xdg || join(userHome, ".config"), "git", name);
      if (!lstatSync(source, { throwIfNoEntry: false })) continue;
      const gitHome = join(home, ".config/git");
      mkdirSync(gitHome, { recursive: true });
      writeFileSync(join(gitHome, name), plain(source));
    }
    const env = {
      HOME: home, TMPDIR: scratch, PATH: `${dirname(git)}:${dirname(bun)}:/usr/bin:/bin`, LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1",
      GIT_TERMINAL_PROMPT: "0", JSTACK_NATIVE_DIR: nativeDir, GIT_AUTHOR_DATE: new Date().toISOString(),
    } satisfies NodeJS.ProcessEnv;
    const stableEnv = { ...env, GIT_COMMITTER_DATE: env.GIT_AUTHOR_DATE };
    const sandbox = (reads: string[], writes: string[], executables: string[]) => {
      const readable = [...system, dirname(dirname(git)), ...reads];
      const parents = new Set<string>();
      for (const entry of [...readable, bun, "/dev/null"])
        for (let path = dirname(entry); !parents.has(path); path = dirname(path)) parents.add(path);
      return [
        "(version 1)", "(deny default)", "(allow sysctl-read process-fork)",
        `(allow process-exec ${executables.join(" ")})`,
        // Git opens each ancestor while resolving a linked worktree. Never grant their subtrees.
        `(allow file-read* ${readable.map(subpath).join(" ")} ${[...parents, "/dev/null", "/dev/urandom", bun].map(literal).join(" ")})`,
        `(allow file-write* ${[...writes.map(subpath), literal("/dev/null")].join(" ")})`,
      ].join("\n");
    };
    const replica = sandbox([temp, trusted, nativeDir], [temp], [literal(git), literal(bun), ...native.map(literal), subpath("/usr/bin"), subpath("/bin"), subpath(mirror)]);
    const readOnly = sandbox([root, temp], [], [literal(git)]);
    const publish = sandbox([common, temp], [common], [literal(git)]);
    function run(cwd: string, command: string, args: string[], { profile, input, vars = stableEnv, status = [0] }: {
      profile?: string; input?: Buffer | string; vars?: NodeJS.ProcessEnv; status?: number[];
    } = {}): Buffer {
      signal.throwIfAborted();
      const out = profile
        ? spawnSync("/usr/bin/sandbox-exec", ["-p", profile, command, ...args], { cwd, input, env: vars, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 64 << 20 })
        : spawnSync(command, args, { cwd, input, env: vars, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 64 << 20 });
      if (out.status === null || !status.includes(out.status))
        refuse(out.error?.message ?? (out.stderr?.toString().trim().slice(-1500) ||
          `${basename(command)} exited ${out.status ?? out.signal ?? "without status"}`));
      return out.stdout;
    }
    const safe = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0"];
    const sourceGit = (cwd: string, ...args: string[]) =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(run(cwd, git, [...safe, ...args], { profile: readOnly })).trimEnd();
    const checkHead = () => {
      if (plain(join(admin, "HEAD")).toString().trimEnd() !== `ref: ${branch}` || sourceGit(station, "rev-parse", "--verify", "HEAD") !== options.head)
        refuse("The assigned station head changed");
      if (run(station, git, [...safe, "symbolic-ref", "-q", branch], { profile: readOnly, status: [0, 1] }).length)
        refuse("The station branch must not point to another ref");
    };
    checkHead();
    const systemAttributes = run(temp, git, ["var", "GIT_ATTR_SYSTEM"], {
      vars: { PATH: stableEnv.PATH, HOME: home, LC_ALL: "C", NODE_ENV: "development" },
    }).toString().trim();
    if (systemAttributes && lstatSync(systemAttributes, { throwIfNoEntry: false }))
      refuse("System-wide Git attributes are not supported for unattended commits");
    // git config is a data reader here: no includes are followed, and no hooks or helpers are dispatched.
    const discovered = run(station, git, ["config", "--no-includes", "--null", "--list"], {
      vars: { PATH: stableEnv.PATH, LC_ALL: "C", HOME: userHome, ...(xdg ? { XDG_CONFIG_HOME: xdg } : {}) },
    }).toString();
    const { config, values } = settings(discovered);
    const hookSetting = values.get("core.hookspath");
    if (!hookSetting) refuse("The station does not have the jstack Git gate configured");
    const hookDir = resolve(station, hookSetting);
    const gate = join(trusted, "git-hooks");
    const hookTop = dirname(hookDir), nativeLoader = "hooks/_native";
    if (basename(hookDir) !== "git-hooks" || !["kitchen", "jstack"].includes(basename(hookTop)) ||
        (dirname(hookTop) !== root && dirname(hookTop) !== station))
      refuse("The station needs the standard Git gate directory installed by jstack");
    if (realpathSync(hookDir) !== hookDir) refuse("The configured hook directory is linked");
    for (const name of wrapper) {
      const path = join(hookDir, name);
      if (!plain(path).equals(plain(join(gate, name))) || (!name.startsWith("_") && !(lstatSync(path).mode & 0o111)))
        refuse(`The configured ${name} hook is not the installed jstack hook`);
    }
    if (!plain(join(hookTop, nativeLoader)).equals(plain(join(trusted, nativeLoader)))) refuse("The configured jstack hook loader was changed");
    for (const name of ["post-index-change", "reference-transaction", "fsmonitor-watchman"])
      if (lstatSync(join(hookDir, name), { throwIfNoEntry: false })) refuse(`Unsupported direct Git hook: ${name}`);
    const chainSetting = values.get("jstack.hooks.chain");
    const chain = chainSetting === undefined ? join(common, "hooks") : resolve(station, chainSetting);
    if (!within(root, chain) || within(chain, hookTop) || chain === station ||
        (within(common, chain) && chain !== join(common, "hooks")))
      refuse("The chained Git hook directory must be a dedicated directory in the kitchen");
    const map = (path: string) => join(mirror, path.slice(root.length + 1));
    const gateCopy = map(hookDir);
    const chainCopy = map(chain);
    const chainStat = lstatSync(chain, { throwIfNoEntry: false });
    if (chainStat && (!chainStat.isDirectory() || realpathSync(chain) !== chain)) refuse("The chained Git hook directory is linked or is not a directory");
    const chained = chain !== hookDir && !!chainStat && wrapper.slice(0, 4).some(name => {
      const file = join(chain, name), stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) refuse(`Unsupported linked or special chained hook: ${name}`);
      return !!(stat && stat.mode & 0o111);
    });

    const scratchGit = (cwd: string, args: string[], vars = stableEnv, input?: Buffer | string) =>
      run(cwd, git, [...safe, ...args], { profile: replica, vars, input });
    scratchGit(mirror, ["init", "--quiet", "--template=", `--object-format=${options.head.length === 40 ? "sha1" : "sha256"}`]);
    const mainHead = sourceGit(root, "rev-parse", "--verify", "refs/heads/main^{commit}");
    if (!oid.test(mainHead)) refuse("The kitchen needs a current main commit");
    const wanted = new Set([mainHead, options.head]);
    const tracked = [[root, mirror], [station, work]].map(([from, to]) => {
      const paths = new Set<string>();
      for (const entry of sourceGit(from, "ls-files", "-v", "--stage", "-z").split("\0").filter(Boolean)) {
        const tab = entry.indexOf("\t");
        const file = /^H (?:100(?:644|755)|120000) ([a-f0-9]+) 0$/.exec(entry.slice(0, tab));
        if (!file || !oid.test(file[1]!)) refuse("Unmerged, sparse, specially marked or submodule indexes are not supported");
        paths.add(entry.slice(tab + 1));
        wanted.add(file[1]!);
      }
      return { from, to, paths };
    });
    // The mirror needs the two branches and staged blobs, not other stations' refs or loose objects.
    const seed = run(station, git, [...safe, "pack-objects", "--stdout", "--revs"],
      { profile: readOnly, input: [...wanted].join("\n") + "\n" });
    scratchGit(mirror, ["unpack-objects", "-q", "--strict"], stableEnv, seed);
    scratchGit(mirror, ["update-ref", "refs/heads/main", mainHead]);
    scratchGit(mirror, ["update-ref", branch, options.head]);
    scratchGit(mirror, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    scratchGit(mirror, ["worktree", "add", "--quiet", "--no-checkout", work, branch.slice("refs/heads/".length)]);
    writeFileSync(mirrorIndex, initialIndex);
    for (const name of ["exclude", "attributes"]) {
      const from = join(common, "info", name);
      if (!lstatSync(from, { throwIfNoEntry: false })) continue;
      mkdirSync(join(mirrorGit, "info"), { recursive: true });
      writeFileSync(join(mirrorGit, "info", name), plain(from));
    }
    const owned = (path: string) => grant.paths.some(entry => within(entry.replace(/^\.?\/+|\/+$/g, ""), path));
    for (const { from, to, paths } of tracked) {
      const fresh = sourceGit(from, "ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
      for (const path of fresh)
        if ((from === station && owned(path)) || /^(\.gitignore|\.gitattributes)$/.test(basename(path))) paths.add(path);
      for (const path of paths) if (path !== "kitchen.config") copyPath(from, to, path);
      const policy = join(from, "kitchen.config");
      const stat = lstatSync(policy, { throwIfNoEntry: false });
      if (stat) {
        const ownerPolicy = join(root, "kitchen.config");
        // jstack links the owner's ignored policy into the station. Copy its bytes, never the link.
        if (stat.isSymbolicLink() && (from !== station || realpathSync(policy) !== ownerPolicy))
          refuse("The station's kitchen.config must link to the main checkout's kitchen.config");
        writeFileSync(join(to, "kitchen.config"), plain(stat.isSymbolicLink() ? ownerPolicy : policy), { flag: "wx" });
      }
      const formal = ".scratch/formal/results.json";
      if (!paths.has(formal) && lstatSync(join(from, formal), { throwIfNoEntry: false })) {
        plain(join(from, formal));
        copyPath(from, to, formal);
      }
    }
    const brief = `${SENT}/${grant.slice}.md`;
    if (!plain(join(root, brief)).equals(Buffer.from(grant.brief))) refuse("The assigned station brief changed");
    if (!lstatSync(join(mirror, brief), { throwIfNoEntry: false })) copyPath(root, mirror, brief);
    for (const path of [...wrapper.map(name => `git-hooks/${name}`), nativeLoader]) {
      const dest = join(dirname(gateCopy), path);
      mkdirSync(dirname(dest), { recursive: true });
      if (realpathSync(dirname(dest)) !== dirname(dest)) refuse("The copied Git gate directory is linked");
      rmSync(dest, { force: true });
      writeFileSync(dest, plain(join(trusted, path)), { flag: "wx", mode: 0o700 });
    }
    // Run the same planner and explicit-path application used by the interactive kitchen.
    const committed = (verb: "plan" | "apply", chainPath: string, input?: string) => {
      const vars = { ...stableEnv, ...configEnv([...config, ["core.hooksPath", gateCopy], ["jstack.hooks.chain", chainPath],
        ["maintenance.auto", "false"], ["gc.auto", "0"]]) };
      const raw = run(work, bun, ["--config=/dev/null", "--no-install", "--no-env-file", "-e", driver, verb],
        { profile: replica, vars, input, status: [0, 1, 2, 3] });
      return JSON.parse(raw.toString()) as {
        exit: number; data: { commits?: Commit[]; held?: Held[]; made?: { sha: string }[]; refused?: { why: string } } | null;
        errors: { message: string }[];
      };
    };
    const proposal = committed("plan", "/dev/null");
    if (!proposal.data?.commits || !proposal.data.held) refuse(proposal.errors.map(e => e.message).join("\n"));
    const held = proposal.data.held.find(({ path }) => owned(path));
    if (held) refuse(`Owned path is held back (${held.why}): ${held.path}`);
    const commits = proposal.data.commits.map(({ message, paths, flagged }) => ({ message, paths: paths.filter(owned), flagged })).filter(c => c.paths.length);
    if (!commits.length) refuse("No changed files belong to the station");
    for (const { paths, flagged } of commits) {
      if (flagged) refuse(`The kitchen's commit rules do not place ${paths.join(", ")}`);
      if (paths.some(path => /^\.plans\/[^/]+\/cards\//.test(path))) refuse("Card commits require the kitchen's separate proof and signing path");
    }
    const plan = JSON.stringify({ commits });
    const apply = (chainPath: string) => {
      const out = committed("apply", chainPath, plan);
      const made = out.data?.made?.map(x => x.sha);
      if (out.exit !== 0 || made?.length !== commits.length || !made.every(sha => oid.test(sha)))
        refuse(out.data?.refused?.why || out.errors.map(e => e.message).join("\n") || "The configured Git gate refused the station commit");
      return made;
    };
    // Establish an independently gated result before project code can touch the disposable copy.
    const expected = apply("/dev/null");
    const sha = expected.at(-1)!;
    const nextIndex = plain(mirrorIndex);
    const pack = scratchGit(work, ["pack-objects", "--stdout", "--revs"], stableEnv, `${sha}\n^${options.head}\n`);
    if (chained) {
      // The real configured forwarding hooks run here. Accept no tree, message, or ancestry rewrite.
      mkdirSync(dirname(chainCopy), { recursive: true });
      cpSync(chain, chainCopy, objects);
      scratchGit(work, ["update-ref", branch, options.head, sha]);
      writeFileSync(mirrorIndex, initialIndex);
      const actual = apply(chainCopy);
      if (actual.some((id, i) => id !== expected[i])) refuse("The configured hook result does not match the independently gated commit tree and message");
    }

    const lock = `${index}.lock`;
    const fd = openSync(lock, "wx", lstatSync(index).mode & 0o777);
    let installed = false;
    try {
      checkHead();
      if (sourceGit(root, "rev-parse", "--verify", "refs/heads/main^{commit}") !== mainHead)
        refuse("Main changed while the Git gate was running");
      if (!plain(index).equals(initialIndex)) refuse("The station index changed while the Git gate was running");
      writeFileSync(fd, nextIndex);
      fsyncSync(fd);
      const realGit = (args: string[], input?: Buffer) => run(common, git, ["--git-dir", common, ...safe, ...args], { profile: publish, input });
      realGit(["unpack-objects", "-q", "--strict"], pack);
      realGit(["update-ref", "--no-deref", "-m", `commit: ${commits.at(-1)!.message}`, branch, sha, options.head]);
      renameSync(lock, index);
      installed = true;
    } finally {
      closeSync(fd);
      if (!installed) rmSync(lock, { force: true });
    }
    return sha;
  } catch (error) {
    signal.throwIfAborted();
    throw Refusal.from(error, "station-commit", "Inspect the station and its Git configuration before retrying. The station was not handed in.");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
