// Level 2's core path on real processes (specifications/jstack/api-contract.md, R-JSTK-38, its first sentence): in a
// throwaway clone bound to a fixture kitchen (level2-kitchen.ts), Chiperus's host takes one imported single-slice Ready
// card with a command check and opens one native Chipolata cook through jstack's launcher. The launcher records the
// baseline run of the check before go, the cook makes one lease-checked edit, and its hand-in seals once. The cook's
// model is the scripted Codex app-server of level2-model.ts, which makes the cook's two tool calls.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/level2-scenario.ts
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildBroker, debugChipolata, git, jsonLines, readJSON, stageKitchen } from "./level2-kitchen.ts";
import { installChipolataCook } from "./level2-model.ts";

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().replaceAll("\n", "\n    ")}` : ""}`);
};

const edited = "docs/level2/greeting.md";
let modelLog = "";
const k = stageKitchen({
  name: "level2-scenario", built: buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "level2-broker-"))),
  cards: [{ id: "PIL-1", owns: [edited], check: "greeting", body: "Write docs/level2/greeting.md, saying hello." }],
  checks: [{ id: "greeting", run: ["/usr/bin/grep", "-q", "hello", edited], inputs: ["docs/level2"] }], grant: ["docs/level2"],
  installCook: (home) => installChipolataCook(home, (modelLog = path.join(home, "model.log")),
    [{ tool: "create_file", arguments: { path: edited, text: "hello from the level 2 cook\n" } }, { tool: "run_check", arguments: {} }]),
});

const board = k.route("read_board", { lanes: ["ready", "doing"] });
const pil1 = board.json.result?.cards?.find((c: { id: string }) => c.id === "PIL-1");
note("read_board shows the imported card with its words, one slice and its check, admissible", board.exit === 0 && pil1?.lane === "ready" && /saying hello/.test(pil1?.words ?? "") &&
  pil1?.slices?.length === 1 && pil1?.checks?.[0]?.id === "greeting" && pil1?.admissible === true, board.raw);
k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
const status = k.route("kitchen_status", {});
note("kitchen_status: level 2, the switch on and recorded", status.json.result?.level === 2 && status.json.result?.switch?.state === "on" && status.json.result?.switch?.recorded === true, status.raw);

// Chiperus runs: its host, not its model, opens a cook on the admissible Ready card.
const pane = spawn("/usr/bin/expect", ["-c", `set timeout -1; spawn -noecho ${debugChipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name); expect eof`], { cwd: k.code, env: k.chiperusEnv, stdio: ["ignore", "pipe", "pipe"] });
let paneOut = "";
pane.stdout.on("data", (d: Buffer) => (paneOut += d));
pane.stderr.on("data", (d: Buffer) => (paneOut += d));
let paneExited = false;
pane.on("exit", () => (paneExited = true));
const stopped = () => k.events().find((e) => e.kind === "launch" && e.outcome === "stopped");
for (const deadline = Date.now() + 240_000; Date.now() < deadline && !paneExited && !stopped(); ) await sleep(1000);
note("Chiperus kept its pane up while the cook ran", !paneExited, paneOut.slice(-800));
// Chiperus is the pane's one child: stop exactly that process.
for (const pid of spawnSync("/usr/bin/pgrep", ["-P", String(pane.pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) process.kill(Number(pid), "SIGTERM");
const events = k.events();
const kinds = events.map((e) => `${e.kind} ${e.outcome}`);
note("the launch's events, in order: started, card changed, confirmed, hand-in sealed, stopped",
  ["launch started", "card changed", "launch confirmed", "hand-in sealed", "launch stopped"].every((x, i, all) => kinds.indexOf(x) >= 0 && (i === 0 || kinds.indexOf(x) > kinds.indexOf(all[i - 1]!))),
  `${kinds.join("\n")}\n--- pane\n${paneOut.slice(-1500)}\n--- cook panes\n${fs.readdirSync(k.panes).map((f) => `${f}:\n${fs.readFileSync(path.join(k.panes, f), "utf8").slice(-1500)}`).join("\n")}`);

const launches = fs.existsSync(path.join(k.records, "launches")) ? fs.readdirSync(path.join(k.records, "launches")).map((f) => readJSON(path.join(k.records, "launches", f))) : [];
note("one launch, on PIL-1's slice, by Chiperus's host", launches.length === 1 && launches[0]?.card === "PIL-1" && launches[0]?.slice === "PIL-1", JSON.stringify(launches, null, 1).slice(0, 2000));
const launch = launches[0] ?? {};
const station: string = launch.station ?? "";
const stateAt = (s: string) => Date.parse(launch.history?.find((h: { state: string }) => h.state === s)?.at ?? "");

// The card's plans commit is the launch's commit point, one commit naming the launch's operation.
const taken = git(k.plans, "log", "--format=%H%x09%B%x1e", "-1", "--grep", `Plans-Operation: ${launch.operation ?? "none"}`);
const plansCard = git(k.plans, "show", "HEAD:.plans/pilot/work/cards/PIL-1.md");
note("the launch took the card: one plans commit moved PIL-1 to Doing for its holder", !!taken && /status: doing/.test(plansCard) && plansCard.includes(`agent: ${launch.holder}`), `${taken}\n${plansCard.slice(0, 600)}`);

// The baseline: the real check ran once at the base before go, and failed there since the greeting is not yet written.
const baseline = launch.baseline ?? {};
note("the launcher recorded the baseline check run, failed at the base, before go", baseline.outcome === "failed" && Date.parse(baseline.at) >= stateAt("confirmed") && !!baseline.run && fs.existsSync(path.join(k.records, baseline.run ?? "-", "result.json")), JSON.stringify(baseline));

// The station: a standalone repository, not a linked worktree, with the base and the cook's one commit.
const stationGit = fs.existsSync(path.join(station, ".git")) && fs.statSync(path.join(station, ".git")).isDirectory();
note("the station is a standalone repository, not a linked worktree", stationGit, station);
const head = stationGit ? git(station, "rev-parse", "HEAD") : "";
const firstCommitTime = stationGit ? Number(git(station, "log", "-1", "--format=%ct", `${launch.base}..HEAD`, "--reverse") || 0) * 1000 : 0;
note("the cook's first commit comes after the baseline record", firstCommitTime >= Math.floor(Date.parse(baseline.at) / 1000) * 1000, `${firstCommitTime} vs ${baseline.at}`);
const changed = stationGit ? git(station, "diff", "--name-only", launch.base, "HEAD").split("\n").filter(Boolean) : [];
note("the candidate changes only the card's owned path, one commit on the base", stationGit && git(station, "rev-list", "--count", `${launch.base}..HEAD`) === "1" && changed.join() === edited, changed.join("\n"));

// Lease checks are broker actions: each edit was preceded by a lease on the card channel, which beat the heartbeat.
const stationRecord = readJSON(path.join(k.records, "stations/PIL-1.json"));
note("the cook checked its lease over its card channel, and the host recorded the heartbeat", !!stationRecord.heartbeat && Date.parse(stationRecord.heartbeat) >= stateAt("confirmed"), JSON.stringify(stationRecord));

// The finalise decision, then one sealed hand-in at the station's HEAD.
const decision = readJSON(path.join(k.records, `finalise/${launch.allocation}.json`));
note("the finalise decision is yes, bound to the base, the check revision and a snapshot digest", decision.answer === "yes" && decision.base === launch.base && decision.check_revision === k.checkRevision && /^[0-9a-f]{64}$/.test(decision.snapshot ?? ""), JSON.stringify(decision));
const handIn = readJSON(path.join(k.records, `review/${launch.allocation}/handin.json`));
note("one hand-in sealed, of the station's HEAD", handIn.candidate === head && !!head && events.filter((e) => e.kind === "hand-in" && e.outcome === "sealed").length === 1, JSON.stringify(handIn));
note("the station ends sealed, its lease released, and the slot given back", stationRecord.state === "sealed" && !stationRecord.holder && launch.state === "stopped", `${JSON.stringify(stationRecord)}\n${launch.state}`);
note("the model was asked for one turn, by the cook", jsonLines(modelLog).filter((m: { method?: string }) => m.method === "turn/start").length === 1);

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${k.S}`);
process.exit(failed.length ? 1 : 0);
