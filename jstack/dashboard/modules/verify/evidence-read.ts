// Reads a claim's evidence for the page, on the server: a file's last lines, an image as a data URL,
// or a commit's summary. Only files inside the repo, links resolved; nothing is written.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Written } from "../../core/contract";
import { evidenceOf } from "./evidence";

const run = promisify(execFile);
const LINES = 40;
const BYTES = 16_384;
const IMAGE_BYTES = 3_000_000;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml" };

/** `text`: the file's last 40 lines (at most 16 KB), the image as a data URL, or `git show --stat`. */
export async function readEvidence(root: string, evidence: string): Promise<Written> {
  const e = evidenceOf(evidence);
  if (e.kind === "url") return { ok: false, why: "a link opens in its own tab" };
  if (e.kind === "commit") {
    try {
      const { stdout } = await run("git", ["show", "--stat", "--no-color", "--format=%h %s%n%an, %cr", e.sha, "--"], { cwd: root, timeout: 5_000, maxBuffer: 1_000_000 });
      return { ok: true, text: stdout.slice(0, BYTES) };
    } catch {
      return { ok: false, why: `no commit ${e.sha} in this repo` };
    }
  }
  const base = fs.realpathSync(root);
  let file: string;
  try {
    file = fs.realpathSync(path.resolve(base, e.path));
  } catch {
    return { ok: false, why: `${e.path} is missing` };
  }
  const rel = path.relative(base, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, why: `${e.path} is outside the repo` };
  const stat = fs.statSync(file);
  if (!stat.isFile()) return { ok: false, why: `${e.path} is a folder` };
  if (e.image) {
    if (stat.size > IMAGE_BYTES) return { ok: false, why: `${e.path} is over 3 MB; open it yourself` };
    const ext = path.extname(file).slice(1).toLowerCase();
    return { ok: true, text: `data:${MIME[ext]};base64,${fs.readFileSync(file).toString("base64")}` };
  }
  const size = Math.min(stat.size, BYTES);
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf, 0, size, stat.size - size);
  } finally {
    fs.closeSync(fd);
  }
  if (buf.includes(0)) return { ok: false, why: `${e.path} is not text` };
  const lines = buf.toString("utf8").replace(/\n$/, "").split("\n");
  // A cut first line is half a line: drop it, unless the whole file fitted.
  if (stat.size > size) lines.shift();
  return { ok: true, text: lines.slice(-LINES).join("\n") };
}
