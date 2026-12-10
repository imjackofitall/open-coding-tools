// Level 3's acceptance, R-JSTK-39: one kitchen at level 3 with Chiperus running its host alone, from events, with no
// model connected (R-CHEF-14), and stand-in writing and reviewing cooks that do what their plans say. A two-slice card,
// PIL-1, and a card on other paths, PIL-3, run at once; PIL-2 shares PIL-1's paths and waits. Main moves under slice
// a's first candidate, wrong verdicts are refused, Chiperus is killed after main moves and before the landing is
// recorded, a check on main fails and holds main, only the fix lands while it holds, and the card goes to Done only
// once Chiperus has verified it on its move to Review (R-CHEF-5). The rest of R-JSTK-40 runs from level3-cases.ts.
// Needs: Go 1.27.4, Bun 1.4.5, the Nodeterm canvas (run from a Nodeterm terminal), `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/level3-acceptance.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBroker, git, jsonLines, launchRecords, type Pane, readJSON } from "./level2-kitchen.ts";
import { GATES, plan, stageLevel3, touch, until } from "./level3-kitchen.ts";

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().slice(0, 2500).replaceAll("\n", "\n    ")}` : ""}`);
};

const [a, b, other] = ["docs/level2/PIL-1.md", "docs/level2/PIL-1-b.md", "docs/other/PIL-3.md"];
// The check on main fails, slowly, once main holds the chef's deadline in NOTES.md and the deadline has passed, for a
// tree whose slice a page is not yet fixed and whose slice b page is not yet written. Gates run before the deadline.
// It runs long enough to outlast Chiperus's restart, so another landing still finds it pending.
const hello = `#!/bin/sh
if [ -f NOTES.md ] && [ "$(/bin/date +%s)" -ge "$(/bin/cat NOTES.md)" ] && [ ! -f ${b} ] && ! /usr/bin/grep -q fixed ${a}; then /bin/sleep 60; exit 1; fi
exec /usr/bin/grep -rq hello docs
`;
const k = stageLevel3({
  name: "level3-acceptance",
  built: buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "level3-broker-"))),
  cards: [
    { id: "PIL-1", owns: [a, b], slices: ["PIL-1-a", "PIL-1-b"], check: "PIL-1", body: "Write both pages, saying hello." },
    { id: "PIL-2", owns: [a], check: "PIL-2", priority: "P3", body: "Add to slice a's page." },
    { id: "PIL-3", owns: [other], check: "PIL-3", priority: "P2", body: "Write the other page, saying hello." },
  ],
  checks: [
    { id: "PIL-1", run: ["/bin/sh", "-c", `/usr/bin/grep -q hello ${a} && /usr/bin/grep -q hello ${b}`], inputs: ["docs"] },
    { id: "PIL-2", run: ["/usr/bin/grep", "-q", "PIL-2", a], inputs: ["docs"] },
    { id: "PIL-3", run: ["/usr/bin/grep", "-q", "hello", other], inputs: ["docs"] },
  ],
  grant: ["docs/level2", "docs/other"],
  cookLimit: 3,
  gates: { ...GATES, files: { "hello.sh": hello } },
});
// The code checkout is a clone, so it has an origin from the start: nothing pushed means origin's refs are unchanged.
const origin = git(k.code, "ls-remote", "origin");

const finals = (kind: string, subject?: string) => k.events().filter((e) => e.kind === kind && e.final && (!subject || e.subject === subject));
const record = (name: string) => readJSON(path.join(k.records, `${name}.json`));
const under = (top: string) => (fs.existsSync(path.join(k.records, top)) ? fs.readdirSync(path.join(k.records, top)).filter((f) => f.endsWith(".json")).map((f) => record(`${top}/${f.slice(0, -5)}`)) : []);
const writers = (slice: string) => launchRecords(k.records).filter((l) => l.slice === slice && !l.review).sort((x, y) => x.history[0].at.localeCompare(y.history[0].at));
const handIn = (allocation: string) => record(`review/${allocation}/handin`).candidate as string | undefined;
/** The candidate of the slice's nth writing cook, once sealed. */
const candidate = (slice: string, n: number) => until(`${slice}'s cook ${n + 1} sealed`, () => writers(slice)[n] && handIn(writers(slice)[n]!.allocation), 180_000);
/** The trail rows with this decision, from every card's file in the plans checkout. */
const trail = (decision: string) => {
  const dir = path.join(k.plans, ".plans/pilot/trail");
  return fs.readdirSync(dir).flatMap((f) => {
    const [head, ...rows] = fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n");
    const keys = head!.split("\t");
    return rows.map((r) => Object.fromEntries(r.split("\t").map((v, i) => [keys[i], v])) as Record<string, string>);
  }).filter((r) => r.decision === decision);
};
const main = () => git(k.code, "rev-parse", "refs/heads/main");
const cardFile = () => fs.readFileSync(path.join(k.plans, ".plans/pilot/work/cards/PIL-1.md"), "utf8");

let pane: Pane | undefined;
try {
  k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
  plan(k, "PIL-1.PIL-1-a", [{ ready: true }, { lease: true }, { write: a, text: "hello from slice a\n" }, { finalise: true }]);
  plan(k, "PIL-1.PIL-1-b", [{ ready: true }, { lease: true }, { write: b, text: "hello from slice b\n" }, { finalise: true }]);
  plan(k, "PIL-2", [{ ready: true }, { lease: true }, { write: a, text: "hello from slice a, fixed, and PIL-2\n" }, { finalise: true }]);
  plan(k, "PIL-3", [{ ready: true }, { lease: true }, { write: other, text: "hello from PIL-3\n" }, { finalise: true }]);
  // PIL-3's reviewer keeps its identity where slice a's reviewer signs with it, and decides once told.
  plan(k, "PIL-3.review", [{ ready: true }, { saveKey: "key-3" }, { wait: "decide-3" }, { decide: { findings: "It says hello." } }, { exit: 0 }]);
  plan(k, "PIL-1.review", [{ ready: true }, { wait: "decide-a" }, { decide: {}, key: "key-3" }, { decide: { allocation: "@writer-a" } },
    { decide: { findings: "It says hello." } }, { exit: 0 }]);
  plan(k, "PIL-2.review", [{ ready: true }, { decide: { findings: "Fine." } }, { exit: 0 }]);

  // Chiperus clears its jstack's environment, so the broker reads its crash point from the fixture's home.
  const crashAt = path.join(k.home, "fixture-crash-at");
  fs.writeFileSync(crashAt, "land-swapped\n");
  pane = await k.chiperus();
  const x = await candidate("PIL-1-a", 0);
  const y = await candidate("PIL-3", 0);
  note("Chiperus opens a cook on PIL-1's first slice and on PIL-3 at once, from the board alone",
    writers("PIL-1-a").length === 1 && writers("PIL-3").length === 1 && writers("PIL-1-b").length === 0 && writers("PIL-2").length === 0);
  fs.writeFileSync(path.join(k.home, "writer-a"), writers("PIL-1-a")[0]!.allocation);
  await until("slice a's gates", () => finals("gates", x)[0]?.outcome === "passed", 120_000);
  await until("PIL-3's reviewer keeps its identity", () => fs.existsSync(path.join(k.home, "key-3")), 120_000);

  // Main moves under slice a's candidate, carrying the deadline after which the check on main fails.
  const deadline = Math.floor(Date.now() / 1000) + 90;
  fs.writeFileSync(path.join(k.code, "NOTES.md"), `${deadline}\n`);
  git(k.code, "add", "NOTES.md");
  git(k.code, "commit", "-qm", "main moves");
  const moved = main();
  touch(k, "decide-a");
  await until("the verdict on slice a's candidate", () => finals("verdict", x)[0], 120_000);
  plan(k, "PIL-1.review", [{ ready: true }, { wait: "decide-a2" }, { decide: { findings: "Merged main, still hello." } }, { exit: 0 }]);
  const reviewer = launchRecords(k.records).find((l) => l.review && l.review.candidate === x)?.allocation;
  const codes = jsonLines(path.join(k.home, "cook-log", `${reviewer}.jsonl`)).filter((l) => l.sent?.verb === "decision").map((l) => l.got?.code ?? l.got?.status);
  note("R-JSTK-39 a verdict signed with another candidate's reviewer identity and one by the writer's allocation are refused; only the valid one is recorded",
    JSON.stringify(codes) === JSON.stringify(["bad-signature", "in-lineage", "done"]) && under("reviews").filter((r) => r.candidate === x).length === 1, JSON.stringify(codes));

  const x2 = await candidate("PIL-1-a", 1);
  plan(k, "PIL-1.PIL-1-a", [{ ready: true }, { lease: true }, { write: a, text: "hello from slice a, fixed\n" }, { finalise: true }]);
  note("R-CHEF-8 landing on a moved main is refused, and Chiperus resumes the slice to merge main into a new candidate",
    trail("land").some((r) => r.evidence === finals("verdict", x)[0]?.record && /main-moved/.test(JSON.stringify(r))) &&
    writers("PIL-1-a")[1]!.base === moved && finals("landing", x).length === 0);
  await until("the merged candidate's gates", () => finals("gates", x2)[0]?.outcome === "passed", 120_000);
  if (Date.now() / 1000 >= deadline) throw new Error("the merged candidate's gates passed after the deadline; raise it");
  await until("the deadline", () => Date.now() / 1000 >= deadline + 1, 120_000);
  touch(k, "decide-a2");

  // Chiperus's landing stops after main moves to the candidate and before the landing is recorded.
  await until("main at the merged candidate", () => main() === x2, 120_000);
  await pane.stop("SIGKILL");
  fs.rmSync(crashAt);
  if (finals("landing").length) throw new Error("the landing was recorded before Chiperus was killed");
  plan(k, "PIL-1.review", [{ ready: true }, { decide: { findings: "Fixed." } }, { exit: 0 }]);
  fs.writeFileSync(path.join(k.code, a), "edited while Chiperus was down\n");
  pane = await k.chiperus();
  const landed = await until("the recovered landing", () => finals("landing", x2)[0], 120_000);
  const landing = record(landed.record);
  note("R-JSTK-39 the killed landing is recovered once on Chiperus's restart, naming the edited path and leaving it",
    finals("landing", x2).length === 1 && under("landings").filter((l) => l.candidate === x2).length === 1 && JSON.stringify(landing).includes(a) &&
    fs.readFileSync(path.join(k.code, a), "utf8") === "edited while Chiperus was down\n", JSON.stringify(landing));
  git(k.code, "checkout", "--", a);

  // PIL-3's verdict arrives while the check on main is pending.
  await until("the pending check on main", () => k.events().find((e) => e.kind === "main-check" && e.outcome === "pending" && e.subject === x2), 60_000);
  touch(k, "decide-3");
  const hold = await until("the hold", () => finals("main-check", x2)[0], 120_000);
  note("the check on main for the recovered landing fails after the deadline and holds main", hold.outcome === "hold", JSON.stringify(hold));
  const refusals = () => trail("land").filter((r) => r.evidence === finals("verdict", y)[0]?.record).map((r) => JSON.stringify(r));
  await until("PIL-3's landing refused while held", () => refusals().some((r) => /refused, hold:/.test(r)), 120_000);
  note("R-JSTK-39 PIL-3's landing is refused while the check on main is pending and again while main is on hold",
    refusals().some((r) => /refused, main-check-pending:/.test(r)) && refusals().some((r) => /refused, hold:/.test(r)) && finals("landing", y).length === 0, refusals().join("\n"));

  // The fix lands while main holds; its green lifts the hold.
  const fix = await candidate("PIL-1-a", 2);
  const green = await until("the fix's check on main", () => finals("main-check", fix)[0], 180_000);
  note("R-JSTK-39 only the fix lands while main is on hold, and its green check lifts the hold",
    finals("landing", fix).length === 1 && green.outcome === "green" &&
    finals("landing").filter((e) => e.seq > hold.seq).map((e) => e.subject)[0] === fix, JSON.stringify(green));

  // Done is refused while the card has no current verification. A verification waits for the landing that moves the
  // card to Review, so verify_card before slice b lands is refused too, and Done again after it.
  const version = () => git(k.plans, "rev-parse", "HEAD:.plans/pilot/work/cards/PIL-1.md");
  const display = () => k.chef("__fixture-plans-write", k.code, JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version: version(), by: "Ben", actions: [{ do: "move", to: "done" }] }] }));
  const none = display();
  const early = k.route("verify_card", { operation: "acceptance-early", card: "PIL-1" });
  const again = display();
  note("R-JSTK-15 Done is refused with no current verification, verify_card is refused before the card's landing moves it to Review, and the card stays",
    /"status":"refused"/.test(none.stdout) && early.json.status === "refused" && ["not-in-review", "no-landing"].includes(early.json.code) &&
    /"status":"refused"/.test(again.stdout) && !/status: done/.test(cardFile()), none.stdout + early.raw + again.stdout);

  // PIL-3 merges main and lands; slice b lands; Chiperus verifies the card on its move to Review and moves it to Done.
  await until("PIL-3 landed", () => finals("landing").find((e) => writers("PIL-3").some((w) => handIn(w.allocation) === e.subject)), 300_000);
  note("R-CHEF-8 PIL-3, refused main-moved once main was green, merges main and lands", writers("PIL-3").length >= 2 && finals("landing", y).length === 0);
  await until("PIL-1 in Done", () => /status: done/.test(cardFile()), 300_000);
  const verification = under("verifications").find((v) => v.card === "PIL-1" && v.passed);
  const slicesLanded = ["PIL-1-a", "PIL-1-b"].every((s) => finals("landing").some((e) => writers(s).some((w) => handIn(w.allocation) === e.subject)));
  note("R-CHEF-5 Chiperus verifies the card once both slices land, and only then moves it to Done",
    slicesLanded && !!verification && trail("verify the card").length >= 1 && /status: done/.test(cardFile()), JSON.stringify(verification));

  const pil2 = await candidate("PIL-2", 0);
  const opened2 = writers("PIL-2")[0]!;
  note("R-JSTK-39 both slices' landings released their paths, and PIL-2 was admitted from a base holding both",
    git(k.code, "cat-file", "-e", `${opened2.base}:${a}`) === "" && git(k.code, "cat-file", "-e", `${opened2.base}:${b}`) === "" && !!pil2, JSON.stringify(opened2));

  const model = path.join(k.home, ".chipolata/libexec/codex");
  note("R-CHEF-14 no model is connected, so every action came from events and the board alone", !fs.existsSync(model) && trail("open a cook").length >= 4);
  note("R-JSTK-39 nothing is pushed, tagged or published", git(k.code, "ls-remote", "origin") === origin && git(k.code, "tag").trim() === "" &&
    !k.events().some((e) => /publish/.test(e.kind)));
} catch (e) {
  note("the run finished", false, `${(e as Error).stack}\n${pane?.out().slice(-3000) ?? ""}`);
} finally {
  await pane?.stop("SIGKILL");
}

// The rest of R-JSTK-40, each on its own kitchen.
const cases = spawnSync(process.execPath, [path.join(import.meta.dirname, "level3-cases.ts"), "crashes", "landRecovery", "hold", "verdicts", "mergeMain"], { encoding: "utf8", timeout: 1_800_000 });
const counted = /(\d+) passed, (\d+) failed/.exec(cases.stdout);
note(`level3-cases.ts: every level 3 write route killed at its named points, the killed landing, the hold, the verdicts and merge-main (${counted?.[0] ?? "no count"})`,
  cases.status === 0, cases.stdout.split("\n").filter((l) => l.startsWith("FAIL")).join("\n"));

const failed = results.filter((x) => !x.ok);
console.log(`\n${failed.length ? "" : ""}${results.length - failed.length} passed, ${failed.length} failed. Stage: ${k.S}`);
process.exit(failed.length ? 1 : 0);
