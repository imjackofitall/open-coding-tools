// Evidence opens inline: a log's last lines, an image as a data URL, a commit's summary. Nothing outside
// the repo is read, through `..`, an absolute path or a link.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { evidenceOf } from "./evidence";
import { readEvidence } from "./evidence-read";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "verify-"));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "verify-out-"));
afterAll(() => [root, outside].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

fs.mkdirSync(path.join(root, "logs"));
fs.writeFileSync(path.join(root, "logs/test.txt"), Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
fs.writeFileSync(path.join(root, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "link.txt"));

describe("evidenceOf", () => {
  it("tells a link, a commit and a file apart", () => {
    expect(evidenceOf("https://example.com/a.png?x=1")).toEqual({ kind: "url", href: "https://example.com/a.png?x=1", image: true });
    expect(evidenceOf("commit:d818ab8")).toEqual({ kind: "commit", sha: "d818ab8" });
    expect(evidenceOf("d818ab8")).toEqual({ kind: "commit", sha: "d818ab8" });
    expect(evidenceOf(".scratch/shot.PNG")).toEqual({ kind: "file", path: ".scratch/shot.PNG", image: true });
  });
});

describe("readEvidence", () => {
  it("gives a text file's last 40 lines", async () => {
    const r = await readEvidence(root, "logs/test.txt");
    expect(r.ok && r.text?.split("\n")).toEqual(Array.from({ length: 40 }, (_, i) => `line ${i + 61}`));
  });

  it("gives an image as a data URL", async () => {
    expect(await readEvidence(root, "shot.png")).toEqual({ ok: true, text: "data:image/png;base64,iVBORw==" });
  });

  it("reads nothing outside the repo", async () => {
    for (const p of ["../x.txt", path.join(outside, "secret.txt"), "link.txt"]) {
      const r = await readEvidence(root, p);
      expect(r.ok).toBe(false);
    }
    expect(await readEvidence(root, "link.txt")).toEqual({ ok: false, why: "link.txt is outside the repo" });
    expect(await readEvidence(root, "nope.txt")).toEqual({ ok: false, why: "nope.txt is missing" });
    expect(await readEvidence(root, "logs")).toEqual({ ok: false, why: "logs is a folder" });
  });

  it("summarises a commit, and says when there is none", async () => {
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("add", "logs");
    git("commit", "-qm", "Add the test log");
    const sha = git("rev-parse", "HEAD").trim();
    const r = await readEvidence(root, sha);
    expect(r.ok && r.text).toMatch(/^\w{7,} Add the test log\nt, .*\n[\s\S]*logs\/test\.txt/);
    expect(await readEvidence(root, "abcdef0")).toEqual({ ok: false, why: "no commit abcdef0 in this repo" });
  });
});
