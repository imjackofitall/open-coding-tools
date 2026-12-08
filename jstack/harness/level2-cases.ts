// Level 2's requirements on real processes, one case each, beside the core path in level2-scenario.ts. Each case stages
// its own bound fixture kitchen (level2-kitchen.ts) and drives jstack's routes as Chiperus signs them, with a stand-in
// cook (level2-fake-cook.ts) that speaks the launch protocol and does what its plan says. It prints PASS or FAIL per
// check, each naming its requirement, and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native (for Chiperus's key).
// Run: bun jstack/harness/level2-cases.ts [case ...]
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FAKE_COOK } from "./level2-fake-cook.ts";
import { buildBroker, type CardSpec, debugChipolata, git, jsonLines, type Kitchen, readJSON, stageKitchen } from "./level2-kitchen.ts";

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().slice(0, 2000).replaceAll("\n", "\n    ")}` : ""}`);
};
const built = buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "level2-broker-")));

const CHECKS = [
  { id: "always", run: ["/usr/bin/true"] },
  { id: "greeting", run: ["/usr/bin/grep", "-q", "hello", "docs/level2/greeting.md"], inputs: ["docs/level2"] },
  { id: "broken", run: ["/nonexistent/jstack-check"] },
];

const stages: Kitchen[] = [];
function stage(name: string, cards: CardSpec[], extra: { checks?: unknown[]; cookLimit?: number } = {}): Kitchen {
  const k = stageKitchen({
    name: `level2-${name}`, built, cards, checks: extra.checks ?? CHECKS, grant: ["docs/level2"], cookLimit: extra.cookLimit,
    installCook: (home) => fs.writeFileSync(path.join(home, ".chipolata/bin/chipolata"), `#!${path.join(home, ".chipolata/libexec/bun")}\n${FAKE_COOK.replace("__REAL_CHIPOLATA__", debugChipolata)}`, { mode: 0o700 }),
  });
  fs.mkdirSync(path.join(k.home, "cook-plans"));
  stages.push(k);
  return k;
}
const plan = (k: Kitchen, card: string, steps: unknown[]) => fs.writeFileSync(path.join(k.home, "cook-plans", `${card}.json`), JSON.stringify(steps));
const touch = (k: Kitchen, name: string) => fs.writeFileSync(path.join(k.home, name), "");
const on = (k: Kitchen) => k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
const board = (k: Kitchen) => (k.route("read_board", { lanes: ["ready", "doing"] }).json.result?.cards ?? []) as Record<string, any>[];
function openRequest(k: Kitchen, card: string, slice = card) {
  const c = board(k).find((x) => x.id === card);
  const check = c?.checks?.find((x: { slice: string }) => x.slice === slice)?.id ?? "always";
  return { operation: randomUUID(), card, version: c?.version ?? "", slice, title: `Slice ${slice}`, brief: `Do ${card} ${slice}.`, check, holder: `cook-${slice}` };
}
const open = (k: Kitchen, card: string, slice = card) => k.route("open_cook", openRequest(k, card, slice));
const allocationOf = (a: { json: Record<string, any> }) => a.json.receipt?.allocation as string | undefined;
const launch = (k: Kitchen, alloc?: string) => readJSON(path.join(k.records, `launches/${alloc}.json`));
const station = (k: Kitchen, key: string) => readJSON(path.join(k.records, `stations/${key}.json`));
const cookLog = (k: Kitchen, alloc?: string) => jsonLines(path.join(k.home, "cook-log", `${alloc}.jsonl`));
const event = (k: Kitchen, kind: string, outcome: string, subject?: string) => k.events().find((e) => e.kind === kind && e.outcome === outcome && (!subject || e.subject === subject));
async function waitFor<T>(what: string, check: () => T, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const got = check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}
const groupGone = (pgid: number) => {
  try { process.kill(-pgid, 0); return false; } catch { return true; }
};
const processAlive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const plansCommits = (k: Kitchen, grep: string) => git(k.plans, "log", "--format=%H", "-F", "--grep", grep).split("\n").filter(Boolean).length;
const cardOnBranch = (k: Kitchen, card: string) => git(k.plans, "show", `HEAD:.plans/pilot/work/cards/${card}.md`);

const cases: Record<string, () => Promise<void>> = {
  // R-JSTK-47: overlapping owned paths, a folder holding the other's file, race; two slices of one card; a parked
  // slice keeps its paths; archiving the card and removing its station gives them back.
  async reservations() {
    const k = stage("reservations", [
      { id: "PIL-1", owns: ["docs/level2/a"], check: "always" },
      { id: "PIL-2", owns: ["docs/level2/a/x.md"], check: "always" },
      { id: "PIL-3", owns: ["docs/level2/b"], check: "always", slices: ["s1", "s2"] },
    ]);
    for (const c of ["PIL-1", "PIL-2", "PIL-3"]) plan(k, c, [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const [a, b] = await Promise.all([k.routeLater("open_cook", openRequest(k, "PIL-1")), k.routeLater("open_cook", openRequest(k, "PIL-2"))]);
    const winner = a.json.status === "accepted" ? "PIL-1" : "PIL-2", loser = winner === "PIL-1" ? "PIL-2" : "PIL-1";
    const lost = winner === "PIL-1" ? b : a;
    note("R-JSTK-47 two racing launches on overlapping paths: one admitted, the other refused naming the holder", [a, b].filter((x) => x.json.status === "accepted").length === 1 &&
      lost.json.code === "reserved" && lost.json.reason.includes(winner), `${a.raw}\n${b.raw}`);
    note("R-JSTK-47 the refused launch changed nothing: no launch record of its own", fs.readdirSync(path.join(k.records, "launches")).length === 1);
    const s1 = open(k, "PIL-3", "s1");
    await waitFor("s1 confirmed", () => event(k, "launch", "confirmed", allocationOf(s1)));
    const s2 = open(k, "PIL-3", "s2");
    note("R-JSTK-47 two slices of one card: the second is refused naming the first", s1.json.status === "accepted" && s2.json.code === "reserved" && /PIL-3/.test(s2.json.reason), `${s1.raw}\n${s2.raw}`);
    await waitFor("the winner confirmed", () => event(k, "launch", "confirmed", allocationOf(winner === "PIL-1" ? a : b)));
    const parked = k.route("park_cook", { operation: randomUUID(), slice: winner });
    await waitFor("the winner parked", () => event(k, "park", "parked", winner));
    const again = open(k, loser);
    note("R-JSTK-47 while the first slice is parked, the overlapping launch is still refused", parked.json.status === "accepted" && again.json.code === "reserved" && again.json.reason.includes(winner), again.raw);
    const card = board(k).find((x) => x.id === winner);
    const archived = k.route("card_edit", { operation: randomUUID(), card: winner, version: card?.version, action: "archive", value: "archive" });
    const after = open(k, loser);
    note("R-JSTK-47 once the first card is archived and its station removed, the second is admitted", archived.json.status === "done" && !fs.existsSync(path.join(k.code, ".stations", winner)) && after.json.status === "accepted", `${archived.raw}\n${after.raw}`);
  },

  // R-JSTK-48: a baseline that fails, one that cannot run, and a launcher killed after the baseline record.
  async baseline() {
    const k = stage("baseline", [
      { id: "PIL-1", owns: ["docs/level2/greeting.md"], check: "greeting" },
      { id: "PIL-2", owns: ["docs/level2/c.md"], check: "broken" },
      { id: "PIL-3", owns: ["docs/level2/d.md"], check: "always" },
    ]);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/greeting.md", text: "hello\n" }, { exit: 0 }]);
    plan(k, "PIL-2", [{ ready: true }, { lease: true }, { write: "docs/level2/c.md", text: "x\n" }, { exit: 0 }]);
    plan(k, "PIL-3", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const first = allocationOf(open(k, "PIL-1"));
    await waitFor("PIL-1 stopped", () => event(k, "launch", "stopped", first));
    const l1 = launch(k, first), go = cookLog(k, first).find((x) => x.sent?.verb === "ready")?.got;
    const written = fs.statSync(path.join(l1.station, "docs/level2/greeting.md")).mtimeMs;
    note("R-JSTK-48 a check that fails at the base records a failed baseline, carried in go", l1.baseline?.outcome === "failed" && go?.verb === "go" && go?.baseline?.outcome === "failed", JSON.stringify({ baseline: l1.baseline, go }));
    note("R-JSTK-48 the cook changed nothing before the baseline record", written >= Date.parse(l1.baseline?.at), `${written} vs ${l1.baseline?.at}`);
    const second = allocationOf(open(k, "PIL-2"));
    // The station's reconcile result follows the stop.
    await waitFor("PIL-2 stopped and reconciled", () => k.events().find((e) => e.kind === "park" && e.subject === "PIL-2"));
    const l2 = launch(k, second), stop = cookLog(k, second).find((x) => x.sent?.verb === "ready")?.got;
    note("R-JSTK-48 a check that cannot run records blocked and answers stop", l2.baseline?.outcome === "blocked" && stop?.verb === "stop", JSON.stringify({ baseline: l2.baseline, stop }));
    note("R-JSTK-48 after stop no edit is made", !fs.existsSync(path.join(l2.station, "docs/level2/c.md")) && station(k, "PIL-2").state === "released", JSON.stringify(station(k, "PIL-2")));
    fs.writeFileSync(path.join(k.home, "crash-at"), "launch-baseline");
    const third = allocationOf(open(k, "PIL-3"));
    await waitFor("the baseline recorded and the launcher gone", () => launch(k, third).baseline && !processAlive(launch(k, third).identity?.launcher_pid));
    fs.rmSync(path.join(k.home, "crash-at"));
    k.route("line_check", {});
    await waitFor("the killed launch stopped and released", () => event(k, "launch", "stopped", third) && event(k, "park", "released", "PIL-3"));
    note("R-JSTK-48 the launcher killed before go: no go reached the cook", !cookLog(k, third).some((x) => x.got?.verb === "go"));
    const resumed = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-3", holder: "cook-PIL-3", reason: "resume" });
    const fourth = allocationOf(resumed);
    await waitFor("the fresh launch confirmed", () => event(k, "launch", "confirmed", fourth));
    const l4 = launch(k, fourth), go4 = await waitFor("go", () => cookLog(k, fourth).find((x) => x.sent?.verb === "ready")?.got);
    note("R-JSTK-48 the resumed launch records its own baseline before its go", fourth !== third && l4.baseline?.run !== launch(k, third).baseline?.run && go4?.verb === "go" && Date.parse(l4.baseline?.at) > Date.parse(launch(k, third).baseline?.at), JSON.stringify({ l4: l4.baseline, resumed: resumed.raw }));
  },

  // R-JSTK-43: a card write repeated with the same request ID and body answers once; another body is a conflict; two
  // allocations' same request ID are two writes.
  async channel() {
    const k = stage("channel", [{ id: "PIL-1", owns: ["docs/level2/a.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/b.md"], check: "always" }]);
    const claim = (evidence: string) => ({ send: { request: "c1", verb: "claim", item: "a1", result: "pass", evidence, note: "checked" } });
    plan(k, "PIL-1", [{ ready: true }, claim("e1"), claim("e1"), claim("e2"), { exit: 0 }]);
    plan(k, "PIL-2", [{ ready: true }, claim("e1"), { exit: 0 }]);
    on(k);
    const one = allocationOf(open(k, "PIL-1")), two = allocationOf(open(k, "PIL-2"));
    await waitFor("both stopped", () => event(k, "launch", "stopped", one) && event(k, "launch", "stopped", two));
    const answers = cookLog(k, one).filter((x) => x.sent?.request === "c1").map((x) => x.got);
    note("R-JSTK-43 the repeat answers the first reply and writes nothing", answers[0]?.status === "done" && JSON.stringify(answers[0]) === JSON.stringify(answers[1]) && plansCommits(k, `alloc-${one}/c1`) === 1, JSON.stringify(answers));
    note("R-JSTK-43 another body under the same request ID is refused as a conflict", answers[2]?.status === "refused" && answers[2]?.code === "conflict", JSON.stringify(answers[2]));
    const other = cookLog(k, two).find((x) => x.sent?.request === "c1")?.got;
    note("R-JSTK-43 two allocations' same request ID run as two writes", other?.status === "done" && other?.commit !== answers[0]?.commit && plansCommits(k, `alloc-${two}/c1`) === 1, JSON.stringify(other));
  },

  // R-JSTK-4, R-JSTK-2 and R-CHEF-10: park at the lease answer, resume a fresh cook, a dirty station never resumes,
  // and a replacement is refused while the old group lives.
  async park() {
    const k = stage("park", [{ id: "PIL-1", owns: ["docs/level2/a.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/z.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/a.md", text: "work\n" }, { leaseLoop: true }]);
    plan(k, "PIL-2", [{ ready: true }, { lease: true }, { write: "docs/level2/z.md", text: "loose\n" }, { exit: 0 }]);
    on(k);
    const first = allocationOf(open(k, "PIL-1"));
    await waitFor("PIL-1 confirmed", () => event(k, "launch", "confirmed", first));
    await sleep(600);
    const line = (k.route("line_check", {}).json.result?.stations ?? []).find((s: { slice: string }) => s.slice === "PIL-1");
    note("R-JSTK-2 the line check shows the heartbeat the cook's lease checks renewed", line?.state === "live" && line?.heartbeat_age !== null && line?.heartbeat_age < 5, JSON.stringify(line));
    const park = k.route("park_cook", { operation: randomUUID(), slice: "PIL-1" });
    await waitFor("parked", () => event(k, "park", "parked", "PIL-1"));
    const head = git(launch(k, first).station, "log", "-1", "--format=%s");
    const signalled = cookLog(k, first).some((x) => x.sent?.verb === "lease" && x.got?.park?.deadline);
    note("R-JSTK-4 the park signal and its deadline come in a lease answer, and the station ends parked with a wip: commit", park.json.status === "accepted" && signalled && /^wip: park/.test(head) && event(k, "launch", "stopped", first) !== undefined, head);
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    const resumed = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-PIL-1b", reason: "resume" });
    const second = allocationOf(resumed);
    await waitFor("the resumed cook confirmed", () => event(k, "launch", "confirmed", second));
    note("R-JSTK-4 the resume starts a fresh cook in the same station on the same base", second !== first && launch(k, second).station === launch(k, first).station && launch(k, second).base === launch(k, first).base, resumed.raw);
    const replace = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-PIL-1c", reason: "replace" });
    note("R-CHEF-10 a replacement while the old group lives is refused, with a replace refused event, and no cook opens", replace.json.code === "not-stopped" && event(k, "replace", "refused", "PIL-1") !== undefined &&
      fs.readdirSync(path.join(k.records, "launches")).length === 2, replace.raw);
    const loose = allocationOf(open(k, "PIL-2"));
    await waitFor("PIL-2 dirty", () => event(k, "park", "dirty", "PIL-2"));
    const refused = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-2", holder: "cook-PIL-2b", reason: "resume" });
    note("R-JSTK-4 a cook that leaves uncommitted files ends dirty, its files kept, and is never resumed", refused.json.code === "not-resumable" &&
      fs.existsSync(path.join(launch(k, loose).station, "docs/level2/z.md")), refused.raw);
  },

  // R-JSTK-6 and R-JSTK-24 (switch): with the kitchen off a launch is refused and no process starts, while a hand-in
  // already admitted still seals.
  async switchOff() {
    const k = stage("switch", [{ id: "PIL-1", owns: ["docs/level2/e.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/f.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/e.md", text: "e\n" }, { wait: "go-finalise" }, { finalise: true }]);
    plan(k, "PIL-2", [{ ready: true }, { exit: 0 }]);
    const refusedOff = open(k, "PIL-1");
    note("R-JSTK-6 a kitchen bound but not yet switched on admits no cook", refusedOff.json.code === "kitchen-off", refusedOff.raw);
    on(k);
    const first = allocationOf(open(k, "PIL-1"));
    await waitFor("PIL-1 confirmed", () => event(k, "launch", "confirmed", first));
    k.must("kitchen off", k.chef("__fixture-kitchen", k.code, "off"));
    const started = fs.readFileSync(path.join(k.home, "cook-started"), "utf8");
    const off = open(k, "PIL-2");
    await sleep(500);
    note("R-JSTK-6 after the switch-off a launch is refused as kitchen-off and no process starts", off.json.code === "kitchen-off" && fs.readFileSync(path.join(k.home, "cook-started"), "utf8") === started &&
      fs.readdirSync(path.join(k.records, "launches")).length === 1, off.raw);
    const status = k.route("kitchen_status", {}).json.result;
    note("R-JSTK-6 the switch record verifies against the chef's key", status?.switch?.state === "off" && status?.switch?.recorded === true, JSON.stringify(status?.switch));
    touch(k, "go-finalise");
    await waitFor("the hand-in sealed", () => event(k, "hand-in", "sealed"));
    note("R-JSTK-24 a hand-in finalising while the kitchen is off seals and waits", readJSON(path.join(k.records, `review/${first}/handin.json`)).eligible === true);
  },

  // R-JSTK-24 (revocation): revoked before the finalise yes is durable, after it, and a kill between the decision and
  // its answer.
  async revocation() {
    const before = stage("revoke-before", [{ id: "PIL-1", owns: ["docs/level2/g.md"], check: "always" }]);
    plan(before, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/g.md", text: "g\n" }, { wait: "revoked" }, { finalise: true }]);
    on(before);
    const a = allocationOf(open(before, "PIL-1"));
    await waitFor("confirmed", () => event(before, "launch", "confirmed", a));
    before.must("actor revoke", before.chef("__fixture-actor-revoke", before.code));
    touch(before, "revoked");
    await waitFor("stopped", () => event(before, "launch", "stopped", a));
    note("R-JSTK-24 revoked before the yes: the finalise is answered no and nothing seals", cookLog(before, a).some((x) => x.finalise === 0) &&
      readJSON(path.join(before.records, `finalise/${a}.json`)).answer === "no" && !fs.existsSync(path.join(before.records, `review/${a}`)));

    const after = stage("revoke-after", [{ id: "PIL-1", owns: ["docs/level2/h.md"], check: "always" }]);
    plan(after, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/h.md", text: "h\n" }, { finalise: "hold" }]);
    on(after);
    const b = allocationOf(open(after, "PIL-1"));
    await waitFor("the yes", () => readJSON(path.join(after.records, `finalise/${b}.json`)).answer === "yes");
    after.must("actor revoke", after.chef("__fixture-actor-revoke", after.code));
    touch(after, "release-completion");
    await waitFor("sealed", () => event(after, "hand-in", "sealed"));
    const handIn = readJSON(path.join(after.records, `review/${b}/handin.json`));
    note("R-JSTK-24 revoked after the yes: the hand-in seals once and is never eligible to land", handIn.eligible === false && after.events().filter((e) => e.kind === "hand-in" && e.outcome === "sealed").length === 1, JSON.stringify(handIn));

    const killed = stage("revoke-kill", [{ id: "PIL-1", owns: ["docs/level2/i.md"], check: "always" }]);
    plan(killed, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/i.md", text: "i\n" }, { finalise: true }]);
    on(killed);
    fs.writeFileSync(path.join(killed.home, "crash-at"), "finalise-decided");
    const c = allocationOf(open(killed, "PIL-1"));
    await waitFor("the decision and the launcher gone", () => readJSON(path.join(killed.records, `finalise/${c}.json`)).answer === "yes" && !processAlive(launch(killed, c).identity?.launcher_pid));
    await waitFor("the group gone", () => groupGone(launch(killed, c).identity?.pgid));
    killed.route("line_check", {});
    await waitFor("the stop", () => event(killed, "launch", "stopped", c));
    note("R-JSTK-24 killed after the decision: recovery seals nothing it cannot prove, and records the station unresolved", !fs.existsSync(path.join(killed.records, `review/${c}/handin.json`)) &&
      station(killed, "PIL-1").state === "unresolved" && event(killed, "park", "unresolved", "PIL-1") !== undefined, JSON.stringify(station(killed, "PIL-1")));
  },

  // R-JSTK-32 and R-JSTK-42: the watcher ends the group when the launcher dies, and a launcher killed before it opens
  // the latch leaves no cook started.
  async watcher() {
    const k = stage("watcher", [{ id: "PIL-1", owns: ["docs/level2/j.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/k.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    plan(k, "PIL-2", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    fs.writeFileSync(path.join(k.home, "crash-at"), "launch-lease");
    const first = allocationOf(open(k, "PIL-1"));
    await waitFor("the launcher killed at launch-lease", () => launch(k, first).identity && !processAlive(launch(k, first).identity.launcher_pid));
    const killedAt = Date.now(), id = launch(k, first).identity;
    fs.rmSync(path.join(k.home, "crash-at"));
    await waitFor("the group gone", () => groupGone(id.pgid), 10_000);
    note("R-JSTK-32 the launcher killed at a running cook's lease answer: the watcher ends the whole group within five seconds", Date.now() - killedAt < 5000, `${Date.now() - killedAt} ms`);
    k.route("line_check", {});
    note("R-JSTK-32 the launch is then recorded stopped", event(k, "launch", "stopped", first) !== undefined);
    fs.writeFileSync(path.join(k.home, "crash-at"), "launch-spawned");
    const second = allocationOf(open(k, "PIL-2"));
    await waitFor("the launcher gone", () => launch(k, second).identity && !processAlive(launch(k, second).identity.launcher_pid));
    await sleep(500);
    fs.rmSync(path.join(k.home, "crash-at"));
    note("R-JSTK-42 a launcher killed before the latch opens: the watcher exits and no cook ever starts", groupGone(launch(k, second).identity.pgid) &&
      !fs.readFileSync(path.join(k.home, "cook-started"), "utf8").includes(second ?? "-"));
    k.route("line_check", {});
    note("R-JSTK-13 that launch ends failed, with the card's lane unchanged", event(k, "launch", "failed", second) !== undefined && /status: ready/.test(cardOnBranch(k, "PIL-2")), cardOnBranch(k, "PIL-2").slice(0, 300));
  },

  // R-JSTK-13: the launcher killed after each launch step it takes. Before the card's plans commit the card's lane
  // and the slot are as before; from that commit on the launch ends confirmed, then stopped, the card taken and the
  // station released and resumable.
  async crash() {
    const points = ["launch-spawned", "launch-card-taken", "launch-confirmed", "launch-baseline"];
    const k = stage("crash", points.map((_, i) => ({ id: `PIL-${i + 1}`, owns: [`docs/level2/crash-${i + 1}.md`], check: "always" })));
    on(k);
    for (const [i, point] of points.entries()) {
      const card = `PIL-${i + 1}`;
      plan(k, card, [{ ready: true }, { leaseLoop: true }]);
      fs.writeFileSync(path.join(k.home, "crash-at"), point);
      const alloc = allocationOf(open(k, card));
      await waitFor(`${point}: the launcher gone`, () => launch(k, alloc).identity && !processAlive(launch(k, alloc).identity.launcher_pid));
      await waitFor(`${point}: the group gone`, () => groupGone(launch(k, alloc).identity.pgid), 10_000);
      fs.rmSync(path.join(k.home, "crash-at"));
      k.route("line_check", {});
      const l = launch(k, alloc), lane = /status: (\w+)/.exec(cardOnBranch(k, card))?.[1];
      const slots = k.route("kitchen_status", {}).json.result?.cooks?.working;
      if (point === "launch-spawned") {
        note(`R-JSTK-13 killed at ${point}: launch failed, the card's lane and the slot as before`, l.state === "stopped" && event(k, "launch", "failed", alloc) !== undefined && lane === "ready" && slots === 0, JSON.stringify({ state: l.state, lane, slots }));
      } else {
        const released = station(k, card).state;
        const resumed = k.route("resume_cook", { operation: randomUUID(), slice: card, holder: `cook-${card}`, reason: "resume" });
        note(`R-JSTK-13 killed at ${point}: confirmed then stopped, the card taken, the station released and resumable`, l.history.some((h: { state: string }) => h.state === "confirmed") &&
          event(k, "launch", "stopped", alloc) !== undefined && lane === "doing" && released === "released" && resumed.json.status === "accepted", JSON.stringify({ history: l.history, lane, released, resumed: resumed.raw }));
        await waitFor("the resumed cook confirmed", () => event(k, "launch", "confirmed", allocationOf(resumed)));
        k.route("park_cook", { operation: randomUUID(), slice: card });
        await waitFor("the resumed cook parked", () => event(k, "park", "parked", card));
      }
    }
  },

  // R-JSTK-13 (limit): a launch above the cook limit is refused and changes nothing.
  async limit() {
    const k = stage("limit", [{ id: "PIL-1", owns: ["docs/level2/l.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/m.md"], check: "always" }], { cookLimit: 1 });
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const first = open(k, "PIL-1"), second = open(k, "PIL-2");
    note("R-JSTK-13 a launch above the cook limit is refused, with no launch, station or reservation", first.json.status === "accepted" && second.json.code === "cook-limit" &&
      fs.readdirSync(path.join(k.records, "launches")).length === 1 && !("PIL-2" in readJSON(path.join(k.records, "reservations.json")).slices), second.raw);
  },

  // R-JSTK-5 and R-PLANS-26: an invalid check list entry and an imported card outside the grant are refused naming
  // each reason, with nothing changed, yet stay readable and editable; a check is built from the grant's commit.
  async admission() {
    const k = stage("admission", [
      { id: "PIL-1", owns: ["docs/level2/n.md"], check: "bad" },
      { id: "PIL-2", owns: ["src/outside.md"], check: "missing" },
      { id: "PIL-3", owns: ["docs/level2/o.md"], check: "always" },
    ], { checks: [...CHECKS, { id: "bad", run: [] }] });
    plan(k, "PIL-3", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const cards = board(k), one = cards.find((c) => c.id === "PIL-1"), two = cards.find((c) => c.id === "PIL-2");
    note("R-PLANS-26 read_board shows each card unadmitted with its reasons", one?.admissible === false && one?.reasons.join().includes("bad") &&
      two?.reasons.join().includes("missing") && two?.reasons.join().includes("src/outside.md"), JSON.stringify([one?.reasons, two?.reasons]));
    const bad = open(k, "PIL-1"), outside = open(k, "PIL-2");
    note("R-JSTK-5 an invalid entry is refused naming it, with no slot, lease, card or station changed", bad.json.code === "not-admissible" && bad.json.reason.includes("bad") &&
      !fs.existsSync(path.join(k.records, "launches")) && !fs.existsSync(path.join(k.code, ".stations")), bad.raw);
    note("R-PLANS-26 a card naming a missing check and a path outside the grant is refused naming both", outside.json.code === "not-admissible" && outside.json.reason.includes("missing") && outside.json.reason.includes("src/outside.md"), outside.raw);
    const edited = k.route("card_edit", { operation: randomUUID(), card: "PIL-2", version: two?.version, action: "reword", value: "New words." });
    note("R-PLANS-26 the imported card is still edited, the rest left as imported", edited.json.status === "done" && /New words\./.test(cardOnBranch(k, "PIL-2")) && /src\/outside\.md/.test(cardOnBranch(k, "PIL-2")), edited.raw);
    const list = JSON.parse(fs.readFileSync(path.join(k.code, "jstack-card-checks.json"), "utf8"));
    list.checks[0].run = ["/usr/bin/false"];
    fs.writeFileSync(path.join(k.code, "jstack-card-checks.json"), JSON.stringify(list));
    git(k.code, "commit", "-qam", "the check changed on main");
    const third = allocationOf(open(k, "PIL-3"));
    note("R-JSTK-5 a check changed in the working tree and on main launches as built at the grant's commit", JSON.stringify(launch(k, third).check?.run) === '["/usr/bin/true"]', JSON.stringify(launch(k, third).check));
  },

  // R-CHEF-12 and R-CHEF-13 (jstack's part): a cook's suggest with paths is a scope event; the card's paths never
  // change under a live allocation; a parked slice gains a path inside the grant in one card edit, its reservation
  // and the fresh brief with it; a path outside is refused; a replayed edit makes no second commit.
  async scope() {
    const k = stage("scope", [{ id: "PIL-1", owns: ["docs/level2/greeting.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { send: { verb: "suggest", text: "I need the extra page", paths: ["docs/level2/extra.md"], why: "the greeting links it" } },
      { send: { verb: "suggest", text: "and one elsewhere", paths: ["src/elsewhere.md"], why: "a shared helper" } }, { leaseLoop: true }]);
    on(k);
    const first = allocationOf(open(k, "PIL-1"));
    const requested = await waitFor("two scope events", () => (k.events().filter((e) => e.kind === "scope" && e.outcome === "requested").length === 2 ? k.events().filter((e) => e.kind === "scope") : null));
    const record = k.route("get_record", { record: requested![0]!.record }).json.result;
    note("R-CHEF-12 a cook's suggest with paths appends a scope event whose record names the paths", record?.paths?.[0] === "docs/level2/extra.md" && record?.card === "PIL-1", JSON.stringify(record));
    const version = () => board(k).find((c) => c.id === "PIL-1")?.version;
    const live = k.route("card_edit", { operation: randomUUID(), card: "PIL-1", version: version(), action: "scope", value: ["docs/level2/extra.md"] });
    note("R-CHEF-12 the card's paths never change under a live allocation", live.json.code === "allocation-live", live.raw);
    k.route("park_cook", { operation: randomUUID(), slice: "PIL-1" });
    await waitFor("parked", () => event(k, "park", "parked", "PIL-1"));
    const op = randomUUID(), edit = { operation: op, card: "PIL-1", version: version(), action: "scope", value: ["docs/level2/extra.md"] };
    const scoped = k.route("card_edit", edit), commits = Number(git(k.plans, "rev-list", "--count", "HEAD"));
    const replay = k.route("card_edit", edit);
    note("R-CHEF-12 the card gains the inside path in one card edit, and its reservation with it", scoped.json.status === "done" && /docs\/level2\/extra\.md/.test(cardOnBranch(k, "PIL-1")) &&
      readJSON(path.join(k.records, "reservations.json")).slices["PIL-1"]?.paths?.includes("docs/level2/extra.md"), scoped.raw);
    note("R-CHEF-12 the replayed edit answers the same and makes no second commit", replay.raw === scoped.raw && Number(git(k.plans, "rev-list", "--count", "HEAD")) === commits, replay.raw);
    const outside = k.route("card_edit", { operation: randomUUID(), card: "PIL-1", version: version(), action: "scope", value: ["src/elsewhere.md"] });
    note("R-CHEF-13 a path outside the grant is refused and the card is unchanged", outside.json.code === "outside-grant" && !/src\/elsewhere/.test(cardOnBranch(k, "PIL-1")), outside.raw);
    const resumed = allocationOf(k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-PIL-1", reason: "resume" }));
    note("R-CHEF-12 the fresh allocation's brief owns the new path", /Owns: docs\/level2\/extra\.md, docs\/level2\/greeting\.md/.test(launch(k, resumed).brief ?? ""), launch(k, resumed).brief);
    void first;
  },

  // A station's Git gate: the cook commits with jstack's gate on, and the gate refuses a path the slice does not own,
  // so nothing seals.
  async gate() {
    const k = stage("gate", [{ id: "PIL-1", owns: ["docs/level2/a.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/a.md", text: "a\n" }, { write: "docs/level2/stray.md", text: "stray\n" }, { finalise: true }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    await waitFor("stopped and reconciled", () => k.events().find((e) => (e.kind === "park" || e.kind === "hand-in") && (e.subject === "PIL-1" || e.subject === alloc)));
    const l = launch(k, alloc), made = cookLog(k, alloc).find((x) => x.commit !== undefined);
    note("station gate: the cook's commit ran jstack's gate, which refused the path the slice does not own, and nothing sealed", made?.commit !== 0 &&
      /docs\/level2\/stray\.md is outside/.test(made?.stderr) && git(l.station, "rev-parse", "HEAD") === l.base && !event(k, "hand-in", "sealed"), JSON.stringify(made));
  },

  // The trust boundary's sandbox check: a cook whose check sandbox could read the plans root, the records or another
  // station is refused before any process starts, and its steps are undone. The real cook's profile passes.
  async boundary() {
    const k = stage("boundary", [{ id: "PIL-1", owns: ["docs/level2/p.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/q.md"], check: "always" }]);
    plan(k, "PIL-2", [{ ready: true }, { leaseLoop: true }]);
    fs.writeFileSync(path.join(k.home, "cook-profile"), "(version 1)\n(allow default)\n");
    on(k);
    const refused = allocationOf(open(k, "PIL-1"));
    await waitFor("the launch undone", () => launch(k, refused).state === "undone");
    const record = JSON.stringify(launch(k, refused));
    note("trust boundary: a sandbox profile that lets a check read the plans root refuses the launch before any process starts, its station undone", /trust boundary refused the launch: .*the plans root/.test(record) &&
      !fs.existsSync(path.join(k.home, "cook-started")) && !fs.existsSync(path.join(k.code, ".stations/PIL-1")) && /status: ready/.test(cardOnBranch(k, "PIL-1")), record);
    fs.rmSync(path.join(k.home, "cook-profile"));
    const passed = allocationOf(open(k, "PIL-2"));
    await waitFor("the cook confirmed", () => event(k, "launch", "confirmed", passed));
    note("trust boundary: the real cook's profile denies every place a cook must not read, and the cook starts", launch(k, passed).history.some((h: { state: string }) => h.state === "confirmed"));
  },
};

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases);
for (const name of chosen) {
  console.log(`\n# ${name}`);
  try {
    await cases[name]!();
  } catch (e) {
    note(`${name} ran to its end`, false, String((e as Error).stack ?? e));
  }
}
// Every launch the cases left running: its launcher and its group, each killed by its own recorded process ID.
for (const k of stages) {
  for (const file of fs.existsSync(path.join(k.records, "launches")) ? fs.readdirSync(path.join(k.records, "launches")) : []) {
    const l = readJSON(path.join(k.records, "launches", file));
    for (const target of l.identity && !["stopped", "undone"].includes(l.state) ? [l.identity.launcher_pid, -l.identity.pgid] : []) {
      try { process.kill(target, "SIGKILL"); } catch {}
    }
  }
}
const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`);
process.exit(failed.length ? 1 : 0);
