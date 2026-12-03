import { randomUUID } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Refusal } from "./refusal.ts";

export type CheckOutput = { status: number; stdout: string; stderr: string };
export type Check = (signal: AbortSignal) => Promise<CheckOutput>;
const namePattern = /^[a-z][a-z0-9-]{0,31}$/;
const logId = /^[a-f0-9-]{36}$/;
const outputLimit = 1024 * 1024;
const clean = (text: string) => stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

export function checkCommands(values: readonly string[] = []) {
  const commands = new Map<string, string>();
  for (const value of values) {
    const split = value.indexOf("=");
    const named = split > 0 && namePattern.test(value.slice(0, split));
    const name = named ? value.slice(0, split) : "default";
    const command = named ? value.slice(split + 1).trim() : value.trim();
    if (!command || commands.has(name) || commands.size === 8)
      throw new Refusal("invalid-check", "Checks must be non-empty, uniquely named and limited to eight", "Launch with --check 'NAME=COMMAND'; names can use lowercase letters, digits and hyphens.");
    commands.set(name, command);
  }
  return commands;
}

export function checkLogs(directory: string, sessionId: string) {
  const folder = join(directory, `${sessionId}.logs`);
  const unavailable = (reason: string) => new Refusal("log-unavailable", reason, "Use a log ID returned by a check in this session.");
  function folderExists(make = false) {
    if (make) mkdirSync(folder, { recursive: true, mode: 0o700 });
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw unavailable("Check log folder is not private");
    return true;
  }
  return {
    spill({ stdout, stderr }: CheckOutput) {
      const count = Buffer.byteLength(stdout) + Buffer.byteLength(stderr);
      if (count > outputLimit + 3) throw unavailable("Check output exceeds the approved log limit");
      folderExists(true);
      if (readdirSync(folder).length >= 64) throw unavailable("This session has retained 64 check logs");
      const id = randomUUID();
      writeFileSync(join(folder, `${id}.json`), JSON.stringify({ stdout, stderr }), { flag: "wx", mode: 0o600 });
      return { id, bytes: count };
    },
    read(id: string, stream: "stdout" | "stderr", first: number, last: number) {
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last - first >= 80)
        throw new Refusal("log-range", "Read between 1 and 80 log lines at a time", "Choose an inclusive line range from the log preview.");
      if (!logId.test(id) || !folderExists()) throw unavailable("Check log was not found");
      let fd: number;
      try { fd = openSync(join(folder, `${id}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw unavailable("Check log was not found");
        throw error;
      }
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > (outputLimit + 3) * 6 + 28)
          throw unavailable("Check log is not a private regular file");
        const text = JSON.parse(readFileSync(fd, "utf8"))[stream] as string;
        const lines = text.split("\n");
        let remaining = 3000;
        const selected: string[] = [];
        for (let i = first - 1; i < Math.min(last, lines.length) && remaining > 0; i++) {
          const line = clean(lines[i]!);
          selected.push(line.length > remaining ? `${line.slice(0, remaining)}…` : line);
          remaining -= line.length + 1;
        }
        return { id, stream, first, lines: selected, total: lines.length };
      } finally { closeSync(fd); }
    },
  };
}

export type CheckLogs = ReturnType<typeof checkLogs>;
export function checkPreview(output: CheckOutput, logs?: CheckLogs) {
  const stdout = clean(output.stdout), stderr = clean(output.stderr);
  const log = (output.stdout || output.stderr) && logs ? logs.spill(output) : undefined;
  return {
    status: output.status, stdoutTail: stdout.slice(-1600), stderrTail: stderr.slice(-1600), log,
    ...(output.status !== 0 && stderr.length > 1600 ? { stderrHead: stderr.slice(0, 400) } : {}),
    ...(output.status !== 0 && !output.stderr && stdout.length > 1600 ? { stdoutHead: stdout.slice(0, 400) } : {}),
  };
}
