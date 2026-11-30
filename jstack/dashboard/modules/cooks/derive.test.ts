// What can mislead the chef: a stray folder shown with the main checkout's changes, a stuck cook not
// put first, a missing source shown as "no stations", a folder find would take as an option. One test
// runs the real commands on a throwaway repo, so the argv and the parsers agree.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cooks, derive, type CooksAdapter } from "./index";

const A: CooksAdapter = { stations: "stations", leases: ".git/ps/leases", staleSeconds: 600 };
const ran = (stdout: string, code = 0, stderr = "") => ({ done: true as const, code, stdout, stderr, at: 1 });
const NOW = Date.parse("2026-11-30T10:00:00Z");
const T = NOW / 1000 - 300;

const worktrees = ran(
  ["worktree /k\nHEAD aaa\nbranch refs/heads/main", "worktree /k/stations/one\nHEAD bbbbbbbbbb\nbranch refs/heads/slice/one", "worktree /k/stations/two\nHEAD ccc\nbranch refs/heads/slice/two", "worktree /elsewhere/x\nHEAD ddd\ndetached", ""].join("\n\n"),
);
const sweep = ran(
  ["stations/one", "1 .M N... 100644 100644 100644 a b f.ts", "? new.txt", `# commit.time ${T}`,
   "stations/two", `# commit.time ${T - 60}`,
   "stations/stray", "1 .M N... 100644 100644 100644 a b main-file.ts", `# commit.time ${T}`, ""].join("\n"),
);
const lease = (slice: string, beatMinAgo: number, state = "held") =>
  `.git/ps/leases/${slice}.json\n${JSON.stringify({ slice, state, holder: `${slice}-1`, harness: "claude", heartbeat: new Date(NOW - beatMinAgo * 60_000).toISOString() })}`;

describe("cooks derive", () => {
  it("never shows a folder git does not list with the main checkout's changes, and puts stuck cooks first", () => {
    // The first lease file lacks its last newline: the next path line still splits.
    const s = derive(A, { worktrees, sweep, leases: ran(`${lease("two", 30)}${lease("one", 1)}\n`), now: NOW });
    expect(s.rows.map((r) => [r.name, r.needs])).toEqual([
      ["two", "Stuck: no heartbeat for 30 min"],
      ["stray", "Not a git worktree"],
      ["one", null],
    ]);
    expect(s.rows[1]).toMatchObject({ dirty: null, untracked: null, committed: null });
    expect(s.rows[2]).toMatchObject({ branch: "slice/one", head: "bbbbbbbb", dirty: 1, untracked: 1, committed: T * 1000, lease: { state: "held", holder: "one-1" } });
    const { module } = cooks(A);
    expect(module.badge?.(s)).toBe(2);
  });

  it("says a long-stuck lease's age in days, and why git shows nothing for a station with no folder", () => {
    const s = derive(A, { worktrees, sweep, leases: ran(`${lease("gone", 29 * 1440)}\n`), now: NOW });
    const gone = s.rows.find((r) => r.name === "gone");
    expect(gone).toMatchObject({ needs: "Stuck: no heartbeat for 29 days", unread: "No folder stations/gone/: the lease names a station that does not exist." });
    expect(s.rows.find((r) => r.name === "one")?.unread).toBeNull();
  });

  it("flags a lease that is not JSON or not a lease, never reads it as free", () => {
    const leases = ran([".git/ps/leases/a.json\n{nope", '.git/ps/leases/b.json\n{"state":"busy"}', '.git/ps/leases/c.json\n{"state":"held","holder":7}', '.git/ps/leases/d.json\n{"state":"free","busy":{"since":"x"}}', ""].join("\n"));
    const s = derive(A, { worktrees, sweep, leases, now: NOW });
    const needs = Object.fromEntries(s.rows.map((r) => [r.name, r.needs]));
    expect(needs).toMatchObject({ a: "Lease unreadable: not JSON", b: "Lease unreadable: not a lease (needs state free, held or done)", c: expect.stringContaining("not a lease"), d: expect.stringContaining("not a lease") });
  });

  it("says the lease folder is missing, naming it, and still lists the stations", () => {
    const s = derive(A, { worktrees, sweep, leases: ran("", 1, "find: .git/ps/leases: No such file or directory"), now: NOW });
    expect(s.leases).toEqual({ file: ".git/ps/leases/*.json", why: expect.stringContaining("does not exist") });
    expect(s.rows.map((r) => r.name).sort()).toEqual(["one", "stray", "two"]);
    expect(cooks(A).module.badge?.(s)).toBe(1); // only the stray folder
  });

  it("shows a failed git read as failed, never as no stations", () => {
    const s = derive(A, { worktrees: ran("", 128, "fatal: not a git repository"), sweep, now: NOW });
    expect(s.missing).toEqual([{ file: "git worktree list --porcelain", why: "git exited 128: fatal: not a git repository" }]);
    expect(s.rows.every((r) => r.needs === null)).toBe(true); // no worktree list: no claim about any folder
    expect(cooks(A).module.badge?.(s)).toBe("failed");
  });

  it("reads no stations folder as no stations, but a station git still lists there as gone", () => {
    const none = ran("", 1, "find: stations: No such file or directory\n");
    const main = ran("worktree /k\nHEAD aaa\nbranch refs/heads/main\n");
    const s = derive({ ...A, leases: null }, { worktrees: main, sweep: none, now: NOW });
    expect([s.missing, s.rows]).toEqual([[], []]);
    expect(cooks(A).module.badge?.(s)).toBeNull();
    const gone = derive({ ...A, leases: null }, { worktrees, sweep: none, now: NOW });
    expect(gone.rows.map((r) => r.needs)).toEqual(["Folder gone", "Folder gone"]);
  });

  it("refuses a folder find would read as an option or that leaves the repo", () => {
    for (const stations of ["-delete", "../other", "a/../../b", "/abs"]) expect(() => cooks({ ...A, stations })).toThrow(/inside the repo/);
  });
});

describe("cooks commands on a real repo", () => {
  const dir = path.resolve(import.meta.dirname, "../../../../.scratch/test/cooks", String(process.pid));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("reads branch, last commit, changes and leases through the allowlisted argv", () => {
    fs.mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    fs.writeFileSync(path.join(dir, ".gitignore"), "stations/\n");
    git("add", ".");
    git("commit", "-qm", "first");
    git("worktree", "add", "-q", "stations/one", "-b", "slice/one");
    fs.writeFileSync(path.join(dir, "stations/one/a.txt"), "changed\n");
    fs.writeFileSync(path.join(dir, "stations/one/new.txt"), "new\n");
    fs.mkdirSync(path.join(dir, "stations/stray"));
    fs.mkdirSync(path.join(dir, ".git/ps/leases"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git/ps/leases/one.json"), JSON.stringify({ slice: "one", state: "free", holder: "" }));

    const { commands } = cooks(A);
    const run = (name: string) => {
      const [file, ...args] = commands[name]!.argv;
      return ran(execFileSync(file!, args, { cwd: dir, encoding: "utf8" }));
    };
    const s = derive(A, { worktrees: run("cooks-worktrees"), sweep: run("cooks-sweep"), leases: run("cooks-leases"), now: Date.now() });
    const one = s.rows.find((r) => r.name === "one");
    expect(one).toMatchObject({ branch: "slice/one", dirty: 1, untracked: 1, needs: null, lease: { state: "free" } });
    expect(Date.now() - one!.committed!).toBeLessThan(60_000);
    expect(s.rows.find((r) => r.name === "stray")).toMatchObject({ needs: "Not a git worktree", dirty: null });
    expect(s.missing).toEqual([]);
  });
});
