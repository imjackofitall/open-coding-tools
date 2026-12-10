// Level 2's requirements on real processes, one case each, beside the core path in level2-scenario.ts. Each case stages
// its own bound fixture kitchen (level2-kitchen.ts) and drives jstack's routes as Chiperus signs them, with a stand-in
// cook (level2-fake-cook.ts) that speaks the launch protocol and does what its plan says. It prints PASS or FAIL per
// check, each naming its requirement, and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, the Nodeterm canvas (run from a Nodeterm terminal), `cargo build --offline` in chipolata/native (for Chiperus's key).
// Run: bun jstack/harness/level2-cases.ts [case ...]
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FAKE_COOK } from "./level2-fake-cook.ts";
import { buildBroker, canvas, canvasRun, closeRun, type CardSpec, debugChipolata, git, jsonLines, type Kitchen, launchRecords, openPane, readJSON, show, stageKitchen, stopCooks } from "./level2-kitchen.ts";
import { installChipolataCook } from "./level2-model.ts";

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
function stage(name: string, cards: CardSpec[], extra: { checks?: Parameters<typeof stageKitchen>[0]["checks"]; cookLimit?: number; team?: string } = {}): Kitchen {
  const k = stageKitchen({
    name: `level2-${name}`, built, cards, checks: extra.checks ?? CHECKS, grant: ["docs/level2"], cookLimit: extra.cookLimit, team: extra.team,
    // The real Chipolata sits in the cook's libexec, so the sandbox profile it prints admits the installed Bun.
    installCook: (home) => {
      const real = path.join(home, ".chipolata/libexec/chipolata");
      fs.copyFileSync(debugChipolata, real);
      fs.chmodSync(real, 0o700);
      fs.writeFileSync(path.join(home, ".chipolata/bin/chipolata"), `#!${path.join(home, ".chipolata/libexec/bun")}\n${FAKE_COOK.replace("__REAL_CHIPOLATA__", real)}`, { mode: 0o700 });
    },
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
async function waitFor<T>(what: string, check: () => T, ms = 30_000): Promise<NonNullable<T>> {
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
// A card's version, as read_board gives it, for a card in a lane read_board does not read.
const blob = (k: Kitchen, card: string) => git(k.plans, "rev-parse", `HEAD:.plans/pilot/work/cards/${card}.md`);
const commitOf = (k: Kitchen, grep: string) => git(k.plans, "log", "--format=%H", "-F", "--grep", grep).trim();
const crashAt = (k: Kitchen, point?: string) => (point ? fs.writeFileSync(path.join(k.home, "crash-at"), point) : fs.rmSync(path.join(k.home, "crash-at")));
// A card write's receipt, from its operation record in the kitchen's Git folder, keyed by allocation and request ID.
const receipt = (k: Kitchen, alloc: string | undefined, request: string) =>
  readJSON(path.join(k.code, ".git/jstack/operations", `${createHash("sha256").update(`${k.kitchenId}/alloc-${alloc}/${request}`).digest("hex")}.json`)).receipt;
// A launch whose launcher was killed at its crash point, once the watcher has ended its group.
async function waitKilled(k: Kitchen, alloc: string | undefined, what: string) {
  await waitFor(`${what}: the launcher gone`, () => launch(k, alloc).identity && !processAlive(launch(k, alloc).identity.launcher_pid));
  await waitFor(`${what}: the group gone`, () => groupGone(launch(k, alloc).identity.pgid), 10_000);
  crashAt(k);
}

const cases: Record<string, () => Promise<void>> = {
  async canvas() {
    const at = canvasRun(), frame = () => fs.readFileSync(path.join(at, "frame"), "utf8");
    const pane = () => openPane(at, at, at, ["open-terminal", `--cwd=${at}`, "--cmd=/bin/sleep 60"]);
    const listed = (id: string) => canvas(at, "list").split("\n").some((line) => line.startsWith(`${id} `));
    const gone = pane(), live = pane(), firstFrame = frame();
    canvas(at, "close", "--node", gone);
    closeRun(at);
    note("canvas cleanup closes the remaining pane and frame after a pane has already gone", !listed(live) && !listed(firstFrame));
    const again = pane(), secondFrame = frame();
    note("the next pane opens on a new frame after the old frame is gone", secondFrame !== firstFrame && listed(again) && listed(secondFrame));
  },

  async cleanupOwnership() {
    const k = stage("cleanup-ownership", []);
    const outsider = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
    const pid = outsider.pid;
    if (!pid) throw new Error("Could not start the unrelated process");
    try {
      const start = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        env: { LC_ALL: "C", TZ: "UTC" }, encoding: "utf8",
      }).stdout.trim();
      const boot = spawnSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).stdout.trim();
      if (!start || !boot) throw new Error("Could not identify the unrelated process");
      const dir = path.join(k.records, "launches");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "unrelated.json");
      fs.writeFileSync(file, JSON.stringify({
        allocation: "unrelated", state: "started",
        identity: { boot, launcher_pid: pid, launcher_start: start, pgid: pid, watcher_start: start },
      }));
      try {
        await stopCooks(k);
        note("cleanup leaves a process from outside the fixture launch alive even when its recorded identity matches", processAlive(pid));
      } finally {
        fs.unlinkSync(file);
      }
    } finally {
      outsider.kill();
    }
  },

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
    note("R-JSTK-47 the refused launch changed nothing: no launch record of its own", launchRecords(k.records).length === 1);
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
    // The run's result is written as the baseline ends, just before the launch record takes it.
    const recorded = fs.statSync(path.join(k.records, l1.baseline?.run ?? "-", "result.json")).mtimeMs;
    note("R-JSTK-48 the cook changed nothing before the baseline record", written >= recorded, `${written} vs ${recorded}`);
    const second = allocationOf(open(k, "PIL-2"));
    // The station's reconcile result follows the stop.
    await waitFor("PIL-2 stopped and reconciled", () => k.events().find((e) => e.kind === "park" && e.subject === "PIL-2"));
    const l2 = launch(k, second), stop = cookLog(k, second).find((x) => x.sent?.verb === "ready")?.got;
    note("R-JSTK-48 a check that cannot run records blocked and answers stop", l2.baseline?.outcome === "blocked" && stop?.verb === "stop", JSON.stringify({ baseline: l2.baseline, stop }));
    note("R-JSTK-48 after stop no edit is made", !fs.existsSync(path.join(l2.station, "docs/level2/c.md")) && station(k, "PIL-2").state === "released", JSON.stringify(station(k, "PIL-2")));
    const row = (k.route("line_check", {}).json.result?.stations ?? []).find((s: { slice: string }) => s.slice === "PIL-2");
    note("R-JSTK-48 the line check names the released station's baseline blocked, so Chiperus reports it rather than resumes it", row?.state === "released" && row?.baseline === "blocked", JSON.stringify(row));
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
    const go4 = await waitFor("go", () => cookLog(k, fourth).find((x) => x.sent?.verb === "ready")?.got), l4 = launch(k, fourth);
    note("R-JSTK-48 the resumed launch records its own baseline before its go", fourth !== third && l4.baseline?.run !== launch(k, third).baseline?.run && go4?.verb === "go" && Date.parse(l4.baseline?.at) > Date.parse(launch(k, third).baseline?.at), JSON.stringify({ l4: l4.baseline, resumed: resumed.raw }));
  },

  // R-JSTK-43: a card write repeated with the same request ID and body answers once; another body is a conflict; two
  // allocations' same request ID are two writes. Then a launcher killed by its own SIGKILL after a suggest's plans
  // commit and before its reply: the launch's stop finishes the write from that commit, its scope request and receipt.
  async channel() {
    const k = stage("channel", [{ id: "PIL-1", owns: ["docs/level2/a.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/b.md"], check: "always" }, { id: "PIL-3", owns: ["docs/level2/c.md"], check: "always" }]);
    const claim = (evidence: string) => ({ send: { request: "c1", verb: "claim", item: "a1", result: "pass", evidence, note: "checked" } });
    plan(k, "PIL-1", [{ ready: true }, claim("e1"), claim("e1"), claim("e2"), { exit: 0 }]);
    plan(k, "PIL-2", [{ ready: true }, claim("e1"), { exit: 0 }]);
    const suggest = { request: "s1", verb: "suggest", text: "needs c2 as well", paths: ["docs/level2/c2.md"], why: "the change spans it" };
    plan(k, "PIL-3", [{ ready: true }, { send: suggest }, { wait: "never" }]);
    on(k);
    const one = allocationOf(open(k, "PIL-1")), two = allocationOf(open(k, "PIL-2"));
    await waitFor("both stopped", () => event(k, "launch", "stopped", one) && event(k, "launch", "stopped", two));
    const answers = cookLog(k, one).filter((x) => x.sent?.request === "c1").map((x) => x.got);
    note("R-JSTK-43 the repeat answers the first reply and writes nothing", answers[0]?.status === "done" && JSON.stringify(answers[0]) === JSON.stringify(answers[1]) && plansCommits(k, `alloc-${one}/c1`) === 1, JSON.stringify(answers));
    note("R-JSTK-43 another body under the same request ID is refused as a conflict", answers[2]?.status === "refused" && answers[2]?.code === "conflict", JSON.stringify(answers[2]));
    const other = cookLog(k, two).find((x) => x.sent?.request === "c1")?.got;
    note("R-JSTK-43 two allocations' same request ID run as two writes", other?.status === "done" && other?.commit !== answers[0]?.commit && plansCommits(k, `alloc-${two}/c1`) === 1, JSON.stringify(other));

    crashAt(k, "card-write-committed");
    const three = allocationOf(open(k, "PIL-3"));
    await waitKilled(k, three, "PIL-3 killed after its card write's commit");
    k.route("line_check", {});
    const events = k.events(), committed = commitOf(k, `alloc-${three}/s1`), finished = receipt(k, three, "s1");
    const scope = events.findIndex((e) => e.kind === "scope" && e.outcome === "requested" && e.record === `scope/${three}-s1`);
    const stopped = events.findIndex((e) => e.kind === "launch" && e.outcome === "stopped" && e.subject === three);
    note("R-JSTK-43 killed after a suggest's commit, before the reply: the launch's stop finishes it, scope requested before launch stopped, its receipt done with that one commit", scope >= 0 && scope < stopped &&
      finished?.status === "done" && finished?.commit === committed && plansCommits(k, `alloc-${three}/s1`) === 1 && !cookLog(k, three).some((x) => x.sent?.request === "s1" && x.got),
      JSON.stringify({ scope, stopped, finished, events: events.slice(-6) }));
  },

  // R-JSTK-40, a closed channel: a cook sends a card write and closes its channel without reading the reply. The write
  // commits once with its receipt, and the launch stops and its station is released.
  async closedChannel() {
    const k = stage("closed-channel", [{ id: "PIL-1", owns: ["docs/level2/cc.md"], check: "always" }]);
    const body = { request: "c1", verb: "claim", item: "a1", result: "pass", evidence: "e1", note: "checked" };
    plan(k, "PIL-1", [{ ready: true }, { close: body }, { exit: 0 }]);
    on(k);
    const a = allocationOf(open(k, "PIL-1"));
    await waitFor("stopped and reconciled", () => event(k, "launch", "stopped", a) && station(k, "PIL-1").state !== "live");
    note("R-JSTK-40 a channel closed after a card write: the write commits once, the launch stops and the station is released", plansCommits(k, `alloc-${a}/c1`) === 1 && station(k, "PIL-1").state === "released",
      JSON.stringify({ st: station(k, "PIL-1"), log: cookLog(k, a) }));
    const done = receipt(k, a, "c1");
    note("R-JSTK-40 the write's receipt is recorded, done with that one commit", done?.status === "done" && done?.commit === commitOf(k, `alloc-${a}/c1`), JSON.stringify(done));
  },

  // R-JSTK-40, races against a commit point. The kitchen switched off as an admitted launch reaches its card commit,
  // its launcher killed there: admitted work carries on, so recovery ends it confirmed, the card taken. An actor
  // revoked after a card write's commit, its launcher killed before the reply: past the commit point nothing is
  // checked again, so the launch's stop finishes the write with that one commit.
  async commitRaces() {
    const k = stage("commit-races", [{ id: "PIL-1", owns: ["docs/level2/cr1.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/cr2.md"], check: "always" }]);
    plan(k, "PIL-1", [{ wait: "switched" }, { ready: true }, { leaseLoop: true }]);
    on(k);
    crashAt(k, "launch-card-taken");
    const one = allocationOf(open(k, "PIL-1"));
    await waitFor("PIL-1's cook started", () => fs.existsSync(path.join(k.home, "cook-started")) && fs.readFileSync(path.join(k.home, "cook-started"), "utf8").includes(one ?? "-"));
    k.must("kitchen off", k.chef("__fixture-kitchen", k.code, "off"));
    touch(k, "switched");
    await waitKilled(k, one, "PIL-1 killed at its card commit");
    k.route("line_check", {});
    const l1 = launch(k, one);
    note("R-JSTK-40 the kitchen switched off as a launch reaches its card commit: admitted work carries on, confirmed then stopped, the card taken and the station released", l1.history?.some((h: { state: string }) => h.state === "confirmed") &&
      event(k, "launch", "stopped", one) !== undefined && /status: doing/.test(cardOnBranch(k, "PIL-1")) && station(k, "PIL-1").state === "released", JSON.stringify({ history: l1.history, st: station(k, "PIL-1") }));

    on(k);
    const body = { request: "c1", verb: "claim", item: "a1", result: "pass", evidence: "e1", note: "checked" };
    plan(k, "PIL-2", [{ ready: true }, { send: body }, { wait: "never" }]);
    crashAt(k, "card-write-committed");
    const two = allocationOf(open(k, "PIL-2"));
    await waitKilled(k, two, "PIL-2 killed after its card write's commit");
    k.must("actor revoke", k.chef("__fixture-actor-revoke", k.code));
    k.must("actor grant", k.chef("__fixture-actor-grant", k.code, k.chiperusKey));
    const line = k.route("line_check", {}), done = receipt(k, two, "c1");
    note("R-JSTK-40 an actor revoked after a card write's commit, its launcher killed before the reply: the stop finishes it done with that one commit", line.exit === 0 && done?.status === "done" &&
      done?.commit === commitOf(k, `alloc-${two}/c1`) && plansCommits(k, `alloc-${two}/c1`) === 1, `${line.raw}\n${JSON.stringify(done)}`);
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
    const parkOp = randomUUID(), park = k.route("park_cook", { operation: parkOp, slice: "PIL-1" });
    await waitFor("parked", () => event(k, "park", "parked", "PIL-1"));
    const head = git(launch(k, first).station, "log", "-1", "--format=%s");
    const signalled = cookLog(k, first).some((x) => x.sent?.verb === "lease" && x.got?.park?.deadline);
    note("R-JSTK-4 the park signal and its deadline come in a lease answer, and the station ends parked with a wip: commit", park.json.status === "accepted" && signalled && /^wip: park/.test(head) && event(k, "launch", "stopped", first) !== undefined, head);
    const parked = (k.route("line_check", {}).json.result?.stations ?? []).find((s: { slice: string }) => s.slice === "PIL-1");
    note("line check: a parked station still names the park_cook operation that parked it", parked?.state === "parked" && String(parked?.park ?? "").endsWith(parkOp), JSON.stringify(parked));
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    const resumed = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-PIL-1b", reason: "resume" });
    const second = allocationOf(resumed);
    await waitFor("the resumed cook confirmed", () => event(k, "launch", "confirmed", second));
    const previous = launch(k, first), current = launch(k, second);
    note("R-JSTK-4 the resume starts a fresh cook in the same station on the same base with the same brief", second !== first &&
      current.station === previous.station && current.base === previous.base && current.brief === previous.brief, resumed.raw);
    const replace = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-PIL-1c", reason: "replace" });
    note("R-CHEF-10 a replacement while the old group lives is refused, with a replace refused event, and no cook opens", replace.json.code === "not-stopped" && event(k, "replace", "refused", "PIL-1") !== undefined &&
      launchRecords(k.records).length === 2, replace.raw);
    const loose = allocationOf(open(k, "PIL-2"));
    await waitFor("PIL-2 dirty", () => event(k, "park", "dirty", "PIL-2"));
    const refused = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-2", holder: "cook-PIL-2b", reason: "resume" });
    note("R-JSTK-4 a cook that leaves uncommitted files ends dirty, its files kept, and is never resumed", refused.json.code === "not-resumable" &&
      fs.existsSync(path.join(launch(k, loose).station, "docs/level2/z.md")), refused.raw);
  },

  // R-JSTK-13 and R-JSTK-4 on a sliced card: a resume whose launcher dies before it takes the slice changes nothing on
  // the board, so the next resume takes the slice from the allocation the board still names.
  async resumeAgain() {
    const k = stage("resume-again", [{ id: "PIL-1", owns: ["docs/level2/ra.md"], check: "always", slices: ["s1"] }]);
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const first = allocationOf(open(k, "PIL-1", "s1"));
    await waitFor("s1 confirmed", () => event(k, "launch", "confirmed", first));
    k.route("park_cook", { operation: randomUUID(), slice: "PIL-1.s1" });
    await waitFor("s1 parked", () => event(k, "park", "parked"));
    const resume = () => k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1.s1", holder: "cook-s1", reason: "resume" });
    fs.writeFileSync(path.join(k.home, "crash-at"), "launch-spawned");
    const failed = allocationOf(resume());
    await waitFor("the failed resume's launcher gone", () => launch(k, failed).identity && !processAlive(launch(k, failed).identity.launcher_pid));
    fs.rmSync(path.join(k.home, "crash-at"));
    await waitFor("the failed resume ended", () => (k.route("line_check", {}), event(k, "launch", "failed", failed)));
    const again = resume(), third = allocationOf(again);
    await waitFor("the next resume confirmed or ended", () => !third || event(k, "launch", "confirmed", third) || ["stopped", "undone"].includes(launch(k, third).state)).catch(() => {});
    note("R-JSTK-13 a resume that died before taking the slice leaves it resumable: the next resume takes it and is confirmed", event(k, "launch", "confirmed", third) !== undefined,
      JSON.stringify({ again: again.raw, reason: launch(k, third).reason, history: launch(k, third).history }));
  },

  // The hand-in channel's row of the route table: a finalise asked before the launch is confirmed is answered no,
  // nothing seals, and a hand-in refused event names the durable decision and its reason.
  async finaliseNo() {
    const k = stage("finalise-no", [{ id: "PIL-1", owns: ["docs/level2/fn.md"], check: "always" }]);
    plan(k, "PIL-1", [{ finalise: true }, { exit: 0 }]);
    on(k);
    const a = allocationOf(open(k, "PIL-1"));
    const decision = await waitFor("the decision", () => {
      const d = readJSON(path.join(k.records, `finalise/${a}.json`));
      return d.answer === "no" && d;
    });
    const refused = await waitFor("the hand-in refused", () => event(k, "hand-in", "refused", "PIL-1"));
    const log = await waitFor("the cook's refusal byte", () => {
      const rows = cookLog(k, a);
      return rows.some((x) => x.finalise === 0) && rows;
    });
    note("R-JSTK-24 a finalise answered no records why the launch cannot finalise, and nothing seals", refused.record === `finalise/${a}.json` &&
      decision.reason === "the launch is started, not confirmed" && !event(k, "hand-in", "sealed"), JSON.stringify({ decision, refused, log }));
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
      launchRecords(k.records).length === 1, off.raw);
    const status = k.route("kitchen_status", {}).json.result;
    note("R-JSTK-6 the switch record verifies against the chef's key", status?.switch?.state === "off" && status?.switch?.recorded === true, JSON.stringify(status?.switch));
    touch(k, "go-finalise");
    await waitFor("the hand-in sealed", () => event(k, "hand-in", "sealed"));
    note("R-JSTK-24 a hand-in finalising while the kitchen is off seals and waits", readJSON(path.join(k.records, `review/${first}/handin.json`)).eligible === true);
  },

  // R-JSTK-24 (revocation): revoked before the finalise yes is durable, after it, and a kill between the decision and
  // its answer. Revoked before, the cook is answered no, or its group is stopped before it asks: either way no yes.
  async revocation() {
    const before = stage("revoke-before", [{ id: "PIL-1", owns: ["docs/level2/g.md"], check: "always" }]);
    plan(before, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/g.md", text: "g\n" }, { wait: "revoked" }, { finalise: true }]);
    on(before);
    const a = allocationOf(open(before, "PIL-1"));
    await waitFor("confirmed", () => event(before, "launch", "confirmed", a));
    before.must("actor revoke", before.chef("__fixture-actor-revoke", before.code));
    touch(before, "revoked");
    await waitFor("stopped", () => event(before, "launch", "stopped", a));
    note("R-JSTK-24 revoked before the yes: no yes is given, nothing seals, and the group stops", readJSON(path.join(before.records, `finalise/${a}.json`)).answer !== "yes" &&
      !cookLog(before, a).some((x) => x.finalise === 1) && !fs.existsSync(path.join(before.records, `review/${a}`)), JSON.stringify(cookLog(before, a)));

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

    // R-JSTK-20 and R-JSTK-24, the recovery that can prove: killed after the cook's completion and before the seal,
    // reconcile seals the hand-in from the cook's journal, its commit and the decision's snapshot.
    const done = stage("seal-kill", [{ id: "PIL-1", owns: ["docs/level2/s.md"], check: "always" }]);
    plan(done, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/s.md", text: "s\n" }, { finalise: true }]);
    on(done);
    fs.writeFileSync(path.join(done.home, "crash-at"), "finalise-completed");
    const s = allocationOf(open(done, "PIL-1"));
    await waitFor("the completion and the launcher gone", () => cookLog(done, s).some((x) => x.completion) && !processAlive(launch(done, s).identity?.launcher_pid));
    await waitFor("the group gone", () => groupGone(launch(done, s).identity?.pgid));
    const unsealed = !fs.existsSync(path.join(done.records, `review/${s}/handin.json`));
    done.route("line_check", {});
    await waitFor("the hand-in sealed", () => event(done, "hand-in", "sealed"));
    const sealed = readJSON(path.join(done.records, `review/${s}/handin.json`)), head = git(launch(done, s).station, "rev-parse", "HEAD").trim();
    note("R-JSTK-20 and R-JSTK-24 killed after the completion, before the seal: reconcile seals the hand-in from evidence, once, eligible", unsealed && sealed.candidate === head &&
      sealed.eligible === true && station(done, "PIL-1").state === "sealed" && done.events().filter((e) => e.kind === "hand-in" && e.outcome === "sealed").length === 1, JSON.stringify({ sealed, st: station(done, "PIL-1") }));
  },

  // Revocation ends the allocation ("Allocations"): once the actor grant behind it is revoked, the checkout grant
  // rescoped, or the binding revoked, a live cook's card write is refused as ended, its lease answers not held, and a
  // cook that never asks again has its group stopped. PIL-1's cook asks past a durable finalise yes, which the watcher
  // leaves alone, so its answers come from the launcher and not a group kill. A binding revocation ends each live
  // allocation on its launch record.
  async revokeLive() {
    const revokes = {
      actor: (k: Kitchen) => k.chef("__fixture-actor-revoke", k.code),
      scope: (k: Kitchen) => k.chef("__fixture-binding-scope", k.code, k.checkRevision, "docs/level2"),
      binding: (k: Kitchen) => k.chef("__fixture-binding-revoke", k.code),
    };
    for (const [name, revoke] of Object.entries(revokes)) {
      const k = stage(`revoke-live-${name}`, [{ id: "PIL-1", owns: ["docs/level2/a.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/b.md"], check: "always" }]);
      plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/a.md", text: "a\n" }, { finalise: "later" }, { wait: "revoked" },
        { send: { request: "c1", verb: "claim", item: "a1", result: "pass", evidence: "e", note: "n" } }, { send: { verb: "lease" } }, { complete: true }]);
      plan(k, "PIL-2", [{ ready: true }, { wait: "never" }]);
      on(k);
      const one = allocationOf(open(k, "PIL-1")), two = allocationOf(open(k, "PIL-2"));
      await waitFor("PIL-2 confirmed, PIL-1 past a durable yes", () => event(k, "launch", "confirmed", two) && readJSON(path.join(k.records, `finalise/${one}.json`)).answer === "yes" && cookLog(k, one).some((x) => x.finalise === 1));
      k.must(`${name} revoked`, revoke(k));
      touch(k, "revoked");
      const { claim, lease } = (await waitFor("the claim and the lease after it answered", () => {
        const log = cookLog(k, one), at = log.findIndex((x) => x.sent?.request === "c1");
        const next = at >= 0 ? log.slice(at + 1).find((x) => x.sent?.verb === "lease") : undefined;
        return next ? { claim: log[at].got, lease: next.got } : null;
      }))!;
      note(`revocation (${name}): a live cook's card write is refused as ended and writes nothing, and its lease answers not held`, claim?.status === "refused" && claim?.code === "ended" && plansCommits(k, `alloc-${one}/c1`) === 0 && lease?.held === false, JSON.stringify({ claim, lease }));
      const id = launch(k, two).identity;
      await waitFor(`${name}: PIL-2's group gone`, () => groupGone(id.pgid), 10_000).catch(() => false);
      note(`revocation (${name}): a live cook that never asks again has its group stopped`, groupGone(id.pgid), JSON.stringify(launch(k, two)));
      if (name === "binding") {
        note("revocation (binding): each live allocation is ended on its launch record", [one, two].every((a) => /revoked the binding/.test(launch(k, a).ended ?? "")), JSON.stringify({ one: launch(k, one).ended, two: launch(k, two).ended }));
      }
    }
  },

  // R-JSTK-32 and R-JSTK-42: the watcher ends the group when the launcher dies, and a launcher killed before it opens
  // the latch leaves no cook started. The watcher killed by its own SIGKILL once the cook is in the group: the
  // launcher ends the group, so no cook runs unwatched.
  async watcher() {
    const k = stage("watcher", [{ id: "PIL-1", owns: ["docs/level2/j.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/k.md"], check: "always" }, { id: "PIL-3", owns: ["docs/level2/w.md"], check: "always" }]);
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
    plan(k, "PIL-3", [{ ready: true }, { leaseLoop: true }]);
    crashAt(k, "watcher-started");
    const third = allocationOf(open(k, "PIL-3"));
    await waitFor("the third launch stopped", () => launch(k, third).state === "stopped", 10_000).catch(() => {});
    crashAt(k);
    const l3 = launch(k, third);
    note("R-JSTK-32 the watcher killed with the cook in its group: the launcher ends the group, so no cook runs unwatched, and the launch stops", l3.state === "stopped" && groupGone(l3.identity?.pgid) &&
      l3.chipolata > 0 && !processAlive(l3.chipolata), JSON.stringify({ state: l3.state, history: l3.history, chipolata: l3.chipolata }));
  },

  // R-JSTK-13: the launcher killed after each launch step it takes. Before the card's plans commit the card's lane
  // and the slot are as before; from that commit on the launch ends confirmed, then stopped, the card taken and the
  // station released and resumable.
  async crash() {
    const points = ["launch-spawned", "launch-started", "launch-card-taken", "launch-confirmed", "launch-baseline"];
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
      if (point === "launch-spawned" || point === "launch-started") {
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
      launchRecords(k.records).length === 1 && !("PIL-2" in readJSON(path.join(k.records, "reservations.json")).slices), `${first.raw}\n${second.raw}`);
  },

  // R-JSTK-5 and R-PLANS-26: an invalid check list entry and an imported card outside the grant are refused naming
  // each reason, with nothing changed, yet stay readable and the chef can edit them; a check is built from the grant's
  // commit. Chiperus rewords only a card in Ideas.
  async admission() {
    const k = stage("admission", [
      { id: "PIL-1", owns: ["docs/level2/n.md"], check: "bad" },
      { id: "PIL-2", owns: ["src/outside.md"], check: "missing" },
      { id: "PIL-3", owns: ["docs/level2/o.md"], check: "always" },
      { id: "PIL-4", status: "idea", owns: ["docs/level2/p.md"], check: "always" },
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
    const reword = k.route("card_edit", { operation: randomUUID(), card: "PIL-2", version: two?.version, action: "reword", value: "New words." });
    note("R-PLANS-26 Chiperus may not reword a card outside Ideas, and nothing is written", reword.json.code === "not-idea" && !/New words\./.test(cardOnBranch(k, "PIL-2")), reword.raw);
    const write = { mutations: [{ kind: "card", card: "PIL-2", version: two?.version, by: "Ben", actions: [{ do: "edit", field: "body", was: two?.words, to: "New words." }] }] };
    const edited = k.chef("__fixture-plans-write", k.code, JSON.stringify(write));
    note("R-PLANS-26 the chef's plans write edits the imported card's words, the rest left as imported", edited.status === 0 && /"status":"done"/.test(edited.stdout) &&
      /New words\./.test(cardOnBranch(k, "PIL-2")) && /src\/outside\.md/.test(cardOnBranch(k, "PIL-2")), show(edited));
    const idea = k.route("card_edit", { operation: randomUUID(), card: "PIL-4", version: blob(k, "PIL-4"), action: "reword", value: "Idea words." });
    note("R-PLANS-26 Chiperus rewords a card in Ideas", idea.json.status === "done" && /Idea words\./.test(cardOnBranch(k, "PIL-4")), idea.raw);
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
    open(k, "PIL-1");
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
  // station is refused before any process starts, and its steps are undone. The real cook's profile passes, and the
  // baseline runs under it, so a check run at the base reaches no more than the cook's own check does.
  async boundary() {
    const k = stage("boundary", [
      { id: "PIL-1", owns: ["docs/level2/p.md"], check: "always" },
      { id: "PIL-2", owns: ["docs/level2/q.md"], check: "always" },
      { id: "PIL-3", owns: ["docs/level2/q3.md"], check: "reach" },
    ], {
      // Passes only where the plans root, the kitchen's records and the chef's home folder are all unreadable.
      checks: ({ code, plans }) => [...CHECKS, { id: "reach", run: ["/bin/sh", "-c", `! ls '${plans}' && ! ls '${code}/.git/jstack' && ! ls '${path.dirname(code)}/home'`] }],
    });
    plan(k, "PIL-2", [{ ready: true }, { leaseLoop: true }]);
    plan(k, "PIL-3", [{ ready: true }, { exit: 0 }]);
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
    const reach = allocationOf(open(k, "PIL-3"));
    const baseline = await waitFor("PIL-3's baseline", () => launch(k, reach).baseline);
    note("R-JSTK-38 the baseline runs in the cook's sandbox: a check at the base cannot read the plans root, the records or the chef's home", baseline.outcome === "passed", JSON.stringify(baseline));
  },

  // The line check's view of a live cook, which Chiperus judges it by: from the allocation's journal the age of its
  // last output, a command running, and context and spend as fractions of the window and the kitchen's
  // cook_spend_usd; and a park once asked.
  async line() {
    const k = stage("line", [{ id: "PIL-1", owns: ["docs/level2/r.md"], check: "always" }], { team: "cook_spend_usd = 2\n" });
    // The cook never checks its lease again, so the park it is asked for stays pending.
    plan(k, "PIL-1", [{ ready: true }, { journal: [{ type: "usage", contextTokens: 900, totalTokens: 1000, contextWindow: 1000, apiPriceMicrousd: 1_000_000 }, { type: "command-start", name: "run_check" }] }, { wait: "never" }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    await waitFor("confirmed", () => event(k, "launch", "confirmed", alloc));
    const row = () => (k.route("line_check", {}).json.result?.stations ?? []).find((s: { slice: string }) => s.slice === "PIL-1");
    const phases = [{ name: "Work", tasks: [{ content: "Write r.md", status: "in_progress" }] }];
    fs.mkdirSync(path.join(k.code, ".scratch/todos"), { recursive: true });
    fs.writeFileSync(path.join(k.code, ".scratch/todos/PIL-1.json"), JSON.stringify({ name: "PIL-1", at: new Date().toISOString(), phases }));
    const seen = await waitFor("the journal read", () => (row()?.context != null ? row() : null));
    note("line check: context and spend are the journal's last usage over the window and cook_spend_usd, the running check shows, and the output age is the journal's", Math.abs(seen.context - 0.9) < 1e-9 && Math.abs(seen.spend - 0.5) < 1e-9 &&
      seen.running === true && seen.output_age < 60 && seen.parking === false && seen.allocation === alloc, JSON.stringify(seen));
    note("line check: each station carries its to-do list from [paths.shared] todos", JSON.stringify(seen.todos) === JSON.stringify(phases), JSON.stringify(seen.todos));
    const parkOp = randomUUID();
    k.route("park_cook", { operation: parkOp, slice: "PIL-1" });
    const parking = row();
    note("line check: a park asked shows as parking, naming the park_cook operation", parking?.parking === true && String(parking?.park ?? "").endsWith(parkOp), JSON.stringify(parking));
    // R-PLANS-2: todos resolves as every [paths.shared] key does, so a bound kitchen's todos under .plans/ is refused.
    const config = path.join(k.code, "kitchen.config"), kept = fs.readFileSync(config, "utf8");
    fs.writeFileSync(config, kept.replace('todos = ".scratch/todos"', 'todos = ".plans/todos"'));
    const refused = k.route("line_check", {});
    fs.writeFileSync(config, kept);
    note("R-PLANS-2 the line check refuses a bound kitchen's todos under .plans/, naming the key", refused.json.code === "bad-plans-path" && /todos/.test(refused.json.reason ?? ""), refused.raw);
  },

  // When level 2 ships, cards already in Doing or Review are checked once, in place: one that passes is admitted
  // naming Chiperus; one that fails stays unadmitted in its lane with its reasons, no cook opens on it, and the chef
  // re-admits it in place once its reasons are fixed.
  async inPlace() {
    const k = stage("in-place", [
      { id: "PIL-1", status: "doing", owns: ["docs/level2/t.md"], check: "always" },
      { id: "PIL-2", status: "doing", owns: ["src/outside.md"], check: "always" },
      { id: "PIL-3", status: "review", owns: ["docs/level2/u.md"], check: "missing" },
    ]);
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const cards = board(k), one = cards.find((c) => c.id === "PIL-1"), two = cards.find((c) => c.id === "PIL-2");
    const marker = readJSON(path.join(k.records, "admissions/level2.json"));
    note("in place: a Doing card that meets the rules is admitted naming Chiperus, in its lane", one?.admissible === true && one?.lane === "doing" && one?.admission?.executive_chef !== undefined, JSON.stringify(one));
    note("in place: a Doing card that fails stays unadmitted in Doing, read_board naming each reason", two?.admissible === false && two?.lane === "doing" && two?.reasons.join().includes("src/outside.md") && two?.admission === null, JSON.stringify(two));
    note("in place: a Review card that fails gets no admission, its reasons recorded once", !fs.existsSync(path.join(k.records, "admissions/PIL-3.json")) && marker?.checked?.["PIL-3"]?.join().includes("missing"), JSON.stringify(marker));
    const refused = open(k, "PIL-2");
    note("in place: no cook opens on the unadmitted card", refused.json.code === "not-admissible" && !fs.existsSync(path.join(k.records, "launches")), refused.raw);
    const opened = open(k, "PIL-1");
    note("in place: the admitted Doing card's slice opens", opened.json.status === "accepted", opened.raw);
    const early = k.chef("__fixture-admit", k.code, "PIL-2");
    note("in place: re-admitting before the reason is fixed is refused naming it, and writes nothing", early.status !== 0 && /outside/.test(early.stderr + early.stdout) && !fs.existsSync(path.join(k.records, "admissions/PIL-2.json")), early.stderr + early.stdout);
    k.must("grant src", k.chef("__fixture-binding-scope", k.code, k.checkRevision, "docs/level2", "src"));
    k.must("re-admit", k.chef("__fixture-admit", k.code, "PIL-2"));
    const again = board(k).find((c) => c.id === "PIL-2");
    note("in place: once fixed, the chef re-admits it in place: admitted, still in Doing, with an admitted event", again?.admissible === true && again?.lane === "doing" && event(k, "card", "admitted", "PIL-2") !== undefined &&
      /status: doing/.test(cardOnBranch(k, "PIL-2")), JSON.stringify(again));
  },

  // R-JSTK-7: a check with proves that exits 0 fails unless its fresh report holds exactly one passing test of that
  // exact name. Each card's baseline runs its check once, at the base, in the cook's sandbox, which writes only its
  // scratch folder, so the report is a path under $TMPDIR.
  async proves() {
    const report = (body: string) => ["/bin/sh", "-c", `printf '%s' '<testsuite>${body}</testsuite>' > "$TMPDIR/junit.xml"`];
    const test = (name: string, inner = "") => (inner ? `<testcase name="${name}">${inner}</testcase>` : `<testcase name="${name}"/>`);
    const checks = [
      { id: "passes", run: report(test("greets") + test("other")), proves: "greets", report: "junit.xml" },
      { id: "absent", run: report(test("greets later")), proves: "greets", report: "junit.xml" },
      { id: "skipped", run: report(test("greets", "<skipped/>")), proves: "greets", report: "junit.xml" },
      { id: "twice", run: report(test("greets") + test("greets")), proves: "greets", report: "junit.xml" },
    ];
    const k = stage("proves", checks.map((c, i) => ({ id: `PIL-${i + 1}`, owns: [`docs/level2/proves-${i}.md`], check: c.id })), { checks });
    on(k);
    const outcome: Record<string, string> = {};
    for (const [i, c] of checks.entries()) {
      plan(k, `PIL-${i + 1}`, [{ ready: true }, { exit: 0 }]);
      const alloc = allocationOf(open(k, `PIL-${i + 1}`));
      outcome[c.id] = await waitFor(`${c.id}'s baseline`, () => launch(k, alloc).baseline?.outcome);
    }
    note("R-JSTK-7 a check with proves passes when its fresh report holds one passing test of that exact name", outcome.passes === "passed", JSON.stringify(outcome));
    note("R-JSTK-7 it fails when the report lacks that name, has it skipped, or has it twice, though the command exits 0", outcome.absent === "failed" && outcome.skipped === "failed" && outcome.twice === "failed", JSON.stringify(outcome));
  },

  // R-JSTK-7 in the cook: a real Chipolata cook's own check, in its sandbox, passes a proves check whose report it
  // writes under $TMPDIR, so the cook hands in; the baseline at the base failed it, and left nothing in the station.
  async provesCook() {
    const file = "docs/level2/greets.md";
    const run = ["/bin/sh", "-c", `grep -q hello ${file} && printf '%s' '<testsuite><testcase name="greets"/></testsuite>' > "$TMPDIR/junit.xml"`];
    const k = stageKitchen({
      name: "level2-proves-cook", built, cards: [{ id: "PIL-1", owns: [file], check: "greets" }], grant: ["docs/level2"],
      checks: [{ id: "greets", run, proves: "greets", report: "junit.xml", inputs: ["docs/level2"] }],
      installCook: (home) => installChipolataCook(home, path.join(home, "model.log"), [{ tool: "create_file", arguments: { path: file, text: "hello\n" } }, { tool: "run_check", arguments: {} }]),
    });
    stages.push(k);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    const sealed = await waitFor("the hand-in sealed or the launch stopped", () => event(k, "hand-in", "sealed") ?? event(k, "launch", "stopped", alloc), 180_000);
    const l = launch(k, alloc);
    note("R-JSTK-7 a proves check passes in the real cook's sandbox, and its hand-in seals", sealed?.kind === "hand-in" && readJSON(path.join(k.records, `review/${alloc}/handin.json`)).eligible === true, JSON.stringify({ sealed, baseline: l.baseline }));
    note("R-JSTK-7 the baseline failed it at the base and left no report in the station", l.baseline?.outcome === "failed" && !fs.existsSync(path.join(l.station, "junit.xml")), JSON.stringify(l.baseline));
  },

  // R-JSTK-17: a launch whose process starts but never sends ready is stopped, its whole group, and its slot and station
  // are given back only once no member of the group is alive.
  async readyWait() {
    const k = stage("ready", [{ id: "PIL-1", owns: ["docs/level2/v.md"], check: "always" }]);
    fs.writeFileSync(path.join(k.home, "fixture-patience"), "4s");
    plan(k, "PIL-1", [{ wait: "never" }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    const id = await waitFor("the cook started", () => (fs.existsSync(path.join(k.home, "cook-started")) ? launch(k, alloc).identity : null));
    // The station's reconcile result follows the launch's own stop.
    const stopped = await waitFor("the launch stopped and reconciled", () => k.events().find((e) => e.kind === "launch" && ["stopped", "failed"].includes(e.outcome) && e.subject === alloc) &&
      k.events().find((e) => e.kind === "park" && e.subject === "PIL-1"));
    const gone = groupGone(id.pgid), slots = k.route("kitchen_status", {}).json.result?.cooks?.working;
    const st = fs.existsSync(path.join(k.records, "stations/PIL-1.json")) ? station(k, "PIL-1") : null;
    note("R-JSTK-17 a cook that never sends ready: jstack stops its group, then gives back the slot and the station's lease", gone && slots === 0 && (!st || (st.state !== "live" && !st.holder)) &&
      !cookLog(k, alloc).some((x) => x.sent?.verb === "ready") && /status: ready/.test(cardOnBranch(k, "PIL-1")), JSON.stringify({ stopped, gone, slots, st }));
  },

  // R-JSTK-48: a baseline slower than the ready wait is not a silent cook. The cook sent ready, so the ready wait no
  // longer applies, and the baseline runs to its own outcome.
  async slowBaseline() {
    const k = stage("slow-baseline", [{ id: "PIL-1", owns: ["docs/level2/sb.md"], check: "slow" }], { checks: [...CHECKS, { id: "slow", run: ["/bin/sleep", "6"] }] });
    fs.writeFileSync(path.join(k.home, "fixture-patience"), "3s");
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    await waitFor("the answer to ready, or the launch ended", () => cookLog(k, alloc).find((x) => x.sent?.verb === "ready")?.got ?? k.events().find((e) => e.kind === "launch" && ["stopped", "failed"].includes(e.outcome) && e.subject === alloc), 20_000);
    const go = cookLog(k, alloc).find((x) => x.sent?.verb === "ready")?.got;
    note("R-JSTK-48 a baseline slower than the ready wait runs to its end: the cook is answered go with the baseline passed, and is not stopped", go?.verb === "go" && go?.baseline?.outcome === "passed" && !event(k, "launch", "failed", alloc),
      JSON.stringify({ go, launch: launch(k, alloc).history }));
  },

  // R-JSTK-2: a cook that stops checking its lease shows as quiet with the true age of its last check; a process in its
  // sandbox cannot write or touch the lease or any host record; only a lease check over the card channel renews it.
  async lease() {
    const k = stage("lease", [{ id: "PIL-1", owns: ["docs/level2/w.md"], check: "always" }]);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { wait: "again" }, { lease: true }, { wait: "never" }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    const beat = await waitFor("the first heartbeat", () => station(k, "PIL-1").heartbeat);
    await sleep(3000);
    const row = (k.route("line_check", {}).json.result?.stations ?? []).find((s: { slice: string }) => s.slice === "PIL-1");
    note("R-JSTK-2 a cook that stops checking its lease shows in the line check with the true age of its last check", row?.heartbeat_age >= 3 && row?.heartbeat_age < 30, JSON.stringify(row));
    const l = launch(k, alloc), scratch = fs.mkdtempSync(path.join("/private/tmp", "lease-probe-"));
    const profile = spawnSync(debugChipolata, ["--managed-profile", l.station, scratch], { encoding: "utf8" }).stdout;
    const records = [path.join(k.records, "stations/PIL-1.json"), path.join(k.records, `launches/${alloc}.json`), path.join(k.records, "reservations.json")];
    const before = records.map((f) => fs.statSync(f).mtimeMs);
    const tries = records.flatMap((f) => [["/usr/bin/touch", f], ["/bin/sh", "-c", `printf '{}' > '${f}'`]]).map((argv) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, ...argv], { cwd: l.station, encoding: "utf8" }).status);
    fs.rmSync(scratch, { recursive: true });
    note("R-JSTK-2 a process in the cook's sandbox cannot write or touch the lease or a host record, and the heartbeat stays", profile.includes("(deny default)") && tries.every((s) => s !== 0) &&
      records.every((f, i) => fs.statSync(f).mtimeMs === before[i]) && station(k, "PIL-1").heartbeat === beat, JSON.stringify(tries));
    touch(k, "again");
    const renewed = await waitFor("the second lease check", () => (station(k, "PIL-1").heartbeat !== beat ? station(k, "PIL-1").heartbeat : null));
    note("R-JSTK-2 only the lease check over the card channel renews the heartbeat", Date.parse(renewed) > Date.parse(beat) && cookLog(k, alloc).filter((x) => x.sent?.verb === "lease").length === 2, `${beat} -> ${renewed}`);
  },

  // R-JSTK-1 and R-PLANS-12: a slice of a Doing card Chiperus admitted opens in its own station; a request from any
  // other actor is refused; the writer refuses a cook naming another card, a verb a cook may not write, and a change
  // to a card's words under a live allocation, writing nothing.
  async writer() {
    const k = stage("writer", [{ id: "PIL-1", status: "doing", owns: ["docs/level2/x.md"], check: "always", slices: ["s1", "s2"] }, { id: "PIL-2", owns: ["docs/level2/x2.md"], check: "always" }]);
    const other = { request: "c1", verb: "log", card: "PIL-2", text: "a note on another card" };
    plan(k, "PIL-1", [{ ready: true }, { send: other }, { send: { request: "c2", verb: "verify", item: "a1" } }, { leaseLoop: true }]);
    on(k);
    const stranger = generateKeyPairSync("ed25519").privateKey;
    const foreign = k.route("open_cook", openRequest(k, "PIL-1", "s1"), { by: stranger });
    note("R-JSTK-1 a request signed by any actor but the kitchen's Chiperus is refused, and nothing opens", foreign.json.status === "refused" && !fs.existsSync(path.join(k.records, "launches")), foreign.raw);
    const alloc = allocationOf(open(k, "PIL-1", "s1"));
    await waitFor("s1 confirmed", () => event(k, "launch", "confirmed", alloc));
    const l = launch(k, alloc);
    note("R-JSTK-1 a slice of a card admitted in Doing opens in its own station, a standalone repository on its own branch", l.station === path.join(k.code, ".stations/PIL-1.s1") &&
      git(l.station, "symbolic-ref", "HEAD") === "refs/heads/slice/PIL-1.s1" && fs.statSync(path.join(l.station, ".git")).isDirectory() && !fs.existsSync(path.join(l.station, ".git/objects/info/alternates")), l.station);
    const commits = Number(git(k.plans, "rev-list", "--count", "HEAD"));
    const sent = () => cookLog(k, alloc).filter((x) => /^c\d$/.test(x.sent?.request ?? "")).map((x) => x.got);
    const answers = (await waitFor("both answers", () => (sent().length === 2 ? sent() : null)))!;
    note("R-PLANS-12 a cook naming another card than its allocation's is refused", answers[0]?.code === "wrong-card", JSON.stringify(answers[0]));
    note("R-PLANS-12 a write the writer table does not give a cook is refused", answers[1]?.status === "refused" && answers[1]?.code === "bad-verb", JSON.stringify(answers[1]));
    const reword = k.route("card_edit", { operation: randomUUID(), card: "PIL-1", version: board(k).find((c) => c.id === "PIL-1")?.version, action: "reword", value: "New words." });
    note("R-PLANS-12 a change to the words of a card in Doing is refused, and none of these wrote anything", reword.json.code === "not-idea" && Number(git(k.plans, "rev-list", "--count", "HEAD")) === commits &&
      !/a note on another card/.test(cardOnBranch(k, "PIL-2")), reword.raw);
  },

  // R-PLANS-22 and R-PLANS-13 (jstack's part): the code repository once tracked .plans/, and a file outside it now
  // holds the same bytes as one under it. A station holds only its base commit, tree and blobs, with no .plans/ path
  // in any tree, and names no plans path, gitlink or credential to its cook. A launch whose base tree holds .plans/
  // is refused before a cook sees any object.
  async objects() {
    const k = stage("objects", [{ id: "PIL-1", owns: ["docs/level2/y.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/y2.md"], check: "always" }]);
    const shared = "the same bytes, once a plans record\n";
    fs.mkdirSync(path.join(k.code, ".plans/old"), { recursive: true });
    fs.writeFileSync(path.join(k.code, ".plans/old/note.md"), shared);
    git(k.code, "add", "-f", ".plans/old/note.md");
    git(k.code, "commit", "-qm", "the code repository tracks .plans/");
    git(k.code, "rm", "-rq", ".plans/old");
    fs.writeFileSync(path.join(k.code, "docs/level2/shared.md"), shared);
    git(k.code, "add", "docs/level2/shared.md");
    git(k.code, "commit", "-qm", "the plans moved out, a file keeps the same bytes");
    for (const c of ["PIL-1", "PIL-2"]) plan(k, c, [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const alloc = allocationOf(open(k, "PIL-1"));
    await waitFor("confirmed", () => event(k, "launch", "confirmed", alloc));
    const l = launch(k, alloc), st = l.station;
    const reachable = new Set(git(st, "rev-list", "--objects", "--all").split("\n").map((x) => x.split(" ")[0]));
    const all = git(st, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").split("\n");
    const commits = git(st, "rev-list", "--all").split("\n");
    const names = commits.flatMap((c) => git(st, "ls-tree", "-r", "-t", "--name-only", c).split("\n"));
    const blob = git(k.code, "rev-parse", "HEAD:docs/level2/shared.md");
    const holding = git(st, "ls-tree", "-r", "HEAD").split("\n").filter((x) => x.includes(blob));
    note("R-PLANS-22 the station holds only its base commit with its tree and blobs, the base a shallow boundary, and no .plans/ path in any tree", all.every((o) => reachable.has(o)) &&
      commits.length === 1 && commits[0] === l.base && fs.readFileSync(path.join(st, ".git/shallow"), "utf8").trim() === l.base && !names.some((n) => n === ".plans" || n.startsWith(".plans/")), JSON.stringify({ commits, objects: all.length }));
    note("R-PLANS-22 the blob that once sat under .plans/ is present at its allowed path only", holding.length === 1 && holding[0].endsWith("\tdocs/level2/shared.md"), holding.join("\n"));
    const env = fs.readFileSync(path.join(k.home, `cook-env/${alloc}.json`), "utf8"), config = fs.readFileSync(path.join(st, ".git/config"), "utf8");
    note("R-PLANS-13 the cook's environment, brief and station Git configuration name no plans path, gitlink or credential", ![env, config, l.brief].some((t) => t.includes(k.plans) || /\.plans|credential|askpass|submodule|url\s*=/i.test(t)) &&
      !/TOKEN|SSH_AUTH_SOCK|PASSWORD|SECRET/.test(Object.keys(JSON.parse(env)).join(" ")), `${Object.keys(JSON.parse(env)).join(" ")}\n${config}`);
    fs.mkdirSync(path.join(k.code, ".plans"), { recursive: true });
    fs.writeFileSync(path.join(k.code, ".plans/back.md"), "back\n");
    git(k.code, "add", "-f", ".plans/back.md");
    git(k.code, "commit", "-qm", "main puts .plans/ back");
    const back = allocationOf(open(k, "PIL-2"));
    await waitFor("the launch undone", () => launch(k, back).state === "undone");
    note("R-PLANS-22 a launch whose base tree holds .plans/ is refused before any cook sees an object", /\.plans/.test(launch(k, back).reason) && !fs.readFileSync(path.join(k.home, "cook-started"), "utf8").includes(back!) &&
      !fs.existsSync(path.join(k.code, ".stations/PIL-2")), launch(k, back).reason);
  },

  // A host killed during open_cook's prepare, after the station is made and after the launch is prepared: the route
  // process dies at the named point by its own SIGKILL; once the launch patience passes, the line check undoes the
  // launch, removes the station, gives back the reservation, and the slice opens again.
  async prepare() {
    const k = stage("prepare", [{ id: "PIL-1", owns: ["docs/level2/z.md"], check: "always" }, { id: "PIL-2", owns: ["docs/level2/z2.md"], check: "always" }]);
    fs.writeFileSync(path.join(k.home, "fixture-patience"), "3s");
    on(k);
    for (const [card, point, state] of [["PIL-1", "prepare-made", "admitted"], ["PIL-2", "prepare-prepared", "prepared"]]) {
      plan(k, card, [{ ready: true }, { leaseLoop: true }]);
      const killed = k.route("open_cook", openRequest(k, card), { env: { JSTACK_CRASH_AT: point } });
      const left = launchRecords(k.records).find((l) => l.card === card);
      note(`host killed at ${point}: the route process died there, leaving the launch ${state} with its station`, killed.exit === null && left?.state === state && fs.existsSync(path.join(k.code, ".stations", card)), killed.raw);
      await sleep(3500);
      const undoKilled = k.route("line_check", {}, { env: { JSTACK_CRASH_AT: "undo-compensated" } }).exit === null;
      const first = launch(k, left?.allocation).compensations;
      k.route("line_check", {});
      note(`R-JSTK-13 host killed at ${point}, then the line check killed after the undo's first compensation: that compensation is on the record, and recovery records the rest`, undoKilled &&
        JSON.stringify(first) === JSON.stringify(["station removed"]) && JSON.stringify(launch(k, left?.allocation).compensations) === JSON.stringify(["station removed", "reservation returned"]),
        JSON.stringify({ first, after: launch(k, left?.allocation).compensations }));
      const after = launch(k, left?.allocation);
      note(`host killed at ${point}: after the patience the line check undoes it, its station removed, its paths given back, the card still Ready, no cook started`, after.state === "undone" && !fs.existsSync(path.join(k.code, ".stations", card)) &&
        !(card in readJSON(path.join(k.records, "reservations.json")).slices) && /status: ready/.test(cardOnBranch(k, card)) && !(fs.existsSync(path.join(k.home, "cook-started")) && fs.readFileSync(path.join(k.home, "cook-started"), "utf8").includes(after.allocation)), JSON.stringify(after));
      const again = allocationOf(open(k, card));
      await waitFor(`${card} reopened`, () => event(k, "launch", "confirmed", again));
      note(`host killed at ${point}: the slice then opens again`, again !== left?.allocation);
    }
  },

  // R-JSTK-40 for Chiperus's level 2 writes: each route's host is killed by its own SIGKILL at a named point, then the
  // request is repeated under the same operation ID. The repeat answers what the last point passed says, a further
  // repeat answers the same bytes, other input under the ID is a conflict, and each effect happened once.
  async slotCrash() {
    const k = stage("slot-crash", [1, 2, 3, 4, 5].map((n) => ({ id: `PIL-${n}`, status: n === 4 ? "idea" : "ready", owns: [`docs/level2/c${n}.md`], check: "always" })));
    fs.writeFileSync(path.join(k.home, "fixture-patience"), "3s");
    for (const n of [1, 2, 3, 4, 5]) plan(k, `PIL-${n}`, [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const crashed = (name: string, request: Record<string, unknown>, point: string) => k.route(name, request, { env: { JSTACK_CRASH_AT: point } }).exit === null;
    const replay = (name: string, request: Record<string, unknown>, changed: Record<string, unknown>) => {
      const first = k.route(name, request), second = k.route(name, request), other = k.route(name, { ...request, ...changed });
      return { first: first.json, ok: first.raw === second.raw && other.json.code === "conflict", raw: `${first.raw}\n${second.raw}\n${other.raw}` };
    };
    const all = () => launchRecords(k.records);
    const held = () => (readJSON(path.join(k.records, "reservations.json"))?.slices ?? {}) as Record<string, { paths: string[] }>;
    const version = (card: string) => board(k).find((c) => c.id === card)?.version;

    const o1 = openRequest(k, "PIL-1"), k1 = crashed("open_cook", o1, "slot-recorded"), r1 = replay("open_cook", o1, { holder: "cook-other" });
    note("R-JSTK-40 open_cook killed after its record, before admission: the repeat answers interrupted, and nothing was admitted", k1 && r1.first.code === "interrupted" && r1.ok &&
      !all().some((l) => l.card === "PIL-1") && !("PIL-1" in held()), r1.raw);

    const o2 = openRequest(k, "PIL-2"), k2 = crashed("open_cook", o2, "slot-admitted"), r2 = replay("open_cook", o2, { holder: "cook-other" });
    const l2 = all().filter((l) => l.card === "PIL-2");
    note("R-JSTK-40 open_cook killed after admission, before its receipt: the repeat answers the one launch it admitted", k2 && r2.first.status === "accepted" && l2.length === 1 &&
      r2.first.receipt?.allocation === l2[0].allocation && r2.ok, r2.raw);
    const o5 = openRequest(k, "PIL-5"), k5r = crashed("open_cook", o5, "slot-receipt"), r5r = replay("open_cook", o5, { holder: "cook-other" });
    const l5 = all().filter((l) => l.card === "PIL-5");
    note("R-JSTK-40 open_cook killed after its receipt, before its reply: the repeat answers that receipt, with the one launch it admitted", k5r && r5r.first.status === "accepted" &&
      l5.length === 1 && r5r.first.receipt?.allocation === l5[0].allocation && r5r.ok, r5r.raw);
    await sleep(3500);
    k.route("line_check", {});
    note("R-JSTK-40 and R-JSTK-13 those launches, never prepared, are undone once the launch patience passes, each compensation recorded", [l2[0], l5[0]].every((l) => {
      const u = launch(k, l?.allocation);
      return u.state === "undone" && JSON.stringify(u.compensations) === JSON.stringify(["reservation returned"]) && !(l?.card && l.card in held());
    }), JSON.stringify([l2[0], l5[0]].map((l) => launch(k, l?.allocation).compensations)));

    const live = allocationOf(open(k, "PIL-3"));
    await waitFor("PIL-3 confirmed", () => event(k, "launch", "confirmed", live));
    const p3 = { operation: randomUUID(), slice: "PIL-3" }, k3 = crashed("park_cook", p3, "slot-admitted"), r3 = replay("park_cook", p3, { slice: "PIL-4" });
    note("R-JSTK-40 park_cook killed after asking the park, before its receipt: the repeat answers the park as recorded", k3 && r3.first.status === "accepted" &&
      r3.first.receipt?.deadline === launch(k, live).park?.deadline && r3.ok, r3.raw);
    await waitFor("PIL-3 parked", () => event(k, "park", "parked", "PIL-3"));
    note("R-JSTK-40 the cook parks once", k.events().filter((e) => e.kind === "park" && e.subject === "PIL-3").length === 1);

    const extra = "docs/level2/c3-extra.md";
    const e3 = { operation: randomUUID(), card: "PIL-3", version: version("PIL-3"), action: "scope", value: [extra] };
    const k4 = crashed("card_edit", e3, "card-edit-committed"), before = held()["PIL-3"]?.paths ?? [];
    const r4 = replay("card_edit", e3, { value: ["docs/level2/c3-other.md"] });
    note("R-JSTK-40 card_edit killed after its plans commit: the repeat answers done with that one commit and finishes the reservation", k4 && !before.includes(extra) && r4.first.status === "done" &&
      plansCommits(k, `chiperus/${e3.operation}`) === 1 && held()["PIL-3"]?.paths.includes(extra) && r4.ok, r4.raw);

    const s3 = { operation: randomUUID(), slice: "PIL-3", holder: "cook-PIL-3", reason: "resume" };
    const k5 = crashed("resume_cook", s3, "slot-admitted"), r5 = replay("resume_cook", s3, { holder: "cook-other" });
    const fresh = all().filter((l) => l.resume_of === live);
    note("R-JSTK-40 resume_cook killed after admission: the repeat answers the one fresh launch it admitted", k5 && r5.first.status === "accepted" && fresh.length === 1 &&
      r5.first.receipt?.allocation === fresh[0].allocation && r5.ok, r5.raw);

    const e4 = { operation: randomUUID(), card: "PIL-4", version: blob(k, "PIL-4"), action: "reword", value: "Other words." };
    const k6 = crashed("card_edit", e4, "slot-recorded"), r6 = replay("card_edit", e4, { value: "Third words." });
    note("R-JSTK-40 card_edit killed before its commit: the repeat answers interrupted and the card is unchanged", k6 && r6.first.code === "interrupted" &&
      plansCommits(k, `chiperus/${e4.operation}`) === 0 && !/Other words/.test(cardOnBranch(k, "PIL-4")) && r6.ok, r6.raw);

    // publish_cards and admit_card: killed before the plans commit nothing is written; killed after it, the repeat
    // answers that one commit.
    const planned = (key: string) => ({ key, title: `Card ${key}`, words: `Write ${key}.`, requirements: ["R-L2-1"], slices: [], depends_on: [],
      owned_paths: [`docs/level2/${key}.md`], checks: [{ id: "always", requirement: "R-L2-1", slice: "" }] });
    const publish = (key: string) => ({ operation: randomUUID(), area: "work", menu: "MCR1", cards: [planned(key)] });
    const q1 = publish("crash-one"), kq1 = crashed("publish_cards", q1, "slot-recorded"), rq1 = replay("publish_cards", q1, { menu: "MCR2" });
    note("R-JSTK-40 publish_cards killed before its commit: the repeat answers interrupted and no card was written", kq1 && rq1.first.code === "interrupted" &&
      plansCommits(k, `chiperus/${q1.operation}`) === 0 && rq1.ok, rq1.raw);
    const q2 = publish("crash-two"), kq2 = crashed("publish_cards", q2, "slot-admitted"), rq2 = replay("publish_cards", q2, { menu: "MCR2" });
    note("R-JSTK-40 publish_cards killed after its commit: the repeat answers done with that one commit and its one card", kq2 && rq2.first.status === "done" &&
      rq2.first.result?.cards?.length === 1 && plansCommits(k, `chiperus/${q2.operation}`) === 1 && rq2.ok, rq2.raw);
    const written = rq2.first.result?.cards?.[0] ?? {};
    const a1 = { operation: randomUUID(), card: written.id, version: written.version }, ka1 = crashed("admit_card", a1, "slot-admitted"), ra1 = replay("admit_card", a1, { version: "0".repeat(40) });
    note("R-JSTK-40 admit_card killed after its commit: the repeat answers done with that one commit, and the card is in Ready", ka1 && ra1.first.status === "done" &&
      plansCommits(k, `chiperus/${a1.operation}`) === 1 && /status: ready/.test(cardOnBranch(k, written.id)) && ra1.ok, ra1.raw);

    // That resume lost its host before it could prepare. The line check, not fixture cleanup, undoes it.
    await waitFor("the interrupted resume to be undone", () => {
      k.route("line_check", {});
      return launch(k, fresh[0]?.allocation).state === "undone";
    });
  },

  // R-JSTK-13 and the path reservations: open_cook killed between its launch record and its reservation never leaves
  // a reservation that no launch holds. The repeat answers the launch, which is undone once the launch patience passes,
  // and the card opens afresh.
  async admitCrash() {
    const k = stage("admit-crash", [{ id: "PIL-1", owns: ["docs/level2/ac.md"], check: "always" }]);
    fs.writeFileSync(path.join(k.home, "fixture-patience"), "3s");
    plan(k, "PIL-1", [{ ready: true }, { leaseLoop: true }]);
    on(k);
    const o = openRequest(k, "PIL-1");
    const killed = k.route("open_cook", o, { env: { JSTACK_CRASH_AT: "launch-recorded" } }).exit === null;
    const held = (readJSON(path.join(k.records, "reservations.json"))?.slices ?? {}) as Record<string, { allocation: string }>;
    const launches = launchRecords(k.records);
    const repeat = k.route("open_cook", o);
    note("R-JSTK-13 killed between the launch record and the reservation: no reservation without a launch, and the repeat answers that launch", killed &&
      Object.values(held).every((r) => launches.some((l) => l.allocation === r.allocation)) && repeat.json.receipt?.allocation === launches[0]?.allocation, JSON.stringify({ held, repeat: repeat.raw }));
    await sleep(3500);
    k.route("line_check", {});
    fs.unlinkSync(path.join(k.home, "fixture-patience"));
    const fresh = open(k, "PIL-1");
    note("R-JSTK-13 once the patience passes the launch is undone, and the card opens afresh", launch(k, launches[0]?.allocation).state === "undone" && fresh.json.status === "accepted", fresh.raw);
    await stopCooks(k);
    const id = await waitFor("the fresh launch's identity", () => launch(k, allocationOf(fresh)).identity);
    note("cleanup stops the fresh launch and its cook group even if open returned before recording identity", !processAlive(id.launcher_pid) && groupGone(id.pgid), JSON.stringify(id));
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
for (const k of stages) {
  try {
    await stopCooks(k);
  } catch (e) {
    note(`cleanup stopped cooks in ${k.S}`, false, String((e as Error).stack ?? e));
  }
}
const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`);
process.exit(failed.length ? 1 : 0);
