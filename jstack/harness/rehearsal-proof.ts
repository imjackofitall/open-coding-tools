import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { signEnvelope } from "../dashboard/core/cards/plans-client.ts";
import { RehearsalFailure, type RehearsalRun, type RehearsalStep } from "./rehearsal-run.ts";

const owned = "docs/rehearsal/rust/main.rs";
const point = "owned Rust source written, hand-in withheld";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const commitId = /^[a-f0-9]{40}$/;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

interface Binding {
  kitchen: string;
  namespace: string;
  plans_root: string;
  plans_branch: string;
}
interface Baseline {
  outcome: string;
  status: number;
  output: string;
  at: string;
  run: string;
}
interface Launch {
  allocation: string;
  kitchen: string;
  card: string;
  slice: string;
  station: string;
  paths: string[];
  base: string;
  chipolata: number;
  state: string;
  history: { state: string; at: string }[];
  identity: { boot: string; pgid: number; watcher_start: string } | null;
  role?: string;
  review?: { candidate: string; receipt: string; public_key: string };
  resume_of: string;
  baseline: Baseline | null;
}
interface Station {
  allocation: string;
  card: string;
  slice: string;
  path: string;
  state: string;
}
interface Event {
  seq: number;
  kind: string;
  subject: string;
  outcome: string;
  time: string;
  record: string;
  operation: string;
}
interface StopProof {
  point: typeof point;
  signal: "SIGKILL";
  pid: number;
  allocation: string;
  head: string;
  sha256: string;
  at: string;
}
interface KeepRequest {
  allocation: string;
  head: string;
  slice: string;
}
interface Keep extends KeepRequest {
  commit: string;
  operation: string;
}
interface KeepResult extends KeepRequest {
  commit: string;
  state: string;
}
interface Operation<T> {
  id: string;
  caller: string;
  route: string;
  outcome?: { id: string; status: string; result: T; allocation?: string; launch?: string };
}
interface CardEvidence {
  id: string;
  title: string;
  lane: "done";
  done: true;
  moves: { at: string; revision: string; lane: string }[];
  writer: string;
  writerPid: number;
  reviewer: string;
  reviewerPid: number;
  gate: string;
  verdict: string;
  landed: string;
  mainCheck: string;
  verified: string;
}
export interface RehearsalEvidence {
  headline: "3 of 3 Done, 1 recovery";
  kitchen: string;
  publish: string;
  cards: [CardEvidence, CardEvidence, CardEvidence];
  recovery: StopProof & { commit: string; keepOperation: string; resumedAllocation: string; firstCheck: Baseline; recovered: true };
}

function requireProof(value: unknown, message: string, step = "Read rehearsal evidence", command: readonly string[] = []): asserts value {
  if (!value) throw new RehearsalFailure(step, command, message);
}

const json = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));
function rows<T>(dir: string): T[] {
  let files: string[];
  try { files = fs.readdirSync(dir); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return files.filter(file => file.endsWith(".json")).sort().map(file => json<T>(path.join(dir, file)));
}

const recordsOf = (run: RehearsalRun) => path.join(run.code, ".git/jstack");
const stopFile = (run: RehearsalRun) => path.join(run.root, "records/rust-recovery.json");
const keepName = (allocation: string) => `rehearsal-keep-${allocation}`;
const envFor = (run: RehearsalRun): NodeJS.ProcessEnv => ({
  HOME: run.home, PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC", NODE_ENV: "test",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
});

function cloneBinding(run: RehearsalRun, step = "Read rehearsal evidence"): Binding {
  for (const [dir, name, live] of [[run.code, "code", run.sourceCode], [run.plans, "plans", run.sourcePlans], [run.home, "home", run.liveHome], [run.keys, "keys", ""]]) {
    requireProof(dir === path.join(run.root, name) && fs.realpathSync(dir) === dir && dir !== live, `Not a private rehearsal ${name}: ${dir}`, step, ["realpath", dir]);
  }
  const records = recordsOf(run);
  requireProof(fs.realpathSync(records) === records, "The rehearsal broker records are not private to the clone.", step, ["realpath", records]);
  const bindingPath = path.join(records, "binding.json");
  const { state, binding } = json<{ state: string; binding: Binding }>(bindingPath);
  requireProof(state === "live" && binding.namespace === "rehearsal" && binding.plans_root === run.plans, "Refusing proof outside the disposable rehearsal binding.", step, [bindingPath]);
  return binding;
}

function capture(run: RehearsalRun, cwd: string, command: string, argv: string[]): Buffer {
  const result = spawnSync(command, argv, { cwd, env: envFor(run), timeout: 5000 });
  if (result.status !== 0) throw new RehearsalFailure("Read rehearsal evidence", [command, ...argv],
    `${result.stdout ?? ""}${result.stderr ?? ""}` || result.error?.message || `Exited ${result.signal ?? result.status}`,
    (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? "timed-out" : "failed");
  return result.stdout;
}

const gitBytes = (run: RehearsalRun, cwd: string, ...argv: string[]) => capture(run, cwd, "/usr/bin/git", argv);
const git = (run: RehearsalRun, cwd: string, ...argv: string[]) => gitBytes(run, cwd, ...argv).toString().trim();
const hasRust = (launch: Launch) => launch.role !== "review" && !launch.review && launch.paths.length === 1 && launch.paths[0] === owned;
const stationKey = (launch: Launch) => `${launch.card}.${launch.slice}`;
const realCook = (launch: Launch) => Number.isSafeInteger(launch.chipolata) && launch.chipolata > 1 && launch.history.some(h => h.state === "confirmed");
const handInPath = (allocation: string) => `review/${allocation}/handin.json`;

function rustStation(run: RehearsalRun, binding: Binding, launch: Launch): string {
  const slice = stationKey(launch);
  requireProof(uuid.test(launch.allocation) && /^[\w-]+\.[\w-]+$/.test(slice) && launch.kitchen === binding.kitchen && hasRust(launch), "Not the clone's Rust writing allocation.");
  const station = path.join(run.code, ".stations", slice);
  requireProof(launch.station === station, `Rust writer station is outside its clone: ${launch.station}`);
  return station;
}

function dirtyBytes(run: RehearsalRun, launch: Launch): string {
  const source = path.join(launch.station, owned);
  const file = fs.lstatSync(source, { throwIfNoEntry: false });
  requireProof(file?.isFile() && file.size > 0 && fs.realpathSync(source) === source &&
    commitId.test(launch.base) && git(run, launch.station, "rev-parse", "HEAD") === launch.base &&
    git(run, launch.station, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all") === `?? ${owned}` &&
    !fs.lstatSync(path.join(recordsOf(run), handInPath(launch.allocation)), { throwIfNoEntry: false }),
  "Missed the owned Rust write before hand-in; do not count recovery.");
  const bytes = fs.readFileSync(source);
  requireProof(bytes.length > 0, "The owned Rust file went empty before recovery.");
  return digest(bytes);
}

function journal(records: string): Event[] {
  const file = path.join(records, "events/log.jsonl");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  // A watcher can wake while an event is still being appended.
  return text.slice(0, text.lastIndexOf("\n") + 1).trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

function stopEvents(events: Event[], binding: Binding, slice: string, stop: StopProof): Event | undefined {
  const operation = `${binding.kitchen}/jstack/stop-${stop.allocation}`;
  const stopped = events.find(e => e.operation === operation && e.kind === "launch" && e.subject === stop.allocation && e.outcome === "stopped" &&
    e.record === `launches/${stop.allocation}` && Date.parse(e.time) >= Math.floor(Date.parse(stop.at) / 1000) * 1000);
  return stopped && events.find(e => e.operation === operation && e.seq > stopped.seq && e.kind === "park" && e.subject === slice && e.outcome === "dirty" && e.record === `stations/${slice}`);
}

function stopRust(run: RehearsalRun, launch: Launch, signal: AbortSignal): StopProof {
  const watchStep = "Watch for the Rust kill point";
  const { allocation, identity, chipolata: pid } = launch;
  requireProof(realCook(launch) && identity && Number.isSafeInteger(identity.pgid) && identity.pgid > 1 &&
    identity.boot === capture(run, run.code, "/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]).toString().trim(), "The Rust writer has no current confirmed process group.", watchStep, [`launches/${allocation}.json`]);
  const pgid = String(identity.pgid);
  requireProof(identity.watcher_start && identity.watcher_start === capture(run, run.code, "/bin/ps", ["-p", pgid, "-o", "lstart="]).toString().trim(),
    "The Rust writer's group no longer belongs to its launcher.", watchStep, ["/bin/ps", "-p", pgid]);
  const sha256 = dirtyBytes(run, launch);
  const command = `${path.join(run.home, ".chipolata/bin/chipolata")} --managed-cook`;
  const actual = capture(run, run.code, "/bin/ps", ["-ww", "-p", String(pid), "-o", "pgid=", "-o", "command="]).toString().trim();
  const match = /^(\d+)\s+(.+)$/.exec(actual);
  requireProof(match?.[1] === pgid && match[2] === command, `Not the clone's managed Rust process: ${actual}`, watchStep, ["/bin/ps", "-p", String(pid)]);
  const records = recordsOf(run);
  const current = json<Launch>(path.join(records, "launches", `${allocation}.json`));
  const station = json<Station>(path.join(records, "stations", `${stationKey(launch)}.json`));
  requireProof(current.state === "confirmed" && current.chipolata === pid && current.base === launch.base && current.identity?.pgid === identity.pgid &&
    station.allocation === allocation && station.state !== "sealed" && !fs.existsSync(path.join(records, handInPath(allocation))), "The Rust launch changed before SIGKILL.", watchStep, [`launches/${allocation}.json`, `stations/${stationKey(launch)}.json`]);
  signal.throwIfAborted();
  const proof: StopProof = { point, signal: "SIGKILL", pid, allocation, head: launch.base, sha256, at: new Date().toISOString() };
  process.kill(pid, "SIGKILL");
  fs.writeFileSync(stopFile(run), `${JSON.stringify(proof, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return proof;
}

function waitForDirtyRust(run: RehearsalRun, binding: Binding, signal: AbortSignal, deadline: number): Promise<{ stop: StopProof; launch: Launch }> {
  const records = recordsOf(run);
  const stations = path.join(run.code, ".stations");
  const proofDir = path.join(run.root, "records");
  fs.mkdirSync(proofDir, { recursive: true, mode: 0o700 });
  requireProof(fs.realpathSync(proofDir) === proofDir, "The Rust proof directory is not private to the run.");
  fs.mkdirSync(stations, { recursive: true });
  requireProof(fs.realpathSync(stations) === stations && !fs.existsSync(stopFile(run)), "Arm Rust recovery in a fresh clone before the writer opens.");
  type Stopped = { stop: StopProof; launch: Launch };
  const { promise, resolve, reject } = Promise.withResolvers<Stopped>();
  const watchers: fs.FSWatcher[] = [];
  let stop: StopProof | undefined;
  let finished = false;
  const timeout = setTimeout(() => finish(new RehearsalFailure("Watch for the Rust kill point", [],
    `Timed out waiting for ${stop ? "the killed allocation to stop dirty" : "the confirmed writer's uncommitted file"}.`, "timed-out")), deadline - Date.now());
  const abort = () => finish(signal.reason);
  function finish(error: unknown, result?: Stopped) {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    for (const watcher of watchers) watcher.close();
    if (result) resolve(result);
    else reject(error);
  }
  function advance() {
    if (finished) return;
    try {
      const launches = rows<Launch>(path.join(records, "launches")).filter(hasRust);
      if (launches.length === 0) return;
      requireProof(launches.length === 1, "More than one Rust writer opened before recovery finished.");
      const [launch] = launches;
      const station = rustStation(run, binding, launch);
      const stFile = path.join(records, "stations", `${stationKey(launch)}.json`);
      const st = fs.existsSync(stFile) ? json<Station>(stFile) : undefined;
      if (!stop) {
        requireProof(!["stopping", "stopped", "undone"].includes(launch.state) && st?.state !== "sealed", "The Rust writer stopped or handed in before SIGKILL; no recovery counted.");
        if (launch.state !== "confirmed" || st?.allocation !== launch.allocation || !fs.lstatSync(path.join(station, owned), { throwIfNoEntry: false })?.size) return;
        requireProof(st.path === station && st.card === launch.card && st.slice === stationKey(launch) && fs.realpathSync(station) === station, "The Rust station does not belong to its allocation.");
        stop = stopRust(run, launch, signal);
      } else if (st?.allocation === stop.allocation && st.state === "dirty" && launch.state === "stopped" && stopEvents(journal(records), binding, st.slice, stop)) {
        finish(undefined, { stop, launch });
      }
    } catch (error) { finish(error); }
  }
  try {
    signal.throwIfAborted();
    for (const dir of [stations, records]) {
      const watcher = fs.watch(dir, { recursive: true }, advance);
      watcher.on("error", finish);
      watchers.push(watcher);
    }
    signal.addEventListener("abort", abort, { once: true });
    requireProof(!rows<Launch>(path.join(records, "launches")).some(hasRust), "Arm Rust recovery before Chiperus opens its writer.");
  } catch (error) { finish(error); }
  return promise;
}

function sameKeep(result: KeepResult, keep: Keep): boolean {
  return result.allocation === keep.allocation && result.head === keep.head && result.slice === keep.slice && result.commit === keep.commit && result.state === "parked";
}

function keptBytes(run: RehearsalRun, cwd: string, keep: Keep, stop: StopProof) {
  requireProof(commitId.test(keep.commit) && git(run, cwd, "rev-list", "--parents", "-n", "1", keep.commit) === `${keep.commit} ${stop.head}` &&
    git(run, cwd, "diff", "--name-only", stop.head, keep.commit) === owned &&
    digest(gitBytes(run, cwd, "show", `${keep.commit}:${owned}`)) === stop.sha256, "Station keep did not commit exactly the owned Rust bytes from the kill point.");
}

export async function watchAndRecoverRust(run: RehearsalRun, step: RehearsalStep, signal: AbortSignal, timeoutMs = 360_000): Promise<void> {
  signal.throwIfAborted();
  const keepStep = "Watch and keep the Rust cook";
  const binding = cloneBinding(run, keepStep);
  const deadline = Date.now() + timeoutMs;
  const { stop, launch } = await waitForDirtyRust(run, binding, signal, deadline);
  requireProof(dirtyBytes(run, launch) === stop.sha256, "The killed Rust station no longer has the same uncommitted bytes.", keepStep, [path.join(launch.station, owned)]);
  const records = recordsOf(run);
  const request = { allocation: stop.allocation, head: stop.head, slice: stationKey(launch) };
  const operation = keepName(stop.allocation);
  const seedFile = path.join(run.keys, "owner.seed");
  requireProof(fs.realpathSync(seedFile) === seedFile, "Refusing a linked rehearsal owner key.");
  const seed = fs.readFileSync(seedFile, "utf8").trim();
  requireProof(sha256.test(seed), "Invalid disposable owner key.");
  const signed = path.join(run.root, "records/rust-keep-request.json");
  fs.writeFileSync(signed, signEnvelope(seed, { destination: binding.kitchen, operation, request, time: Math.floor(Date.now() / 1000), verb: "station keep" }), { flag: "wx", mode: 0o600 });

  const bin = path.join(run.home, "Library/Application Support/jstack/bin");
  const launcher = path.join(bin, "jstack");
  const fixture = path.join(bin, "fixture-jstack");
  const backup = `${launcher}.chef-shim`;
  const staged = `${launcher}.chef-fixture`;
  requireProof(fs.realpathSync(launcher) === launcher && fs.realpathSync(fixture) === fixture && fs.readFileSync(launcher, "utf8").startsWith("#!/bin/sh\n"),
    "The disposable broker shim is not ready for station keep.");
  const timeout = Math.min(10_000, deadline - Date.now());
  requireProof(timeout > 0, "Rust recovery timed out before station keep.");
  fs.linkSync(launcher, backup);
  let output: string;
  try {
    // The test executable dispatches the shipped CLI only under the installed name.
    fs.linkSync(fixture, staged);
    try { fs.renameSync(staged, launcher); }
    finally { fs.rmSync(staged, { force: true }); }
    signal.throwIfAborted();
    output = await step("Sign and keep the stopped Rust station", launcher, ["station", "keep", "--operation", operation, "--signed", signed, "--json"], { cwd: run.code, env: envFor(run), timeout });
  } finally {
    fs.renameSync(backup, launcher);
    fs.rmSync(backup, { force: true });
  }
  signal.throwIfAborted();
  const { exit, data } = JSON.parse(output) as { exit: number; data: { id: string; status: string; result: KeepResult } };
  const keepFile = path.join(records, "station-keeps", `${stop.allocation}.json`);
  const keep = json<Keep>(keepFile);
  requireProof(exit === 0 && data?.id === keep.operation && data.status === "done" && data.result && sameKeep(data.result, keep) && keep.operation === `${binding.kitchen}/chef/${operation}` &&
    keep.allocation === request.allocation && keep.head === request.head && keep.slice === request.slice &&
    journal(records).some(e => e.operation === keep.operation && e.kind === "park" && e.subject === keep.slice && e.outcome === "parked" && e.record === `station-keeps/${keep.allocation}`) &&
    git(run, launch.station, "rev-parse", "HEAD") === keep.commit && !git(run, launch.station, "--no-optional-locks", "status", "--porcelain"),
  "The signed station keep did not return its exact parked receipt and clean commit.", "Sign and keep the stopped Rust station", [keepFile]);
  keptBytes(run, launch.station, keep, stop);
}

function readCardEvidence(run: RehearsalRun, id: string, binding: Binding, launches: Launch[], events: Event[]): CardEvidence {
  const cardStep = `Verify ${id} evidence`;
  const records = recordsOf(run);
  const file = `.plans/${binding.namespace}/samples/cards/${id}.md`;
  const card = git(run, run.plans, "show", `${binding.plans_branch}:${file}`);
  const laneOf = (text: string) => /^status:[ \t]*(\S+)[ \t]*$/m.exec(text)?.[1];
  const title = /^title:[ \t]*(.+)$/m.exec(card)?.[1];
  requireProof(title && laneOf(card) === "done", `${id} is not Done in the rehearsed Plans branch.`, cardStep, [file]);
  const moves: CardEvidence["moves"] = [];
  for (const entry of git(run, run.plans, "log", "--reverse", "--format=%H%x09%cI", binding.plans_branch, "--", file).split("\n")) {
    const [revision, at] = entry.split("\t");
    const lane = laneOf(git(run, run.plans, "show", `${revision}:${file}`));
    requireProof(lane && at, `${id} has no lane at ${revision}.`, cardStep, [file, revision]);
    if (lane !== moves.at(-1)?.lane) moves.push({ revision, at, lane });
  }
  requireProof(moves[0]?.lane === "idea" && moves.at(-1)?.lane === "done", `${id} has no complete Ideas to Done history.`, cardStep, [file]);
  function record<T>(event: Event): T {
    requireProof(/^(?:(?:landings|gates|reviews|main-checks|verifications)\/[a-f0-9-]+|review\/[a-f0-9-]+\/handin\.json)$/.test(event.record), `Unexpected ${event.kind} record: ${event.record}`, cardStep, [event.record]);
    return json<T>(path.join(records, event.record.endsWith(".json") ? event.record : `${event.record}.json`));
  }
  type Landing = { card: string; landing: string; after: string; candidate: string; review: string; receipt: string; operation: string };
  const landing = events.findLast(e => e.kind === "landing" && e.outcome === "landed" && record<Landing>(e).card === id);
  requireProof(landing, `No landing for ${id}.`, cardStep, ["events/log.jsonl"]);
  const candidate = landing.subject;
  const landed = record<Landing>(landing);
  requireProof(commitId.test(candidate) && landed.candidate === candidate && landed.after === candidate && landed.operation === landing.operation &&
    landing.record === `landings/${landed.landing}`, `${id} landing does not name its candidate.`, cardStep, [landing.record]);
  git(run, run.code, "merge-base", "--is-ancestor", candidate, run.codeRef);
  const event = (kind: string, outcome: string) => events.findLast(e => e.kind === kind && e.outcome === outcome && e.subject === candidate);
  const gate = event("gates", "passed");
  const verdict = event("verdict", "passed");
  const handIn = event("hand-in", "sealed");
  const mainCheck = event("main-check", "green");
  const verified = events.findLast(e => e.kind === "check" && e.outcome === "passed" && e.subject === id && record<{ commit: string }>(e).commit === candidate);
  requireProof(gate && verdict && handIn && mainCheck && verified, `${id} is missing a sealed hand-in, gate, review, main check or verification for ${candidate}.`, cardStep, ["events/log.jsonl", candidate]);
  const sealed = record<{ allocation: string; card: string; candidate: string; eligible: boolean }>(handIn);
  const gated = record<{ allocation: string; card: string; candidate: string; receipt: string; outcome: string }>(gate);
  const reviewed = record<{ allocation: string; card: string; candidate: string; receipt: string; public_key: string; verdict: string }>(verdict);
  const main = record<{ landing: string; commit: string; state: string; run: string }>(mainCheck);
  const check = record<{ card: string; commit: string; passed: boolean; run: string }>(verified);
  const writer = launches.find(l => l.kitchen === binding.kitchen && l.card === id && l.allocation === sealed.allocation && !l.review && l.role !== "review" && realCook(l));
  const reviewer = launches.find(l => l.kitchen === binding.kitchen && l.card === id && l.allocation === landed.review && l.role === "review" && realCook(l));
  requireProof(sealed.card === id && sealed.candidate === candidate && sealed.eligible && handIn.record === handInPath(sealed.allocation) &&
    gated.card === id && gated.candidate === candidate && gated.allocation === sealed.allocation && gated.receipt === landed.receipt && gated.outcome === "passed" &&
    reviewed.card === id && reviewed.candidate === candidate && reviewed.receipt === landed.receipt && reviewed.allocation === landed.review && reviewed.verdict === "passed" &&
    mainCheck.record === `main-checks/${landed.landing}` && main.landing === landed.landing && main.commit === candidate && main.state === "green" && main.run &&
    check.card === id && check.commit === candidate && check.passed && check.run && writer && reviewer && verdict.record === `reviews/${reviewer.allocation}` &&
    reviewer.review?.candidate === candidate && reviewer.review.receipt === landed.receipt && reviewer.review.public_key === reviewed.public_key &&
    writer.allocation !== reviewer.allocation && writer.chipolata !== reviewer.chipolata,
  `${id} does not have matching landing and check receipts and a distinct confirmed reviewer for ${candidate}.`, cardStep, [landing.record, gate.record, verdict.record, mainCheck.record, verified.record]);
  return { id, title, lane: "done", done: true, moves, writer: writer.allocation, writerPid: writer.chipolata, reviewer: reviewer.allocation,
    reviewerPid: reviewer.chipolata, gate: gate.record, verdict: verdict.record, landed: candidate, mainCheck: mainCheck.record, verified: verified.record };
}

export function readRehearsalEvidence(run: RehearsalRun, cardIds: string[]): RehearsalEvidence {
  const [first, second, third] = cardIds;
  requireProof(cardIds.length === 3 && new Set(cardIds).size === 3 && cardIds.every(id => /^[A-Z][A-Z0-9]*-\d+$/.test(id)), "Expected exactly three distinct rehearsal card IDs.");
  const binding = cloneBinding(run);
  const records = recordsOf(run);
  const operations = rows<Operation<unknown>>(path.join(records, "operations"));
  const publish = operations.filter(o => o.route === "publish_cards" && o.caller === "chiperus" && o.outcome?.status === "done");
  const published = publish[0] as Operation<{ cards: { id: string }[]; commit: string }> | undefined;
  const publication = published?.outcome?.result;
  requireProof(publish.length === 1 && published && published.id.startsWith(`${binding.kitchen}/chiperus/`) && published.id === published.outcome?.id &&
    publication?.cards.length === 3 && cardIds.every(id => publication.cards.some(card => card.id === id)) && commitId.test(publication.commit),
  "No single Chiperus publish receipt for exactly the three rehearsal cards.");
  git(run, run.plans, "merge-base", "--is-ancestor", publication.commit, binding.plans_branch);
  const launches = rows<Launch>(path.join(records, "launches"));
  const events = journal(records);
  const cards: RehearsalEvidence["cards"] = [
    readCardEvidence(run, first, binding, launches, events),
    readCardEvidence(run, second, binding, launches, events),
    readCardEvidence(run, third, binding, launches, events),
  ];

  const stop = json<StopProof>(stopFile(run));
  requireProof(stop.point === point && stop.signal === "SIGKILL" && uuid.test(stop.allocation) && commitId.test(stop.head) && sha256.test(stop.sha256) && Number.isFinite(Date.parse(stop.at)), "No recorded SIGKILL at the owned Rust write point.");
  const killed = launches.find(l => l.allocation === stop.allocation);
  requireProof(killed && realCook(killed) && killed.state === "stopped" && killed.chipolata === stop.pid && killed.base === stop.head && cardIds.includes(killed.card) &&
    !fs.existsSync(path.join(records, handInPath(killed.allocation))), "The recorded SIGKILL does not match a stopped Rust writer without a hand-in.");
  rustStation(run, binding, killed);
  const slice = stationKey(killed);
  const dirty = stopEvents(events, binding, slice, stop);
  const keeps = rows<Keep>(path.join(records, "station-keeps"));
  const [keep] = keeps;
  const keepEvents = events.filter(e => e.kind === "park" && e.record.startsWith("station-keeps/"));
  const keepOperations = operations.filter(o => o.route === "station keep" && o.caller === "chef" && o.outcome?.status === "done") as Operation<KeepResult>[];
  const [keepOp] = keepOperations;
  requireProof(dirty && keeps.length === 1 && keepEvents.length === 1 && keepOperations.length === 1 &&
    keep.allocation === stop.allocation && keep.head === stop.head && keep.slice === slice && keep.operation === `${binding.kitchen}/chef/${keepName(stop.allocation)}` &&
    keepOp.id === keep.operation && keepOp.outcome?.id === keep.operation && sameKeep(keepOp.outcome.result, keep) &&
    keepEvents[0].operation === keep.operation && keepEvents[0].subject === slice && keepEvents[0].outcome === "parked" &&
    keepEvents[0].record === `station-keeps/${stop.allocation}` && keepEvents[0].seq > dirty.seq, "Expected exactly one signed keep of the killed Rust station after it stopped dirty.");
  keptBytes(run, run.code, keep, stop);

  const resumes = launches.filter(l => l.resume_of === stop.allocation);
  const [resumed] = resumes;
  requireProof(resumes.length === 1 && realCook(resumed) && resumed.kitchen === binding.kitchen && hasRust(resumed) && resumed.card === killed.card && resumed.station === killed.station &&
    resumed.baseline?.outcome === "passed" && resumed.baseline.status === 0 &&
    resumed.baseline.run.startsWith("runs/baseline/") && resumed.baseline.run.endsWith(`_${resumed.allocation}`) &&
    operations.some(o => o.route === "resume_cook" && o.caller === "chiperus" && o.id.startsWith(`${binding.kitchen}/chiperus/`) &&
      o.outcome?.allocation === resumed.allocation && o.outcome.launch === "confirmed") &&
    events.some(e => e.kind === "launch" && e.subject === resumed.allocation && e.outcome === "confirmed" && e.seq > keepEvents[0].seq),
  "Expected one real resumed Rust allocation with a passing first check after the keep.");
  const firstCheck = json<Baseline>(path.join(records, resumed.baseline.run, "result.json"));
  requireProof(firstCheck.outcome === resumed.baseline.outcome && firstCheck.status === resumed.baseline.status && firstCheck.output === resumed.baseline.output &&
    firstCheck.at === resumed.baseline.at && firstCheck.run === resumed.baseline.run, "The resumed baseline does not match its check receipt.");
  const rust = cards.find(c => c.id === killed.card);
  requireProof(rust && digest(gitBytes(run, run.code, "show", `${rust.landed}:${owned}`)) === stop.sha256,
    "The Rust landing does not contain the preserved bytes.");
  git(run, run.code, "merge-base", "--is-ancestor", keep.commit, rust.landed);
  return { headline: "3 of 3 Done, 1 recovery", kitchen: binding.kitchen, publish: published.id, cards,
    recovery: { ...stop, commit: keep.commit, keepOperation: keep.operation, resumedAllocation: resumed.allocation, firstCheck, recovered: true } };
}
