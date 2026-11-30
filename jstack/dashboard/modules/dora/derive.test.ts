// DORA-1 on a tiny repo with set dates, read through the module's own git argv: each key in tags
// mode and in merges mode. Then time to restore from CI runs, and a failed read never shows as zero.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CommandSpec, Ran } from "../../core/contract";
import { dora } from "./index";

const dir = fileURLToPath(new URL("../../../../.scratch/test/g3-dora/repo/", import.meta.url));
const DAY = 86_400_000;
// Whole seconds, since git keeps seconds. Git's own --since reads the real clock, so dates sit near it.
const NOW = Math.floor(Date.now() / 1000) * 1000;
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Cook", GIT_AUTHOR_EMAIL: "cook@example.invalid", GIT_COMMITTER_NAME: "Cook", GIT_COMMITTER_EMAIL: "cook@example.invalid" };
const at = (daysAgo: number) => {
  const date = `@${(NOW - daysAgo * DAY) / 1000} +0000`;
  return { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
};
const g = (daysAgo: number, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd: dir, env: at(daysAgo), stdio: "pipe" });
const commit = (daysAgo: number, subject: string) => {
  writeFileSync(`${dir}file`, `${subject}\n`);
  g(daysAgo, "add", "file");
  g(daysAgo, "commit", "-m", subject);
};
const tag = (daysAgo: number, name: string) => g(daysAgo, "tag", "-a", name, "-m", name);
const run = (spec: CommandSpec): Ran => {
  const [file, ...args] = spec.argv;
  return { done: true, code: 0, stdout: execFileSync(file!, args, { cwd: dir, env, encoding: "utf8" }), stderr: "", at: NOW };
};
const ran = (stdout: string, code = 0): Ran => ({ done: true, code, stdout, stderr: code ? "fatal: bad revision" : "", at: NOW });
const gitInputs = ({ commands }: { commands: Record<"dora-deploys" | "dora-graph", CommandSpec> }) => ({ deploys: run(commands["dora-deploys"]), graph: run(commands["dora-graph"]), now: NOW });

describe("dora derive", () => {
  it("DORA-1 computes each key from tags, and from merges to main", () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    g(200, "init");
    commit(101, "zero");
    tag(100, "v0.9"); // before the window: ships "zero", so v1.0 does not count it again
    commit(30, "one");
    tag(29, "v1.0");
    g(29, "tag", "release-1"); // does not match ^v\d: not a deploy
    commit(20, "two");
    commit(19, "three");
    tag(18, "v1.1");
    g(17, "revert", "--no-edit", "HEAD"); // a day after v1.1: it failed
    g(11, "switch", "-c", "feature");
    commit(10, "feature work");
    g(9, "switch", "main");
    g(9, "merge", "--no-ff", "-m", "Merge feature", "feature");
    tag(8, "v1.2");
    commit(7, "fix(ui): button"); // a day after v1.2: it failed
    commit(1.5, "four");
    tag(1, "v1.3"); // its two days are not over: left out of the rate

    const tags = dora();
    const s = tags.module.derive(gitInputs(tags));
    expect(s.keys.ok).toBe(true);
    if (!s.keys.ok) return;
    const k = s.keys.value;
    // v1.0, v1.1, v1.2 and v1.3 in 12 weeks, in weeks 7, 9, 10 and 11 counting from 0.
    expect(k.weeks.map((w) => w.v)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1]);
    expect(k.perWeek).toBe(0.3);
    // Hours from each change to its first deploy: 24; 48, 24; revert 216, feature 48 (the merge is not a change); fix 144, four 12.
    expect(k.deploys.map((d) => [d.name, d.changes, d.leadHours, d.failed, d.cause])).toEqual([
      ["v1.3", 2, 78, null, null],
      ["v1.2", 2, 132, true, "fix(ui): button"],
      ["v1.1", 2, 36, true, 'Revert "three"'],
      ["v1.0", 1, 24, false, null],
    ]);
    expect(k.leadHours).toBe(48);
    expect([k.failed, k.decided]).toEqual([2, 3]);
    expect(tags.module.record?.(s)).toEqual({ "dora.deploysPerWeek": 0.3, "dora.leadTimeHours": 48, "dora.changeFailurePct": 67 });
    expect(tags.module.tile?.(s)).toMatchObject({ tone: "warn", metric: { value: 0.3, trend: k.weeks, good: "up" } });

    // Merges to main: the one merge is the deploy and ships everything before it.
    const merges = dora({ deploys: "merges" });
    const m = merges.module.derive(gitInputs(merges));
    expect(m.keys.ok && m.keys.value.deploys.map((d) => [d.name.length, d.changes, d.failed])).toEqual([[7, 6, true]]);
    // zero 2208, one 504, two 264, three 240, revert 192, feature 24: the middle two are 240 and 264.
    expect(m.keys.ok && m.keys.value.leadHours).toBe(252);
  }, 20_000);

  it("DORA-1 measures time to restore from CI runs, and says when it is not measured", () => {
    const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
    const runs = [
      ["failure", 100], ["success", 99], // restored before the window: left out
      ["success", 10], ["failure", 9], ["failure", 8.5], ["cancelled", 8.4], ["success", 8], // 24 h from the first failure
      ["failure", 3], ["success", 2.5], // 12 h
      ["failure", 1 / 24], // failing now
    ].map(([conclusion, days]) => ({ conclusion, updatedAt: iso(days as number) }));
    const built = dora({ ci: "ci-runs" });
    const empty = ran("");
    const s = built.module.derive({ deploys: empty, graph: empty, now: NOW, ci: ran(JSON.stringify(runs)) });
    expect(s.restore).toEqual({ ok: true, value: { hours: 18, incidents: 2, open: NOW - DAY / 24 } });
    expect(built.module.record?.(s)).toMatchObject({ "dora.restoreHours": 18 });
    expect(built.module.tile?.(s)).toMatchObject({ tone: "" }); // no deploys: quiet, not ok

    const odd = built.module.derive({ deploys: empty, graph: empty, now: NOW, ci: ran("{}") });
    expect(odd.restore).toMatchObject({ ok: false, pending: false, command: "ci-runs" });

    const none = dora().module;
    const n = none.derive({ deploys: empty, graph: empty, now: NOW });
    expect(n.restore).toBeNull();
    expect(none.text(n)).toContainEqual(["time to restore", "Not measured: no CI"]);
    expect(none.record?.(n)).not.toHaveProperty("dora.restoreHours");
  });

  it("DORA-1 shows a failed or odd git read as failed, naming the command, never as zero deploys", () => {
    const { module } = dora({ deploys: "merges", branch: "trunk" });
    for (const deploys of [ran("", 128), ran("nonsense\n")]) {
      const s = module.derive({ deploys, graph: ran(""), now: NOW });
      expect(s.keys).toMatchObject({ ok: false, pending: false, command: expect.stringMatching(/^git log --first-parent --merges .* trunk --$/) });
      expect(module.badge?.(s)).toBe("failed");
      expect(module.tile?.(s)).toEqual({ label: "DORA", value: "failed", tone: "bad" });
      expect(module.record?.(s)).toEqual({});
    }
  });
});
