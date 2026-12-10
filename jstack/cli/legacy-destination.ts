import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { installationDir } from "./entry.ts";
import { stationName } from "./station-lock.ts";

type DestinationRequest = { kind: "code" | "plans"; root: string; ref: string };
type Destination = DestinationRequest & { common: string; device: string; inode: string };
export type ManagedDestinationStatus = { state: "protected"; destination: Destination } | { state: "unmanaged" } | { state: "unverifiable" };
export type LegacyLandingFence = (root: string, slice: string) => string;

const absolute = (value: unknown): value is string => typeof value === "string" && path.isAbsolute(value) && path.normalize(value) === value && !/[\x00-\x1f]/.test(value);
const decimal = (value: unknown): value is string => typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
const branch = (value: unknown): value is string => typeof value === "string" && value.startsWith("refs/heads/") &&
  value.slice(11).split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock")) &&
  !/[\x00-\x20\x7f~^:?*\[\\]|\.\.|@\{/.test(value) && !value.endsWith(".");

const inventoryName = "managed-destinations.json";
const inventoryLimit = 1 << 20;

function hostPresent(dir: string, owner: number): boolean {
  if (!absolute(dir) || dir === path.dirname(dir)) throw new Error("invalid fixed host directory");
  const ancestors = [dir];
  while (ancestors.at(-1) !== "/") ancestors.push(path.dirname(ancestors.at(-1)!));
  // Walk from / so a missing child below a symlink or hostile parent is not
  // accepted as an uninstalled host.
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const fi = lstatSync(ancestors[i], { throwIfNoEntry: false });
    if (!fi) return false;
    if (!fi.isDirectory() || (fi.mode & 0o022) !== 0 || (fi.uid !== owner && fi.uid !== 0) ||
        (i === 0 && (fi.uid !== owner || (fi.mode & 0o077) !== 0))) {
      throw new Error("inventory host directory is not private and host-owned");
    }
  }
  return true;
}

function readInventory(file: string, owner: number): Destination[] {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const fi = fstatSync(fd);
    if (!fi.isFile() || fi.uid !== owner || (fi.mode & 0o077) !== 0 || fi.size > inventoryLimit) throw new Error("inventory must be a private regular file");
    const value: unknown = JSON.parse(readFileSync(fd, "utf8"));
    if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
        !("destinations" in value) || !Array.isArray(value.destinations)) throw new Error("inventory is not a version 1 snapshot");
    return value.destinations.map((row: unknown) => {
      if (!row || typeof row !== "object" || !("kind" in row) || !(row.kind === "code" || row.kind === "plans") ||
          !("root" in row) || !absolute(row.root) || !("common" in row) || !absolute(row.common) ||
          !("device" in row) || !decimal(row.device) || !("inode" in row) || !decimal(row.inode) || !("ref" in row) || !branch(row.ref)) {
        throw new Error("inventory contains an invalid managed destination");
      }
      return { kind: row.kind, root: row.root, common: row.common, device: row.device, inode: row.inode, ref: row.ref };
    });
  } finally {
    closeSync(fd);
  }
}

function inventory(dir = installationDir()): Destination[] {
  const owner = userInfo().uid;
  return hostPresent(dir, owner) ? readInventory(path.join(dir, inventoryName), owner) : [];
}

let gitPath: string | undefined;
function trustedGit(): string {
  if (process.platform !== "darwin") return "/usr/bin/git";
  if (gitPath) return gitPath;
  // Resolve the active developer directory once; the Git shim can start Xcode on every call.
  const result = spawnSync("/usr/bin/xcode-select", ["-p"], {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: "production" }, encoding: "utf8", timeout: 3000,
  });
  const directory = result.stdout?.trim();
  if (result.status !== 0 || !absolute(directory) || directory === "/") {
    throw new Error("could not locate trusted Git in Xcode or the Command Line Tools");
  }
  return gitPath = path.join(directory, "usr/bin/git");
}

function git(root: string, args: string[], missing = false): string {
  const result = spawnSync(trustedGit(), ["--no-optional-locks", "--no-replace-objects", "--no-lazy-fetch", "-c", "core.hooksPath=/dev/null", "-C", root, ...args], {
    env: { NODE_ENV: "production", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "" },
    encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20,
  });
  if (result.error || (result.status !== 0 && !(missing && result.status === 1 && result.stdout === ""))) {
    throw new Error("could not inspect the legacy destination with trusted Git");
  }
  return result.stdout;
}

function matchDestination(rows: Destination[], root: string, optional: boolean): Destination | undefined {
  const registeredPath = rows.find(row => row.root === root);
  if (registeredPath) return registeredPath; // A replaced .git at a registered path is still protected.
  if (optional && !lstatSync(path.join(root, ".git"), { throwIfNoEntry: false })) return;
  const canonical = realpathSync(root);
  const alias = rows.find(row => row.root === canonical);
  if (alias) return alias;
  const checkout = checkoutIdentity(canonical);
  return rows.find(row => row.common === checkout.common || (row.device === checkout.device && row.inode === checkout.inode));
}

function checkoutIdentity(canonical: string) {
  const [top, gitdir, end, ...extra] = git(canonical, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]).split("\n");
  if (top !== canonical || !absolute(gitdir) || end !== "" || extra.length) throw new Error("could not bind legacy Git checkout identity");
  const common = realpathSync(gitdir);
  const fi = lstatSync(common, { bigint: true });
  if (!fi.isDirectory()) throw new Error("legacy Git common path is not a directory");
  return { common, device: String(fi.dev), inode: String(fi.ino) };
}

// Host maintenance only. The owner must drain old writers and keep them
// quiesced until publication; this is not a sandbox for the owning UID.
export function provisionManagedDestinations(dir: string, mode: "initialise" | "add", requests: readonly DestinationRequest[]) {
  const owner = userInfo().uid;
  if (!hostPresent(dir, owner)) throw new Error("create the private owner installation directory first");
  const file = path.join(dir, inventoryName);
  const marker = file + ".initialised";
  const lock = file + ".lock";
  const dirFD = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    closeSync(openSync(lock, "wx", 0o600));
    try {
      const first = mode === "initialise";
      if (first && lstatSync(file, { throwIfNoEntry: false })) throw new Error("owner inventory already exists");
      const rows = first ? [] : readInventory(file, owner);
      if (!first && !lstatSync(marker).isFile()) throw new Error("owner inventory was not initialised");
      const existing = rows.length;
      for (const { kind, root, ref } of requests) {
        if ((kind !== "code" && kind !== "plans") || !absolute(root) || realpathSync(root) !== root || !branch(ref)) {
          throw new Error("owner inventory requires a canonical checkout and a full local branch");
        }
        const identity = checkoutIdentity(root);
        if (git(root, ["symbolic-ref", "-q", ref], true) || git(root, ["cat-file", "-t", ref]) !== "commit\n") {
          throw new Error("owner inventory requires a direct commit branch");
        }
        const row = rows.find(r => r.root === root || r.common === identity.common ||
          (r.device === identity.device && r.inode === identity.inode));
        if (row) {
          if (row.kind === kind && row.root === root && row.ref === ref && row.common === identity.common &&
              row.device === identity.device && row.inode === identity.inode) continue;
          throw new Error("owner inventory already protects this path or Git repository with a different binding");
        }
        rows.push({ kind, root, ref, ...identity });
      }
      if (!first && rows.length === existing) return;
      const data = Buffer.from(JSON.stringify({ version: 1, destinations: rows }) + "\n");
      if (data.length > inventoryLimit) throw new Error("owner inventory exceeds its size limit");
      if (first) {
        // Never infer a fresh roster after a lost snapshot or an interrupted
        // first publication. Until owner recovery, readers stay closed.
        closeSync(openSync(marker, "wx", 0o600));
        fsyncSync(dirFD);
      }
      const temporary = `${file}.${randomUUID()}.tmp`;
      const fd = openSync(temporary, "wx", 0o600);
      let published = false;
      try {
        try {
          writeFileSync(fd, data);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(temporary, file);
        published = true;
        fsyncSync(dirFD);
      } finally {
        if (!published) unlinkSync(temporary);
      }
    } finally {
      unlinkSync(lock);
    }
  } finally {
    closeSync(dirFD);
  }
}

function managedDestination(rows: Destination[], root: string, slice: string): Destination | undefined {
  if (!rows.length) return;
  const destination = matchDestination(rows, root, false);
  if (destination) return destination;
  const modules = new Set<string>();
  const collect = (entries: string) => {
    for (const item of entries.split("\0")) {
      if (!item.startsWith("160000 ")) continue;
      const tab = item.indexOf("\t");
      const child = path.resolve(root, item.slice(tab + 1));
      if (tab < 0 || !child.startsWith(root + path.sep)) throw new Error("invalid legacy submodule path");
      modules.add(child);
    }
  };
  collect(git(root, ["ls-files", "--stage", "-z"]));
  // Legacy landing may touch an existing checkout for a new gitlink, not
  // just submodules that happen to be in the current index.
  for (const ref of ["refs/heads/main", `refs/heads/slice/${slice}`]) {
    const tree = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`], true).trim();
    if (tree) {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error("invalid legacy tree identity");
      collect(git(root, ["ls-tree", "-r", "-z", tree]));
    }
  }
  for (const child of modules) {
    const destination = matchDestination(rows, child, true);
    if (destination) return destination;
  }
}

// Denial lookups do not authenticate or authorise writes for either repository.
export function managedDestinationStatus(root: string, dir?: string): ManagedDestinationStatus {
  try {
    if (!absolute(root)) return { state: "unverifiable" };
    const rows = inventory(dir);
    const destination = rows.length ? matchDestination(rows, root, false) : undefined;
    return destination ? { state: "protected", destination } : { state: "unmanaged" };
  } catch {
    return { state: "unverifiable" };
  }
}

export function legacyLandingRefusal(root: string, slice: string, dir?: string): string {
  try {
    if (!absolute(root) || !stationName.test(slice)) throw new Error("invalid legacy destination");
    const rows = inventory(dir);
    const entry = managedDestination(rows, root, slice);
    return entry ? `Legacy landing cannot write managed ${entry.kind} destination ${entry.root} (${entry.ref})` : "";
  } catch {
    return "Legacy landing cannot prove an unmanaged destination from the host inventory";
  }
}
