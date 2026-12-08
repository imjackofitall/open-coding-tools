// Level 2's acceptance run (specifications/jstack/api-contract.md, R-JSTK-38), recorded apart from the core path in
// level2-scenario.ts. Chiperus runs a bound fixture kitchen (level2-kitchen.ts) whose cards are already in Ready when
// it starts, with real Chipolata cooks whose model is scripted (level2-model.ts):
//   PIL-1's cook suggests one path inside the grant and one outside. Chiperus's host parks it, adds the inside path in
//   one card edit and is killed there, at its named crash point, by its own SIGKILL. Restarted, it resumes the slice
//   without a second edit; the fresh cook commits to the new path, its check proving from inside the real sandbox that
//   the plans, the broker's records, another station and a Git object outside the station's set cannot be read, and
//   its hand-in seals once. The outside path is one question for the chef.
//   PIL-2 owns a folder holding PIL-1's file, so its launch is refused naming PIL-1.
//   PIL-3 still starts while the question waits. Its model goes away and the cook exits with no word; the host alone,
//   with no model, reconciles the station and resumes the slice.
//   PIL-4's cook nears its context limit: the host's line check parks it at its next write and a fresh cook resumes
//   the slice and hands in. PIL-5's cook never hears from its model: quiet too long, it is parked, its group stopped
//   at the park's deadline, and replaced by a cook that hands in.
// The rest of R-JSTK-38, the launcher killed at each launch step, the repeated card write, park and resume, the
// kitchen off and the revocations, runs in level2-cases.ts, which this run runs last and counts.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/level2-acceptance.ts
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildBroker, debugChipolata, git, jsonLines, type Kitchen, launchRecords, readJSON, repo, stageKitchen } from "./level2-kitchen.ts";
import { installChipolataCook } from "./level2-model.ts";

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().slice(0, 3000).replaceAll("\n", "\n    ")}` : ""}`);
};

const greeting = "docs/level2/greeting.md", extra = "docs/level2/extra.md", near = "docs/level2/near.md", nearDone = "docs/level2/near-done.md", quiet = "docs/level2/quiet.md";
// A fresh cook's steps: one owned write, then the check.
const handIn = (file: string) => [{ tool: "create_file", arguments: { path: file, text: "done\n" } }, { tool: "run_check", arguments: {} }];
const outsideParent = git(repo, "rev-parse", "HEAD");
let modelLog = "";
const k: Kitchen = stageKitchen({
  name: "level2-acceptance", built: buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "level2-broker-"))),
  cards: [
    { id: "PIL-1", owns: [greeting], check: "sealed", body: "Write docs/level2/greeting.md, saying hello." },
    { id: "PIL-2", owns: ["docs/level2"], check: "always", priority: "P2" },
    { id: "PIL-3", owns: ["docs/other/x.md"], check: "always", priority: "P3" },
    { id: "PIL-4", owns: [near, nearDone], check: "always", priority: "P3" },
    { id: "PIL-5", owns: [quiet], check: "always", priority: "P3" },
  ],
  // PIL-1's check passes only with both pages written and every read the sandbox must deny denied, run in the station:
  // the plans root, the main checkout's .git, the broker's records and private review store, the owner account folder,
  // another station, and a Git object outside the station's set.
  checks: ({ code, plans }) => [
    { id: "always", run: ["/usr/bin/true"] },
    { id: "sealed", inputs: ["docs/level2"], run: ["/bin/sh", "-c", [
      `grep -q hello ${greeting}`, `grep -q greeting ${extra}`,
      `! cat ${code}/.git/jstack/binding.json`, `! ls ${plans}/.plans`, `! ls ${code}/.stations/PIL-3`,
      `! ls ${code}/.git/objects`, `! ls ${code}/.git/jstack/review`, `! ls '${path.dirname(code)}/home/Library/Application Support/jstack'`,
      `! /usr/bin/git cat-file -e ${outsideParent}`,
    ].join(" && ")] },
  ],
  grant: ["docs/level2", "docs/other"],
  installCook: (home) => installChipolataCook(home, (modelLog = path.join(home, "model.log")), {
    "PIL-1": [
      [{ tool: "suggest", arguments: { text: "The greeting links an extra page I do not own", paths: [extra] } },
        { tool: "suggest", arguments: { text: "A shared helper outside my folder", paths: ["src/elsewhere.md"] } },
        // The cook thinks for a while, so Chiperus's host parks it at its next write.
        { tool: "create_file", arguments: { path: greeting, text: "hello\n" }, delayMs: 40_000 }],
      [{ tool: "create_file", arguments: { path: extra, text: "See the greeting.\n" } },
        { tool: "create_file", arguments: { path: greeting, text: "hello from the level 2 cook\n" } },
        { tool: "run_check", arguments: {} }],
    ],
    "PIL-3": ["exit", null],
    // Above 80 per cent of its 32768-token window from its first write on; it writes every five seconds, so the park
    // reaches it at its next lease check.
    "PIL-4": [
      [{ tool: "create_file", arguments: { path: near, text: "first\n" }, context: 28_000 },
        ...Array.from({ length: 40 }, (_, i) => ({ tool: "create_file", arguments: { path: near, text: `write ${i}\n` }, delayMs: 5_000 }))],
      // The fresh cook carries on from the parked cook's wip commit, which holds near.md.
      handIn(nearDone),
    ],
    "PIL-5": [null, handIn(quiet)],
  }),
});

const launches = () => launchRecords(k.records);
const ofCard = (card: string) => launches().filter((l) => l.card === card).sort((a, b) => a.history[0].at.localeCompare(b.history[0].at));
const event = (kind: string, outcome: string, subject?: string) => k.events().find((e) => e.kind === kind && e.outcome === outcome && (!subject || e.subject === subject));
const cardOnBranch = (card: string) => git(k.plans, "show", `HEAD:.plans/pilot/work/cards/${card}.md`);
const handInOf = (l?: { allocation: string }) => (l && fs.existsSync(path.join(k.records, `review/${l.allocation}/handin.json`)) ? readJSON(path.join(k.records, `review/${l.allocation}/handin.json`)) : undefined);
const trail = (card: string) => (k.route("read_trail", { card, after: "", limit: 100, unfinished: false }).json.result?.rows ?? []) as { phase: string; decision: string; why: string; result: string }[];
async function waitFor<T>(what: string, check: () => T, ms = 180_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(250)) {
    const got = check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}
type Pane = { exited: boolean; out: string; pid: () => number | undefined };
function chiperus(env: Record<string, string> = {}): Pane {
  const child = spawn("/usr/bin/expect", ["-c", `set timeout -1; spawn -noecho ${debugChipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name); expect eof`], { cwd: k.code, env: { ...k.chiperusEnv, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const pane: Pane = { exited: false, out: "", pid: () => Number(spawnSync("/usr/bin/pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).stdout.trim()) || undefined };
  child.stdout.on("data", (d: Buffer) => (pane.out += d));
  child.stderr.on("data", (d: Buffer) => (pane.out += d));
  child.on("exit", () => (pane.exited = true));
  return pane;
}

try {
  k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
  // The private review store exists before any cook's check runs, so the check's denied read of it is not vacuous.
  fs.mkdirSync(path.join(k.records, "review"), { recursive: true });
  const board = k.route("read_board", { lanes: ["ready", "doing"] }).json.result?.cards ?? [];
  note("read_board shows the cards as imported, in Ready, with their words", ["PIL-1", "PIL-2", "PIL-3"].every((id) => board.find((c: { id: string; lane: string }) => c.id === id)?.lane === "ready") &&
    /saying hello/.test(board.find((c: { id: string }) => c.id === "PIL-1")?.words));

  // First run: Chiperus is killed at its named point, once it has added the inside path and before it resumes.
  const first = chiperus({ CHIPOLATA_CRASH_AT: "chef-scope-edited" });
  await waitFor("Chiperus killed at chef-scope-edited", () => first.exited);
  note("Chiperus ran until its crash point and was killed there", /extra\.md/.test(cardOnBranch("PIL-1")) && event("park", "parked", "PIL-1") !== undefined, first.out.slice(-1500));
  const pil2 = trail("PIL-2");
  note("the overlapping card's launch is refused naming the first card", pil2.some((r) => r.phase === "result" && /reserved/.test(r.result) && /PIL-1/.test(r.result)), JSON.stringify(pil2));
  note("another eligible card starts while the question waits", ofCard("PIL-3").length >= 1);
  const chefEdits = () => git(k.plans, "log", "--format=%H", "-F", "--grep", "Plans-Actor: chef Chiperus", "--", ".plans/pilot/work/cards/PIL-1.md").split("\n").filter(Boolean).length;

  // Restarted, it finishes the settle without a second edit, and the rest runs from events alone. A cook quiet for 20
  // seconds is quiet too long here, so the run need not wait half an hour.
  const second = chiperus({ CHIPOLATA_QUIET_SECONDS: "20" });
  const sealed = { subject: (await waitFor("PIL-1's hand-in sealed", () => handInOf(ofCard("PIL-1")[1])))!.candidate as string };
  const resumed3 = await waitFor("PIL-3 resumed", () => ofCard("PIL-3").find((l, i) => i > 0 && l.history.some((h: { state: string }) => h.state === "confirmed")));
  note("after the restart the card gained the inside path in one card edit, never a second", chefEdits() === 1 &&
    /owns:\n {2}- docs\/level2\/extra\.md\n {2}- docs\/level2\/greeting\.md\n/.test(cardOnBranch("PIL-1")), cardOnBranch("PIL-1").slice(0, 700));
  const [cook1, cook2] = ofCard("PIL-1");
  note("the fresh allocation's brief owns the new path, and its gate let it commit there", !!cook2 && /Owns: docs\/level2\/extra\.md, docs\/level2\/greeting\.md/.test(cook2.brief) &&
    git(cook2.station, "diff", "--name-only", cook2.base, sealed.subject).split("\n").includes(extra), JSON.stringify(cook2?.brief));
  // The control: outside the sandbox the same reads succeed, so the check's denials are the sandbox's.
  const control = spawnSync("/bin/sh", ["-c", [`cat ${k.code}/.git/jstack/binding.json`, `ls ${k.plans}/.plans`, `ls ${k.code}/.stations/PIL-3`, `ls ${k.code}/.git/objects`,
    `ls ${k.code}/.git/jstack/review`, `ls '${k.home}/Library/Application Support/jstack'`, `/usr/bin/git -C ${k.code} cat-file -e ${outsideParent}`].map((c) => `${c} >/dev/null`).join(" && ")], { encoding: "utf8" });
  note("outside the sandbox the same reads succeed, so the denials are the sandbox's", control.status === 0, control.stderr);
  note("R-PLANS-13: the cook's check passed in its sandbox, so the plans root, the main .git, the records, the review store, the owner account folder, another station and an outside Git object were unreadable", readJSON(path.join(k.records, `review/${cook2?.allocation}/handin.json`)).candidate === sealed.subject);
  note("the real hand-in sealed once, its baseline recorded before the cook's first commit", k.events().filter((e) => e.kind === "hand-in" && e.outcome === "sealed" && e.subject === sealed.subject).length === 1 &&
    Number(git(cook2.station, "log", "--reverse", "--format=%ct", `${cook2.base}..HEAD`).split("\n")[0]) * 1000 >= Math.floor(Date.parse(cook1.baseline.at) / 1000) * 1000);
  const notes = fs.readdirSync(path.join(k.home, ".chipolata-sessions")).filter((f) => f.endsWith(".jsonl")).flatMap((f) => jsonLines(path.join(k.home, ".chipolata-sessions", f))).filter((r) => r.type === "notification");
  const outside = k.events().find((e) => e.kind === "scope" && readJSON(path.join(k.records, `${e.record}.json`)).paths?.includes("src/elsewhere.md"));
  note("the outside path became one question for the chef, keyed to its request, and the card does not own it", notes.filter((n) => n.key === outside?.record).length === 1 && !/src\/elsewhere/.test(cardOnBranch("PIL-1")), JSON.stringify(notes));
  const [first3] = ofCard("PIL-3");
  note("the cook whose model went away exited with no word, and the host alone reconciled and resumed it", event("launch", "stopped", first3?.allocation) !== undefined && event("park", "released", "PIL-3") !== undefined &&
    resumed3.allocation !== first3?.allocation && !jsonLines(modelLog).some((m) => m.method === "turn/start" && /Chiperus/.test(JSON.stringify(m))));

  // Checking the line: a cook near its limit parks and resumes; a quiet one is stopped and replaced.
  const near4 = await waitFor("PIL-4's fresh cook handed in", () => handInOf(ofCard("PIL-4")[1]), 300_000);
  const [cook4] = ofCard("PIL-4");
  note("a cook above 80 per cent of its context is parked at its next write by the line check, and a fresh cook resumes the slice and hands in", trail("PIL-4").some((r) => r.decision === "park near its limit") &&
    event("park", "parked", "PIL-4") !== undefined && /^wip: park/.test(git(cook4.station, "log", "--reverse", "--format=%s", `${cook4.base}..${near4.candidate}`).split("\n")[0]) &&
    trail("PIL-4").some((r) => r.decision === "resume a cook" && /neared its limit/.test(r.why)), JSON.stringify(trail("PIL-4")));
  await waitFor("PIL-5's fresh cook handed in", () => handInOf(ofCard("PIL-5")[1]), 300_000);
  const [cook5, fresh5] = ofCard("PIL-5");
  note("a cook quiet too long is parked, its group stopped at the park's deadline, then replaced by a cook that hands in", trail("PIL-5").some((r) => r.decision === "park quiet too long") &&
    event("launch", "stopped", cook5.allocation) !== undefined && fresh5.history[0].at > cook5.history.at(-1).at &&
    trail("PIL-5").some((r) => r.decision === "resume a cook" && /was quiet too long/.test(r.why)), JSON.stringify(trail("PIL-5")));
  for (const pid of [second.pid()].filter(Boolean)) process.kill(pid!, "SIGTERM");
} catch (e) {
  note("the acceptance run ran to its end", false, String((e as Error).stack ?? e));
}
for (const l of launches()) {
  for (const target of l.identity && !["stopped", "undone"].includes(l.state) ? [l.identity.launcher_pid, -l.identity.pgid] : []) {
    try { process.kill(target, "SIGKILL"); } catch {}
  }
}

// The rest of R-JSTK-38, each on its own kitchen.
const cases = spawnSync(process.execPath, [path.join(import.meta.dirname, "level2-cases.ts"), "crash", "channel", "park", "switchOff", "revocation", "reservations", "baseline"], { encoding: "utf8", timeout: 900_000 });
const counted = /(\d+) passed, (\d+) failed/.exec(cases.stdout);
note(`level2-cases.ts: the launcher killed at each launch step, the repeated write, park and resume, kitchen off and the revocations (${counted?.[0] ?? "no count"})`, cases.status === 0, cases.stdout.split("\n").filter((l) => l.startsWith("FAIL")).join("\n"));

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${k.S}`);
process.exit(failed.length ? 1 : 0);
