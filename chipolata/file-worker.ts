import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

const limit = 1024 * 1024;
const [action, file, expected, temporary] = process.argv.slice(2);
if (!file || (action !== "read" && (action !== "write" || !expected || !temporary))) throw new Error("Invalid file operation");

let fd: number | undefined;
try {
  fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
} catch (e) {
  if (action !== "write" || expected !== "new" || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
}
let mode = 0o644;
let contents: Buffer | undefined;
if (fd !== undefined) {
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected a regular, unlinked file");
    if (stat.size > limit) throw new Error("File exceeds 1 MiB");
    mode = stat.mode & 0o777;
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size !== stat.size) throw new Error("File changed while being read");
    contents = bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}
if (action === "read") {
  process.stdout.write(contents!);
} else {
  const current = contents ? createHash("sha256").update(contents).digest("hex") : "new";
  if (current !== expected) process.exit(3);
  const next = readFileSync(0);
  if (next.length > limit) throw new Error("Write exceeds 1 MiB");
  writeFileSync(temporary!, next, { mode, flag: "wx" });
  try {
    renameSync(temporary!, file);
  } catch (e) {
    unlinkSync(temporary!);
    throw e;
  }
}
