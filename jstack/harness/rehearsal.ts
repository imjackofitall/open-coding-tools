import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { watch } from "node:fs/promises";
import { prepareRehearsal } from "./rehearsal-kitchen.ts";
import { readRehearsalEvidence, watchAndRecoverRust } from "./rehearsal-proof.ts";
import {
  captureLiveManifest, firstBrokerFailure, readLiveManifest, REHEARSAL_LIMITS, RehearsalFailure, rehearsalParent,
  rehearsalReport, rehearsalStep, verifyLiveManifest, within, type LiveManifest, type RehearsalRun, type RehearsalStep,
} from "./rehearsal-run.ts";

const cards = ["RHS-1", "RHS-2", "RHS-3"];
const stages = ["Swift", "Rust", "TypeScript"];
const session = "=rehearsal-chiperus:0.0";
const tools = { git: "/usr/bin/git", tmux: "/opt/homebrew/bin/tmux" };
const json = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));
const git = (step: RehearsalStep, name: string, cwd: string, ...argv: string[]) => step(name, tools.git, ["-C", cwd, ...argv]);
const host = (run: RehearsalRun) => path.join(run.code, ".git", "jstack");
const privateEnv = (run: RehearsalRun): NodeJS.ProcessEnv => ({ HOME: run.home, PATH: "/usr/bin:/bin", LC_ALL: "C", TERM: "xterm-256color", NODE_ENV: "test" });
const tmux = (run: RehearsalRun, step: RehearsalStep, name: string, ...argv: string[]) =>
  step(name, run.tmux, ["-S", run.socket, ...argv], { cwd: run.root, env: privateEnv(run), timeout: 5_000 });
const screen = (run: RehearsalRun, step: RehearsalStep) => tmux(run, step, "Read the isolated Chiperus terminal", "capture-pane", "-p", "-J", "-t", session);

async function prompt(run: RehearsalRun, step: RehearsalStep, name: string, text: string) {
  await tmux(run, step, name, "send-keys", "-t", session, "-l", "--", text);
  await tmux(run, step, name, "send-keys", "-t", session, "Enter");
}

export type JournalEvent = { seq?: number; time?: string; kind: string; subject: string; outcome: string; record: string; operation: string };

export function describeEvent(event: JournalEvent | undefined): string {
  if (!event) return "none";
  return [event.seq !== undefined ? `seq=${event.seq}` : "", event.kind, event.subject, event.outcome, event.record, event.time].filter(Boolean).join(" ");
}

function journal(run: Pick<RehearsalRun, "code">): JournalEvent[] {
  const file = path.join(host(run as RehearsalRun), "events", "log.jsonl");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  // Slice to the last newline so a watcher waking mid-append never parses a partial JSON line.
  return text.slice(0, text.lastIndexOf("\n") + 1).trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

function safeJournal(run: Pick<RehearsalRun, "code">): JournalEvent[] {
  try { return journal(run); }
  catch { return []; }
}

function operationFailure(run: Pick<RehearsalRun, "code">) {
  const dir = path.join(host(run as RehearsalRun), "operations");
  if (!fs.existsSync(dir)) return;
  return firstBrokerFailure(fs.readdirSync(dir).filter(file => file.endsWith(".json")).map(file => json(path.join(dir, file))));
}

export async function until(
  run: Pick<RehearsalRun, "code">,
  name: string,
  done: (events: JournalEvent[]) => boolean,
  signal: AbortSignal,
  seconds: number,
): Promise<JournalEvent[]> {
  const phaseLimit = AbortSignal.timeout(seconds * 1_000);
  const limit = AbortSignal.any([signal, phaseLimit]);
  const changes = watch(host(run as RehearsalRun), { recursive: true, signal: limit })[Symbol.asyncIterator]();
  try {
    for (;;) {
      const failed = operationFailure(run);
      if (failed) throw failed;
      const events = journal(run);
      const failure = events.find(e => ["failed", "red", "refused", "blocked"].includes(e.outcome) ||
        (e.kind === "park" && e.outcome === "dirty" && !e.subject.startsWith("RHS-2.")));
      if (failure) {
        const recordFile = failure.record.endsWith(".json") ? failure.record : `${failure.record}.json`;
        const record = path.join(host(run as RehearsalRun), recordFile);
        const body = fs.existsSync(record) ? fs.readFileSync(record, "utf8").trimEnd() : JSON.stringify(failure);
        const output = failure.record ? `record: ${failure.record}\n${body}` : body;
        throw new RehearsalFailure(name, [failure.kind, failure.record, failure.operation].filter(Boolean), output);
      }
      if (done(events)) return events;
      if ((await changes.next()).done) {
        limit.throwIfAborted();
        throw new RehearsalFailure(name, ["observe", name], `Event watcher closed during phase "${name}". Last event: ${describeEvent(events.at(-1))}`);
      }
    }
  } catch (e) {
    if (!limit.aborted || e instanceof RehearsalFailure) throw e;
    const last = describeEvent(safeJournal(run).at(-1));
    if (signal.aborted) {
      if (signal.reason instanceof RehearsalFailure) throw signal.reason;
      throw new RehearsalFailure(name, ["observe", name], `Overall deadline reached during phase "${name}". Last event: ${last}`, "timed-out");
    }
    throw new RehearsalFailure(name, ["observe", name], `Phase "${name}" timed out after ${seconds} seconds. Last event: ${last}`, "timed-out");
  } finally { await changes.return?.(undefined); }
}

export const phasePredicates = {
  published: (events: readonly JournalEvent[]) =>
    cards.every(id => events.some(e => e.kind === "card" && e.subject === id && e.outcome === "created")) &&
    events.some(e => e.kind === "menu" && e.outcome === "created"),
  admitted: (id: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "card" && e.subject === id && e.outcome === "admitted"),
  writerConfirmed: (afterSeq: number) => (events: readonly JournalEvent[]) =>
    events.some(e => (e.seq ?? 0) > afterSeq && e.kind === "launch" && e.outcome === "confirmed"),
  keptRust: (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "park" && e.outcome === "parked" && e.record.startsWith("station-keeps/")),
  handInSealed: (afterSeq: number) => (events: readonly JournalEvent[]) =>
    events.some(e => (e.seq ?? 0) > afterSeq && e.kind === "hand-in" && e.outcome === "sealed"),
  gatesPassed: (candidate: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "gates" && e.subject === candidate && e.outcome === "passed"),
  verdictPassed: (candidate: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "verdict" && e.subject === candidate && e.outcome === "passed"),
  landed: (candidate: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "landing" && e.subject === candidate && e.outcome === "landed"),
  verified: (id: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "check" && e.subject === id && e.outcome === "passed"),
  mainGreen: (candidate: string) => (events: readonly JournalEvent[]) =>
    events.some(e => e.kind === "main-check" && e.subject === candidate && e.outcome === "green"),
};

async function captureAllPanes(run: RehearsalRun, step: RehearsalStep): Promise<{ saved: string[]; chiperusTail: string }> {
  const saved: string[] = [];
  let chiperusTail = "";
  if (!fs.lstatSync(run.socket, { throwIfNoEntry: false })?.isSocket()) return { saved, chiperusTail };
  try {
    const list = (await tmux(run, step, "List private rehearsal panes", "list-panes", "-a", "-F", "#{window_index}\t#{window_name}\t#{pane_id}")).trim();
    if (!list) return { saved, chiperusTail };
    const dir = path.join(run.root, "records", "panes");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const line of list.split("\n")) {
      const [idx = "0", winName = "pane", paneId = ""] = line.split("\t");
      if (!paneId) continue;
      try {
        const text = await tmux(run, step, `Capture pane ${winName}`, "capture-pane", "-p", "-J", "-S", "-200", "-t", paneId);
        const safe = winName.replace(/[^A-Za-z0-9._-]+/g, "_") || "pane";
        const outPath = path.join(dir, `${idx}-${safe}.txt`);
        fs.writeFileSync(outPath, text, { mode: 0o600 });
        saved.push(outPath);
        if (idx === "0" || winName === "chiperus") {
          chiperusTail = text.split("\n").filter(l => l.trim().length > 0).slice(-25).join("\n");
        }
      } catch { /* best-effort capture; never mask the original stop */ }
    }
  } catch { /* best-effort capture; never mask the original stop */ }
  return { saved, chiperusTail };
}

function intro() {
  const samples = stages.map(language => {
    const lower = language.toLowerCase();
    const ext = lower === "typescript" ? "ts" : lower === "rust" ? "rs" : "swift";
    return `${language}: own only docs/rehearsal/${lower}/main.${ext}, print exactly rehearsal ${lower}, command check rehearsal-${lower}.`;
  });
  return ["This is the disposable rehearsal. All three cards serve Rehearsal from Ideas to Done (R-JSTK-53).",
    "Through publish_cards publish exactly three cards, in this order, in area samples, menu MR001, one writing slice and one command check each. Use slice IDs write-swift, write-rust and write-typescript respectively:", ...samples,
    "For the Rust slice, put this in the slice words: If the file was absent when you started, write it, then wait without committing or handing in for the rehearsal SIGKILL. If the file was already present when you started, it was kept from the stopped cook: run the check and hand in normally.",
    "Admit only Rust using the returned version. The host opens that ready cook itself, so do not call open_cook. Leave Swift and TypeScript in Ideas. Log each actual decision once. Do not call lookup on a planned decision before sending its action: that fences it. Stop on a refusal or failed check.",
  ].join(" ");
}

async function finishCard(
  run: RehearsalRun,
  step: RehearsalStep,
  id: string,
  note: string,
  admit: boolean,
  sinceSeq: number,
  runSignal: AbortSignal,
): Promise<number> {
  const cardLimit = AbortSignal.any([runSignal, AbortSignal.timeout(540_000)]);
  await prompt(run, step, `Ask Chiperus to advance ${id}`, note);
  let cursor = sinceSeq;
  if (admit) {
    const events = await until(run, `Admit ${id}`, phasePredicates.admitted(id), cardLimit, 150);
    cursor = events.find(e => e.kind === "card" && e.subject === id && e.outcome === "admitted")?.seq ?? cursor;
  }
  const launched = await until(run, `Confirm ${id} writer launch`, phasePredicates.writerConfirmed(cursor), cardLimit, 120);
  const launchSeq = launched.find(e => (e.seq ?? 0) > cursor && e.kind === "launch" && e.outcome === "confirmed")?.seq ?? cursor;
  const sealed = await until(run, `Seal ${id} hand-in`, phasePredicates.handInSealed(launchSeq), cardLimit, 180);
  const handIn = sealed.find(e => (e.seq ?? 0) > launchSeq && e.kind === "hand-in" && e.outcome === "sealed")!;
  const candidate = handIn.subject;
  await until(run, `Pass ${id} gates`, phasePredicates.gatesPassed(candidate), cardLimit, 120);
  await until(run, `Pass ${id} independent review`, phasePredicates.verdictPassed(candidate), cardLimit, 180);
  await until(run, `Land ${id}`, phasePredicates.landed(candidate), cardLimit, 90);
  const cardFile = path.join(run.plans, `.plans/rehearsal/samples/cards/${id}.md`);
  await until(run, `Verify ${id} and reach Done`, events =>
    phasePredicates.verified(id)(events) && /^status: done$/m.test(fs.readFileSync(cardFile, "utf8")), cardLimit, 120);
  const doneEvents = await until(run, `Confirm green main check for ${id}`, phasePredicates.mainGreen(candidate), cardLimit, 120);
  return doneEvents.at(-1)?.seq ?? cursor;
}

async function doRehearsal(run: RehearsalRun, step: RehearsalStep) {
  const controller = new AbortController();
  const overall = AbortSignal.any([controller.signal, AbortSignal.timeout(1200_000)]);
  const first = path.join(run.root, "request-started");
  fs.writeFileSync(first, "\n", { flag: "wx", mode: 0o600 });
  const publishLimit = AbortSignal.any([overall, AbortSignal.timeout(360_000)]);
  const recover = watchAndRecoverRust(run, step, publishLimit, 360_000);
  const publishAndKeep = (async () => {
    await until(run, "Publish the three sample cards", phasePredicates.published, publishLimit, 120);
    const admitted = await until(run, "Admit RHS-2", phasePredicates.admitted("RHS-2"), publishLimit, 150);
    const admitSeq = admitted.find(e => e.kind === "card" && e.subject === "RHS-2" && e.outcome === "admitted")?.seq ?? 0;
    await until(run, "Confirm RHS-2 writer launch", phasePredicates.writerConfirmed(admitSeq), publishLimit, 120);
    const kept = await until(run, "Kill and keep the stopped Rust cook", phasePredicates.keptRust, publishLimit, 180);
    return kept.find(e => e.kind === "park" && e.outcome === "parked" && e.record.startsWith("station-keeps/"))?.seq ?? kept.at(-1)?.seq ?? 0;
  })();
  try {
    const [, keepSeq] = await Promise.all([recover, publishAndKeep, prompt(run, step, "Ask Chiperus to publish and admit Rust", intro())]);
    console.error("Chiperus admitted Rust. Its stopped station was kept.");
    let seq = keepSeq;
    seq = await finishCard(run, step, "RHS-2",
      "Use resume_cook once, reason resume, for the signed kept Rust station RHS-2.write-rust. Let the host do the gates, independent review, landing and verification. Do not admit other cards or start another cook.",
      false, seq, overall);
    seq = await finishCard(run, step, "RHS-1",
      "Admit the published Swift card RHS-1 using its published version. Let the host open the cook and finish the card. Do not admit TypeScript yet.",
      true, seq, overall);
    await finishCard(run, step, "RHS-3",
      "Admit the published TypeScript card RHS-3 using its published version. Let the host open the cook and finish the card.",
      true, seq, overall);
    return readRehearsalEvidence(run, [...cards]);
  } catch (e) {
    controller.abort(e);
    await Promise.allSettled([recover, publishAndKeep]);
    const base = e instanceof RehearsalFailure
      ? e
      : new RehearsalFailure("Run rehearsal", [], e instanceof Error ? e.message : String(e));
    const panes = await captureAllPanes(run, step);
    const extra = [
      `Last broker event: ${describeEvent(safeJournal(run).at(-1))}`,
      panes.saved.length ? `Saved panes: ${panes.saved.join(", ")}` : "",
      panes.chiperusTail ? `Chiperus pane tail:\n${panes.chiperusTail}` : "",
    ].filter(Boolean).join("\n");
    const output = base.output.includes("Last broker event:") ? base.output : `${base.output.trimEnd()}\n\n${extra}\n`;
    throw new RehearsalFailure(base.step, base.command, output, base.status, base.next);
  } finally { controller.abort(); }
}

async function isolated(run: RehearsalRun, step: RehearsalStep, manifest: LiveManifest) {
  for (const dir of [run.code, run.plans, run.home, run.keys]) {
    if (!within(fs.realpathSync(dir), run.root) || fs.realpathSync(dir) !== dir) throw new RehearsalFailure("Check clone isolation", ["realpath", dir], "A rehearsal path points outside this run.");
  }
  for (const dir of [run.code, run.plans]) {
    if ((await git(step, "Read rehearsal clone remotes", dir, "remote")).trim() ||
      fs.existsSync(path.join(dir, ".git", "objects", "info", "alternates"))) {
      throw new RehearsalFailure("Check clone isolation", [tools.git, "-C", dir, "remote"], "A rehearsal checkout has a remote or shared Git objects.");
    }
  }
  const binding = json<{ state: string; binding: { code_root: string; plans_root: string; namespace: string } }>(path.join(host(run), "binding.json"));
  if (binding.state !== "live" || binding.binding.namespace !== "rehearsal" || binding.binding.code_root !== run.code || binding.binding.plans_root !== run.plans ||
      !fs.lstatSync(run.socket).isSocket()) {
    throw new RehearsalFailure("Check clone isolation", ["read binding and private socket"], "The clone binding or terminal points to a different kitchen.");
  }
  const current = await Promise.all([
    git(step, "Read the live integration revision without writing", run.sourceCode, "rev-parse", run.codeRef),
    git(step, "Read the live Plans revision without writing", run.sourcePlans, "rev-parse", run.plansRef),
  ]);
  if (current[0].trim() !== run.codeRevision || current[1].trim() !== run.plansRevision) {
    throw new RehearsalFailure("Check live branch tips", [tools.git, "rev-parse", run.codeRef, run.plansRef], "The live code or Plans branch tip changed during the run; the report cannot prove it was unchanged.");
  }
  const liveProof = await verifyLiveManifest(run, step, manifest);
  return { differentKitchen: true, noRemotes: true, liveCodeTipUnchanged: true, livePlansTipUnchanged: true, ...liveProof };
}

async function newRun(source: string, parent: string): Promise<RehearsalRun> {
  const sourceCode = fs.realpathSync(source);
  const gitDir = (await git(rehearsalStep, "Find the live kitchen binding without writing", sourceCode, "rev-parse", "--absolute-git-dir")).trim();
  const { state, binding } = json<{ state: string; binding: { code_root: string; plans_root: string; integration_ref: string; plans_branch: string } }>(path.join(gitDir, "jstack", "binding.json"));
  if (state !== "live" || binding.code_root !== sourceCode) throw new RehearsalFailure("Find the live kitchen binding", ["read binding.json"], "Choose the root of a bound kitchen.");
  const sourcePlans = fs.realpathSync(binding.plans_root);
  const codeRef = binding.integration_ref, plansRef = binding.plans_branch;
  const [codeRevision, plansRevision] = await Promise.all([
    git(rehearsalStep, "Pin the code revision", sourceCode, "rev-parse", "--verify", `${codeRef}^{commit}`),
    git(rehearsalStep, "Pin the Plans revision", sourcePlans, "rev-parse", "--verify", `${plansRef}^{commit}`),
  ]);
  const root = fs.mkdtempSync(path.join(rehearsalParent(parent, [sourceCode, sourcePlans]), "jstack-rehearsal-"));
  const run = {
    root, code: path.join(root, "code"), plans: path.join(root, "plans"), home: path.join(root, "home"), keys: path.join(root, "keys"),
    socket: path.join(root, "rehearsal.sock"), bun: process.execPath, tmux: tools.tmux, sourceCode, sourcePlans, codeRef, plansRef,
    codeRevision: codeRevision.trim(), plansRevision: plansRevision.trim(), liveHome: os.userInfo().homedir,
  };
  fs.mkdirSync(path.join(root, "records"), { mode: 0o700 });
  fs.writeFileSync(path.join(root, "rehearsal.json"), JSON.stringify(run), { mode: 0o600, flag: "wx" });
  return run;
}

function existingRun(candidate: string): RehearsalRun {
  const root = fs.realpathSync(candidate);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error("The run folder is not private to this account.");
  const run = json<RehearsalRun>(path.join(root, "rehearsal.json"));
  if (run.root !== root || run.code !== path.join(root, "code") || run.plans !== path.join(root, "plans") || run.home !== path.join(root, "home") ||
    run.keys !== path.join(root, "keys") || run.socket !== path.join(root, "rehearsal.sock") || run.tmux !== tools.tmux || !fs.existsSync(path.join(root, "prepared")) ||
    fs.existsSync(path.join(root, "request-started"))) throw new Error("Choose the folder of a prepared rehearsal that has not sent any work to Chiperus.");
  return run;
}

export async function rehearse(options: { kitchen: string; output?: string; resume?: string }): Promise<{ root: string; ok: boolean; message: string; next?: string }> {
  const run = options.resume ? existingRun(options.resume) : await newRun(options.kitchen, options.output ?? path.join(os.userInfo().homedir, "Library", "Caches"));
  console.error(`Rehearsal folder: ${run.root}`);
  const report = await rehearsalReport(run.root, async step => {
    let manifest: LiveManifest;
    if (!options.resume) {
      manifest = await captureLiveManifest(run, step);
      await prepareRehearsal(run, step);
      fs.writeFileSync(path.join(run.root, "prepared"), "\n", { mode: 0o600, flag: "wx" });
    } else {
      manifest = readLiveManifest(run);
    }
    await isolated(run, step, manifest);
    const pane = await screen(run, step);
    if (!fs.existsSync(path.join(run.home, ".chipolata-codex", "auth.json")) || !pane.includes("ChatGPT: signed in")) {
      throw new RehearsalFailure("Connect the isolated Chiperus profile", [run.tmux, "-S", run.socket, "capture-pane", "-t", session], pane.trim() || "The new session has no signed-in provider.", "failed",
        `Open ${path.join(run.root, "Open Rehearsal.command")} and use /auth. Then run /opt/homebrew/bin/bun --no-install --no-env-file jstack/cli/jstack.ts rehearse --resume ${run.root}`);
    }
    const result = await doRehearsal(run, step);
    return { ...result, isolation: await isolated(run, step, manifest), limits: REHEARSAL_LIMITS };
  });
  if (fs.existsSync(path.join(run.root, "request-started"))) {
    if (fs.lstatSync(run.socket, { throwIfNoEntry: false })?.isSocket()) {
      await tmux(run, rehearsalStep, "Close the disposable terminal and its cooks", "kill-server");
    }
  }
  return report.ok ? { root: run.root, ok: true, message: "3 of 3 Done, 1 recovery" }
    : { root: run.root, ok: false, message: report.failure.message, next: report.failure.next };
}
