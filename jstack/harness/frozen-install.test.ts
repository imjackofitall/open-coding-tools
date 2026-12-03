import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, globSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, posix, relative, sep } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
// Every platform name Bun 1.4.5 accepts: `bun install --os x`, `--cpu x` and `--libc x` list them.
const bunPlatforms = {
  os: ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"],
  cpu: ["arm", "arm64", "ia32", "mips", "mipsel", "ppc", "ppc64", "s390", "s390x", "x32", "x64"],
  libc: ["glibc", "musl"],
};
const platformFields = ["os", "cpu", "libc"] as const;
type Dependencies = Partial<Record<typeof dependencyFields[number], Record<string, string>>>;
type Manifest = Dependencies & {
  name?: string;
  version?: string;
  workspaces?: string[];
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};
type NpmPackage = Manifest & Partial<Record<typeof platformFields[number], string[]>> & {
  integrity?: string;
  resolved?: string;
  link?: boolean;
  hasInstallScript?: boolean;
};
type BunMetadata = Dependencies & Partial<Record<typeof platformFields[number], string | string[]>> & {
  optionalPeers?: string[];
  hasInstallScript?: boolean;
};
type BunPackage = [id: string, registry?: string, metadata?: BunMetadata, integrity?: string];

const repo = fileURLToPath(new URL("../../", import.meta.url));
const input = join(repo, "jstack", "harness", "fixtures", "frozen-install");
const json = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8"));

// A negation excludes its name; positive entries, if present, restrict the allowlist.
const selects = (list: string[], name: string) =>
  !list.includes(`!${name}`) && (list.every(entry => entry.startsWith("!")) || list.includes(name));

function resolveSlot(slots: Map<string, string>, dir: string, name: string): string | null {
  for (let p = dir || "."; ; p = posix.dirname(p)) {
    const resolved = slots.get(posix.join(p, "node_modules", name));
    if (resolved) return resolved;
    if (p === ".") return null;
  }
}

test("the Bun import preserves npm resolutions and platform decisions, and records the one optional peer it binds", () => {
  const npm = json<{ packages: Record<string, NpmPackage> }>(join(input, "npm-lock.json")).packages;
  // The generated Bun lock is JSON with trailing commas. Leave quoted strings intact.
  const bun: { workspaces: Record<string, Manifest & BunMetadata>; packages: Record<string, BunPackage> } =
    JSON.parse(readFileSync(join(repo, "bun.lock"), "utf8")
      .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[\]}])/g, token => token === "," ? "" : token));
  const root = json<Manifest & { workspaces: string[] }>(join(repo, "package.json"));
  const workspaces = ["", ...globSync(root.workspaces.map(pattern => `${pattern}/package.json`), { cwd: repo })
    .map(path => path.slice(0, -"/package.json".length).split(sep).join("/"))].sort();
  assert.deepEqual(Object.keys(npm).filter(path => !path.startsWith("node_modules/")).sort(), workspaces);
  assert.deepEqual(Object.keys(bun.workspaces).sort(), workspaces);

  const npmSlots = new Map<string, string>();
  for (const [path, pkg] of Object.entries(npm)) {
    if (!path.startsWith("node_modules/")) continue;
    const name = pkg.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    npmSlots.set(path, `${name}@${pkg.link ? `workspace:${pkg.resolved}` : pkg.version}`);
  }
  const bunPackages = new Map(Object.entries(bun.packages).map(([key, entry]) => [
    `node_modules/${key.match(/(?:@[^/]+\/)?[^/]+/g)!.join("/node_modules/")}`, entry,
  ]));
  const bunSlots = new Map([...bunPackages].map(([path, [id]]) => [path, id]));
  const bunPaths = new Map([...bunSlots].map(([path, id]) => [id, path]));
  assert.deepEqual([...bunSlots.values()].sort(), [...npmSlots.values()].sort());

  assert.equal(bunPaths.size, bunSlots.size, "comparing edges requires unique package identities");
  const differences: Record<string, unknown> = {};
  function compare(from: string, to: string, before: Manifest, after: BunMetadata) {
    const optionalPeers = Object.keys(before.peerDependencies ?? {})
      .filter(name => before.peerDependenciesMeta?.[name]?.optional).sort();
    assert.deepEqual([...(after.optionalPeers ?? [])].sort(), optionalPeers, `${from}: optional peers`);
    for (const field of dependencyFields) {
      assert.deepEqual(after[field], before[field], `${from}: ${field}`);
      for (const name of Object.keys(before[field] ?? {})) {
        const expected = resolveSlot(npmSlots, from, name);
        const actual = resolveSlot(bunSlots, to, name);
        if (actual !== expected) differences[`${from}:${field}:${name}`] = [expected, actual];
      }
    }
  }

  for (const path of workspaces) {
    const manifest = path ? json<Manifest>(join(repo, path, "package.json")) : root;
    const locked = npm[path];
    for (const field of ["name", "version", "workspaces", "peerDependenciesMeta", ...dependencyFields] as const) {
      assert.deepEqual(locked[field], manifest[field], `${path || "."}: ${field} differs from npm lock`);
    }
    const workspace = bun.workspaces[path];
    assert.equal(workspace.name, locked.name, path);
    assert.equal(workspace.version, locked.version, path);
    compare(path, path, locked, workspace);
  }

  for (const [path, id] of npmSlots) {
    const pkg = npm[path];
    const dest = bunPaths.get(id)!;
    const [, registry, metadata, integrity] = bunPackages.get(dest)!;
    if (pkg.link) continue;
    const name = id.slice(0, id.lastIndexOf("@"));
    const tarball = `https://registry.npmjs.org/${name}/-/${posix.basename(name)}-${pkg.version}.tgz`;
    assert.equal(registry || tarball, pkg.resolved, `${id}: source`);
    assert.ok(integrity, `${id}: no integrity`);
    assert.equal(integrity, pkg.integrity, `${id}: integrity`);
    assert.ok(metadata, `${id}: no metadata`);
    assert.equal(Boolean(metadata.hasInstallScript), Boolean(pkg.hasInstallScript), `${id}: install script flag`);
    compare(path, dest, pkg, metadata);
    for (const field of platformFields) {
      const before = pkg[field] ?? [];
      const value = metadata[field];
      const after = typeof value === "string" ? [value] : value ?? [];
      // Bun writes "none" for selectors with no supported names. Compare decisions, not spellings.
      if (bunPlatforms[field].some(name => selects(after, name) !== selects(before, name))) {
        differences[`${path}:${field}`] = [before, after];
      }
    }
  }
  // Nunjucks's internal watch option is unused here: Eleventy leaves it off and uses its own compatible watcher.
  assert.deepEqual(differences, json(join(input, "npm-import-differences.json")));
});

const scratch = mkdtempSync(join(tmpdir(), "frozen-install-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function fixture(name: string) {
  const root = join(scratch, name);
  cpSync(input, root, { recursive: true });
  const app = join(root, "packages", "app");
  cpSync(join(app, "package.input.json"), join(app, "package.json"));
  return root;
}

function install(cwd: string) {
  const cli = join(repo, "jstack", "harness", "frozen-install.ts");
  return spawnSync(process.execPath, [cli], { cwd, encoding: "utf8" });
}

function fixtureGraph(root: string) {
  const app = join(root, "packages", "app", "package.json");
  const resolve = createRequire(app).resolve;
  const realRoot = realpathSync(root);
  return {
    workspaces: Object.fromEntries(["frozen-app", "frozen-shared"].map(name => [
      name, relative(realRoot, realpathSync(join(root, "node_modules", name))).split(sep).join("/"),
    ])),
    appDependencies: Object.fromEntries(Object.keys(json<Manifest>(app).dependencies!).map(name => {
      const pkg = json<Manifest>(resolve(`${name}/package.json`));
      return [name, `${pkg.name}@${pkg.version}`];
    })),
  };
}

test("two clean frozen installs produce the saved workspace graph without running lifecycle scripts", () => {
  const expected = json(join(input, "expected-graph.json"));
  const lock = readFileSync(join(input, "bun.lock"));
  for (const name of ["first", "second"]) {
    const root = fixture(name);
    const result = install(root);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fixtureGraph(root), expected);
    assert.deepEqual(readFileSync(join(root, "bun.lock")), lock);
  }
});

test("frozen install refuses a removed workspace dependency without changing the lock", () => {
  const root = fixture("stale");
  cpSync(join(input, "stale-app.json"), join(root, "packages", "app", "package.json"));
  const result = install(root);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /lockfile had changes, but lockfile is frozen/i);
  assert.deepEqual(readFileSync(join(root, "bun.lock")), readFileSync(join(input, "bun.lock")));
  assert.equal(existsSync(join(root, "node_modules", "frozen-app")), false);
});

test("frozen install requires the saved Bun lock", () => {
  const root = fixture("missing-lock");
  rmSync(join(root, "bun.lock"));
  const result = install(root);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /needs bun\.lock/);
  assert.equal(existsSync(join(root, "node_modules", "frozen-app")), false);
});
