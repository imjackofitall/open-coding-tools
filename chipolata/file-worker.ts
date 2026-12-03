import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { isAbsolute, join, sep } from "node:path";

const limit = 1024 * 1024;
const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const snapshot = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function withSource<T>(file: string, work: (fd: number, stat: Stats) => T): T {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected a regular, unlinked file");
    return work(fd, stat);
  } finally {
    closeSync(fd);
  }
}

function read(file: string, maxBytes = limit) {
  return withSource(file, (fd, stat) => {
    if (stat.size > maxBytes) throw new Error(maxBytes === limit ? "File exceeds 1 MiB" : "File exceeds discovery read limit");
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size !== stat.size) throw new Error("File changed while being read");
    return { bytes: bytes.subarray(0, size), mode: stat.mode & 0o777 };
  });
}

const skippedDirectory = /^(?:node_modules|vendor|dist|build|coverage|\.next|\.nuxt|\.turbo|\.cache|target)$/i;
type Ignore = { base: string; pattern: RegExp; include: boolean; directory: boolean };

function ignoreRules(text: string, base: string): Ignore[] {
  const rules: Ignore[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trimEnd();
    if (!line || line.startsWith("#") || line.length > 256 || /[\\[\]]/.test(line) || (line.match(/[?*]/g)?.length ?? 0) > 8) continue;
    const include = line.startsWith("!");
    if (include) line = line.slice(1);
    const directory = line.endsWith("/");
    if (directory) line = line.slice(0, -1);
    const anywhere = !line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    const glob = line.replace(/\*\*\/|\*\*|\*|\?|[.+^$(){}|]/g, token =>
      token === "**/" ? "(?:.*/)?" : token === "**" ? ".*" : token === "*" ? "[^/]*" : token === "?" ? "[^/]" : `\\${token}`);
    rules.push({ base, pattern: new RegExp(`${anywhere ? "(?:^|/)" : "^"}${glob}$`), include, directory });
    if (rules.length >= 128) break;
  }
  return rules;
}

function discover(action: "list" | "search", root: string, scope: string, protection: string, query: string) {
  const protectedPath = new RegExp(protection, "i");
  const entries: { path: string; kind: "file" | "directory" }[] = [];
  const matches: { path: string; snapshot: string; total: number; lines: { line: number; text: string }[] }[] = [];
  let truncated = false;
  let remainingEntries = 2048;
  let remainingBytes = 8 * limit;
  let remainingOutput = 18 * 1024;
  let remainingHits = 40;

  function permitted(path: string) {
    return !protectedPath.test(join(root, path)) &&
      !path.split(sep).some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".stations" ||
        /^\.chipolata-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) || /[\x00-\x1f\x7f]/.test(part));
  }

  function canonical(path: string) {
    const file = path ? join(root, path) : root;
    // Seatbelt also denies protected paths and anything outside the workspace.
    if (realpathSync(file) !== file) throw new Error("Discovery requires an unlinked workspace path");
    return file;
  }

  function rulesAt(path: string, inherited: Ignore[]) {
    const relative = join(path, ".gitignore");
    if (!permitted(relative)) return inherited;
    const file = join(root, relative);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 8192 || stat.size > remainingBytes) return inherited;
    const maxBytes = Math.min(8192, remainingBytes);
    try {
      const bytes = read(canonical(relative), maxBytes).bytes;
      remainingBytes -= bytes.length;
      canonical(relative);
      return inherited.concat(ignoreRules(decode(bytes), path));
    } catch {
      return inherited;
    }
  }

  function ignored(path: string, directory: boolean, rules: Ignore[]) {
    let skip = false;
    for (const rule of rules) {
      const relative = rule.base ? path.slice(rule.base.length + 1) : path;
      if ((!rule.directory || directory) && rule.pattern.test(relative)) skip = !rule.include;
    }
    return skip;
  }

  function searchFile(path: string, file: string, size: number) {
    if (size > limit) return;
    if (size > remainingBytes) {
      truncated = true;
      return;
    }
    const maxBytes = Math.min(limit, remainingBytes);
    let bytes: Buffer;
    let lines: string[];
    try {
      bytes = read(file, maxBytes).bytes;
      remainingBytes -= bytes.length;
      canonical(path);
      if (bytes.includes(0)) return;
      lines = decode(bytes).match(/[^\n]*\n|[^\n]+/g) ?? [];
    } catch {
      return;
    }
    const hits: { line: number; text: string }[] = [];
    for (const [index, text] of lines.entries()) {
      if (text.length > 2048 || Buffer.byteLength(text) > 2048 || !text.includes(query)) continue;
      const hit = { line: index + 1, text };
      const cost = Buffer.byteLength(JSON.stringify(hit)) + 32 + (hits.length ? 0 : Buffer.byteLength(JSON.stringify(path)) + 150);
      if (!remainingHits || cost > remainingOutput) {
        truncated = true;
        break;
      }
      remainingOutput -= cost;
      remainingHits--;
      hits.push(hit);
    }
    if (hits.length) matches.push({ path, snapshot: snapshot(bytes), total: lines.length, lines: hits });
  }

  function walk(path: string, inherited: Ignore[]) {
    const file = canonical(path);
    const rules = rulesAt(path, inherited);
    const children: string[] = [];
    const dir = opendirSync(file);
    try {
      for (let entry; (entry = dir.readSync());) {
        if (!remainingEntries) {
          truncated = true;
          break;
        }
        remainingEntries--;
        if (entry.isDirectory() || entry.isFile()) children.push(join(path, entry.name));
      }
    } finally {
      dir.closeSync();
    }
    canonical(path);
    for (const child of children.sort()) {
      if (!permitted(child)) continue;
      const stat = lstatSync(join(root, child), { throwIfNoEntry: false });
      const directory = stat?.isDirectory() ?? false;
      if ((directory ? skippedDirectory.test(child.slice(child.lastIndexOf(sep) + 1)) : !(stat?.isFile() && stat.nlink === 1)) ||
          ignored(child, directory, rules)) continue;
      if (action === "list") {
        const entry = { path: child, kind: directory ? "directory" as const : "file" as const };
        const cost = Buffer.byteLength(JSON.stringify(entry)) + 2;
        if (entries.length === 100 || cost > remainingOutput) {
          truncated = true;
          break;
        }
        remainingOutput -= cost;
        entries.push(entry);
      } else {
        if (!remainingHits || remainingOutput < 256) {
          truncated = true;
          break;
        }
        if (directory) walk(child, rules);
        else searchFile(child, canonical(child), stat!.size);
      }
    }
  }

  if (scope === ".") walk("", []);
  else {
    if (isAbsolute(scope) || !permitted(scope)) throw new Error("Protected or invalid discovery path");
    const file = canonical(scope);
    const stat = lstatSync(file);
    let parent = "";
    let rules = rulesAt(parent, []);
    const parts = scope.split(sep);
    for (const [index, part] of parts.entries()) {
      parent = join(parent, part);
      const directory = index < parts.length - 1 || stat.isDirectory();
      if ((directory && skippedDirectory.test(part)) || ignored(parent, directory, rules))
        return action === "list" ? { entries, truncated } : { matches, truncated };
      if (index < parts.length - 1) rules = rulesAt(parent, rules);
    }
    if (stat.isDirectory()) walk(scope, rules);
    else if (action === "search" && stat.isFile() && stat.nlink === 1) searchFile(scope, file, stat.size);
    else throw new Error("Expected an eligible directory or source file");
  }
  return action === "list" ? { entries, truncated } : { matches, truncated };
}

function checkSnapshot(root: string, protection: string, paths: readonly string[]) {
  const protectedPath = new RegExp(protection, "i");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let remainingBytes = 64 * limit;
  let remainingEntries = 8192;
  function bounded(ok: boolean) {
    if (!ok) throw new Error("Check snapshot exceeds the 8192-entry or 64 MiB limit; declare narrower check paths");
  }
  function canonical(file: string) {
    if (realpathSync(file) !== file) throw new Error("Check snapshot requires unlinked workspace paths");
  }
  function record(...entry: (string | number)[]) {
    hash.update(JSON.stringify(entry) + "\n");
  }
  function digest(file: string) {
    return withSource(file, (fd, stat) => {
      bounded(stat.size <= remainingBytes);
      const content = createHash("sha256");
      let size = 0;
      while (size <= stat.size) {
        const n = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - size + 1), null);
        if (!n) break;
        content.update(buffer.subarray(0, n));
        size += n;
      }
      const after = fstatSync(fd);
      if (size !== stat.size || after.ctimeMs !== stat.ctimeMs || after.mtimeMs !== stat.mtimeMs)
        throw new Error("File changed during the check snapshot");
      remainingBytes -= size;
      return { content: content.digest("hex"), mode: stat.mode & 0o777 };
    });
  }
  function walk(path: string, file: string, stat: Stats) {
    canonical(file);
    if (stat.isFile()) {
      const { content, mode } = digest(file);
      canonical(file);
      record("file", path, mode, content);
      return;
    }
    if (!stat.isDirectory()) throw new Error("Check snapshot requires a regular file or directory");
    record("directory", path);
    const children: string[] = [];
    const dir = opendirSync(file);
    try {
      for (let entry; (entry = dir.readSync());) {
        bounded(--remainingEntries >= 0);
        if (entry.name.toLowerCase() !== ".stations" && (entry.isDirectory() || entry.isFile()) &&
            !protectedPath.test(join(file, entry.name))) children.push(entry.name);
      }
    } finally {
      dir.closeSync();
    }
    canonical(file);
    for (const child of children.sort()) {
      const next = join(file, child);
      walk(join(path, child), next, lstatSync(next));
    }
  }
  for (const path of [...new Set(paths)].sort()) {
    let file = root;
    let stat: Stats | undefined = lstatSync(root);
    if (path !== ".") {
      for (const part of path.split(sep)) {
        if (!stat) break;
        if (!stat.isDirectory()) throw new Error("Check snapshot requires unlinked directory parents");
        canonical(file);
        file = join(file, part);
        stat = lstatSync(file, { throwIfNoEntry: false });
      }
    }
    if (stat) walk(path, file, stat);
    else record("missing", path);
  }
  return hash.digest("hex");
}

const [action, file, expected, temporary] = process.argv.slice(2);
if (!file) throw new Error("Invalid file operation");
if (action === "list" || action === "search") {
  if (!expected || !temporary) throw new Error("Invalid discovery operation");
  process.stdout.write(JSON.stringify(discover(action, file, expected, temporary, action === "search" ? decode(readFileSync(0)) : "")));
} else if (action === "check-snapshot" && expected) {
  const paths: string[] = JSON.parse(decode(readFileSync(0)));
  process.stdout.write(checkSnapshot(file, expected, paths));
} else if (action === "read") {
  process.stdout.write(read(file).bytes);
} else if (action === "write" && expected && temporary) {
  function current() {
    try { return read(file!); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  const existing = current();
  if ((existing ? snapshot(existing.bytes) : "new") !== expected) process.exit(3);
  const next = readFileSync(0);
  if (next.length > limit) throw new Error("Write exceeds 1 MiB");
  writeFileSync(temporary, next, { mode: existing?.mode ?? 0o644, flag: "wx" });
  let stale = false;
  try {
    const latest = current();
    stale = (latest ? snapshot(latest.bytes) : "new") !== expected;
    if (!stale) renameSync(temporary, file);
  } catch (e) {
    unlinkSync(temporary);
    throw e;
  }
  if (stale) {
    unlinkSync(temporary);
    process.exit(3);
  }
} else throw new Error("Invalid file operation");
