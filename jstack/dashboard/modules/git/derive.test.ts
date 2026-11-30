// GIT-1 against real git: a throwaway kitchen with a remote, a submodule and a worktree, read
// through the module's own commands. Then a failed or odd command shows as failed, never as clean.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { now, register, setRoot } from "../../core/sources/run";
import { commands, derive, git, parseWorktrees } from "./index";

const dir = fileURLToPath(new URL("../../../../.scratch/test/m3-git/", import.meta.url));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Cook", GIT_AUTHOR_EMAIL: "cook@example.invalid", GIT_COMMITTER_NAME: "Cook", GIT_COMMITTER_EMAIL: "cook@example.invalid" };
const g = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "protocol.file.allow=always", "-c", "init.defaultBranch=main", ...args], { cwd: dir + cwd, env, stdio: "pipe" });
const ran = (stdout: string, code = 0) => ({ done: true as const, code, stdout, stderr: code ? "fatal: not a git repository" : "", at: 1 });

describe("git derive", () => {
  it("GIT-1 shows a dirty tree, a moved submodule pointer, unpushed commits and a worktree", async () => {
    rmSync(dir, { recursive: true, force: true });
    for (const d of ["sub", "remote.git", "kitchen"]) mkdirSync(dir + d, { recursive: true });
    g("sub", "init");
    writeFileSync(`${dir}sub/a`, "a\n");
    g("sub", "add", "a");
    g("sub", "commit", "-m", "sub one");
    g("remote.git", "init", "--bare");
    g("kitchen", "init");
    writeFileSync(`${dir}kitchen/README`, "one\n");
    g("kitchen", "add", "README");
    g("kitchen", "commit", "-m", "first");
    g("kitchen", "submodule", "add", `${dir}sub`, "core/sub");
    g("kitchen", "commit", "-m", "add sub");
    g("kitchen", "remote", "add", "origin", `${dir}remote.git`);
    g("kitchen", "push", "-u", "origin", "main");
    g("kitchen", "commit", "--allow-empty", "-m", "not pushed");
    writeFileSync(`${dir}kitchen/README`, "two\n");
    writeFileSync(`${dir}kitchen/new`, "new\n");
    writeFileSync(`${dir}kitchen/core/sub/b`, "b\n");
    g("kitchen/core/sub", "add", "b");
    g("kitchen/core/sub", "commit", "-m", "sub two");
    g("kitchen", "worktree", "add", "-b", "feature", `${dir}wt`);

    setRoot(`${dir}kitchen`);
    register(commands);
    const [status, worktrees, tips, log, submodules, here] = await Promise.all(["git-status", "git-worktrees", "git-tips", "git-log", "git-submodules", "git-here"].map((n) => now(n)));
    const mod = git({ remote: "origin" });
    const s = mod.derive({ status: status!, worktrees: worktrees!, tips: tips!, log: log!, submodules: submodules!, here: here! });

    // README, the untracked file and the submodule's moved pointer.
    expect(s.head).toEqual({ ok: true, value: expect.objectContaining({ branch: "main", upstream: "origin/main", onRemote: true, ahead: 1, behind: 0, uncommitted: 3 }) });
    expect(s.submodules).toEqual({ ok: true, value: [expect.objectContaining({ path: "core/sub", state: "moved" })] });
    // Each worktree by its folder's name; only the checkout the display reads is marked, wherever it is in the list.
    expect(s.worktrees.ok && s.worktrees.value.map((w) => [w.name, w.here, w.branch, typeof w.committed])).toEqual([["kitchen", true, "main", "number"], ["wt", false, "feature", "number"]]);
    expect(parseWorktrees((worktrees as { stdout: string }).stdout, (tips as { stdout: string }).stdout, `${dir}wt`).map((w) => w.here)).toEqual([false, true]);
    expect(s.commits.ok && s.commits.value.map((c) => c.subject)).toEqual(["not pushed", "add sub", "first"]);
    expect(mod.badge?.(s)).toBe(3);
    expect(mod.tile?.(s)).toEqual({ label: "main", value: "3 uncommitted, 1 unpushed, 1 submodule off", tone: "warn" });

    // The remote comes from the config: tracking another one is said, not counted.
    const other = git({ remote: "upstream" }).text(git({ remote: "upstream" }).derive({ status: status!, worktrees: worktrees!, tips: tips!, log: log!, submodules: submodules!, here: here! }));
    expect(other).toContainEqual(["remote", "tracks origin/main, not upstream (last fetch)"]);
  }, 20_000);

  it("GIT-1 shows a failed or odd command as failed, naming it, never as a clean tree", () => {
    const ok = ran("");
    for (const status of [ran("", 128), ran("nonsense\n")]) {
      const s = derive("origin", { status, worktrees: ok, tips: ok, log: ok, submodules: ok, here: ok });
      expect(s.head).toMatchObject({ ok: false, pending: false, command: "git status --porcelain=v2 --branch" });
      expect(git({ remote: "origin" }).badge?.(s)).toBe("failed");
    }
    const s = derive("origin", { status: ok, worktrees: ok, tips: ran("", 1), log: ok, submodules: ran("?? weird\n"), here: ok });
    expect(s.worktrees).toMatchObject({ ok: false, command: expect.stringContaining("log --no-walk --all") });
    expect(s.submodules).toMatchObject({ ok: false, command: "git submodule status" });
  });
});
