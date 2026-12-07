#!/usr/bin/env -S bun --no-install --no-env-file
// The jstack routes Chiperus's level 1 calls (specifications/chiperus/README.md, "Build levels"; jstack's
// api-contract, "Level 1. Records"). Chipolata's executive chef mode runs one route per call: its name as the
// argument, one JSON request on stdin, one JSON reply on stdout. Exit 0 is done; 3 is refused, nothing changed, and
// the reply holds code, reason and next; 2 is could not run.
//
//   chiperus.ts kitchen {root}             the kitchen, its grant, settings and cooks, with each problem that stops a start
//   chiperus.ts trail   {root, operation, trail, phase, decision, why, evidence, result}
//                                           one trail row, planned before Chiperus acts or its result after
//   chiperus.ts lookup  {root, operation}  whether an operation is open, done or unknown
//   chiperus.ts push    {root, sessions}   sends the notification records the pane host has not acknowledged
//
// Every route checks the kitchen's checkout grant on current records first. An operation record is written before
// the row it guards, under the event log lock, so a repeat returns the first reply and a crash between the two is
// finished by the next repeat. The kitchen switch arrives at jstack's level 2, so until then every kitchen is on and
// no station is parked.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { station } from "../cli/jstack.ts";
import { isMain } from "../cli/entry.ts";
import { toml } from "../cli/commit.ts";
import { makePoster } from "../runtimes/omp/nodeterm-status.ts";
import { append } from "../trail/trail.ts";
import { lineCheck } from "./line-check.ts";
import { managedProject } from "./spec-card-admission.ts";

type Problem = { code: string; reason: string; next: string };
type Request = Record<string, string>;
type Kitchen = {
  kitchen: string | null;
  checkout: string;
  grant: "approved" | "missing";
  plans: string | null;
  trail: string | null;
  on: boolean;
  cookLimit: number | null;
  parkMinutes: number | null;
  cookModel: string | null;
  problems: Problem[];
};

class Refused extends Error {
  readonly code: string;
  readonly next: string;
  constructor(code: string, reason: string, next: string) {
    super(reason);
    this.code = code;
    this.next = next;
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const OPERATION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TRAIL = /^(?:kitchen|[A-Z][A-Z0-9]*-[1-9][0-9]*)$/;
const DELIVERY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GRANT_NEXT = "Ask the chef to sign this checkout's managed grant: bun jstack/executive-chef/spec-card-owner.ts preview REQUEST.json, then approve it.";

/** The request's fields, exactly: a missing or unknown field, or one that is not a string, refuses it whole. */
function request(value: unknown, keys: readonly string[]): Request {
  const ok = value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k) && typeof (value as Request)[k] === "string");
  if (!ok) throw new Refused("bad-request", `The request must hold exactly ${keys.join(", ")}, each a string`, "Send every field the route names, and no other.");
  return value as Request;
}

const positive = (v: unknown) => (typeof v === "string" && /^[1-9][0-9]{0,5}$/.test(v) ? Number(v) : null);
const table = (v: unknown) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The kitchen at `root`: its grant and settings, and each problem that stops Chiperus starting. Reads only. */
export async function kitchen(root: string): Promise<Kitchen> {
  const problems: Problem[] = [];
  const out: Kitchen = { kitchen: null, checkout: root, grant: "missing", plans: null, trail: null, on: true, cookLimit: null, parkMinutes: null, cookModel: null, problems };
  let doc: Record<string, unknown> = {};
  try {
    doc = (await toml())(fs.readFileSync(path.join(root, "kitchen.config"), "utf8"));
  } catch (e) {
    problems.push({ code: "no-kitchen-config", reason: `kitchen.config cannot be read: ${(e as Error).message}`, next: "Run Chiperus from the root of the kitchen's main checkout, beside its kitchen.config." });
  }
  const team = table(doc.team);
  out.cookLimit = positive(team.cook_limit);
  out.parkMinutes = positive(team.park_minutes);
  out.cookModel = typeof team.cook_model === "string" && team.cook_model ? team.cook_model : null;
  if (out.cookLimit === null) problems.push({ code: "no-cook-limit", reason: "kitchen.config sets no [team] cook_limit, a whole number of cooks", next: "Add cook_limit = 2 (or the most cooks this kitchen may run at once) under [team] in kitchen.config." });
  if (out.parkMinutes === null) problems.push({ code: "no-park-time", reason: "kitchen.config sets no [team] park_minutes, a whole number of minutes", next: "Add park_minutes = 10 (or how long a parked cook has to reach a safe point) under [team] in kitchen.config." });
  const trail = table(table(doc.paths).shared).trail;

  const file = path.join(root, ".git", "jstack", "spec-card-checkout.json");
  try {
    if (!fs.existsSync(file)) throw new Error("This checkout has no approved checkout grant");
    const { payload } = JSON.parse(fs.readFileSync(file, "utf8")) as { payload?: unknown };
    const project = typeof payload === "string" ? (JSON.parse(payload) as { project?: unknown }).project : undefined;
    if (typeof project !== "string") throw new Error("The checkout grant names no project");
    const binding = managedProject(root, project);
    out.kitchen = binding.project;
    out.plans = binding.plans;
    out.grant = "approved";
  } catch (e) {
    problems.push({ code: "no-grant", reason: (e as Error).message, next: GRANT_NEXT });
  }
  if (typeof trail !== "string" || !trail || path.isAbsolute(trail) || trail.split("/").some((p) => p === ".." || p === ".")) {
    problems.push({ code: "no-trail", reason: "kitchen.config names no [paths.shared] trail folder inside the plans", next: 'Add trail = ".plans/trail" (the decision trail\'s folder, relative to the plans checkout) under [paths.shared] in kitchen.config.' });
  } else if (out.plans) out.trail = path.join(out.plans, trail);
  return out;
}

/** The kitchen, or the first problem as a refusal: every route checks the grant on current records. */
async function granted(root: string): Promise<Kitchen & { kitchen: string; plans: string; trail: string }> {
  const k = await kitchen(root);
  const [first] = k.problems;
  if (first) throw new Refused(first.code, first.reason, first.next);
  return k as Kitchen & { kitchen: string; plans: string; trail: string };
}

function writeJSON(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const readJSON = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

/** The event log lock: operation records change only under it. A lock left by a process that has stopped is removed. */
function locked<T>(root: string, run: () => T): T {
  const lock = path.join(root, ".git", "jstack", "events.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  for (let tries = 0; ; tries++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(fs.readFileSync(path.join(lock, "pid"), { encoding: "utf8", flag: "a+" }).trim());
      let gone = Number.isInteger(pid) && pid > 0;
      if (gone) try { process.kill(pid, 0); gone = false; } catch (k) { gone = (k as NodeJS.ErrnoException).code === "ESRCH"; }
      if (gone) fs.rmSync(lock, { recursive: true, force: true });
      else if (tries > 200) throw new Error(`The event log lock ${lock} is held`);
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  fs.writeFileSync(path.join(lock, "pid"), `${process.pid}\n`);
  try {
    return run();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

const operations = (root: string) => path.join(root, ".git", "jstack", "operations");
const recordOf = (root: string, operation: string, key: "planned" | "result") => path.join(operations(root), `${sha(operation)}.${key}.json`);

/** Whether the trail already holds this operation's planned or result row, read by position as trail.ts writes it. */
function hasRow(file: string, operation: string, key: "planned" | "result") {
  if (!fs.existsSync(file)) return false;
  return fs.readFileSync(file, "utf8").split("\n").slice(1).some((line) => {
    const cells = line.split("\t");
    return cells[7] === operation && (cells[5] === "planned") === (key === "planned");
  });
}

/** One trail row under its operation ID: `planned` before Chiperus acts, its result after. The planned and result rows
 *  are two writes, each keyed by the ID and which it is. A repeat with the same input returns the first reply. */
export async function trailRow(input: unknown) {
  const { root, operation, trail, phase, decision, why, evidence, result } = request(input, ["root", "operation", "trail", "phase", "decision", "why", "evidence", "result"]);
  const k = await granted(root);
  if (!OPERATION.test(operation)) throw new Refused("bad-operation", "An operation ID is 1 to 128 letters, digits, dots, dashes or underscores", "Choose a new operation ID for this decision.");
  if (!TRAIL.test(trail)) throw new Refused("outside-grant", `${trail} is not a card of this kitchen or its own trail`, "Name the card's ID, such as CHP-9, or kitchen for a decision made before any card exists.");
  if (![phase, decision, why, evidence, result].every((v) => v.trim())) throw new Refused("bad-request", "phase, decision, why, evidence and result each need words", "Say what was decided, why, on what evidence, and planned or how it went.");
  const key = result === "planned" ? "planned" : "result";
  const digest = sha(JSON.stringify([trail, phase, decision, why, evidence, result]));
  const file = path.join(k.trail, `${trail}.tsv`);
  return locked(root, () => {
    fs.mkdirSync(operations(root), { recursive: true, mode: 0o700 });
    const at = recordOf(root, operation, key);
    const prior = readJSON(at);
    if (prior && prior.digest !== digest)
      throw new Refused("operation-conflict", `Operation ${operation} already wrote its ${key} row with other words`, "Use a new operation ID for a different decision.");
    if (prior?.reply) return prior.reply;
    const record = prior ?? { operation, key, route: "trail", actor: "executive-chef", digest, reply: null };
    if (!prior) writeJSON(at, record);
    if (!hasRow(file, operation, key)) append(file, [phase, decision, why, evidence, result, "", operation]);
    const reply = { operation, status: "done", result: { trail, row: key } };
    writeJSON(at, { ...record, reply });
    return reply;
  });
}

/** What jstack knows of an operation: done once its result row is recorded, open while only planned or unfinished,
 *  and unknown when it never arrived. */
export async function lookup(input: unknown) {
  const { root, operation } = request(input, ["root", "operation"]);
  await granted(root);
  const planned = readJSON(recordOf(root, operation, "planned"));
  const result = readJSON(recordOf(root, operation, "result"));
  if (result?.reply) return { operation, state: "done" };
  if (planned || result) return { operation, state: "open" };
  return { operation, state: "unknown", reason: "jstack has no record of this operation" };
}

type Notice = { delivery: string; kind: "question" | "done" | "blocked"; card: string; text: string; session: string };

/** The notification records in this kitchen's executive chef journals, oldest journal first, in record order. */
function notices(root: string, sessions: string): Notice[] {
  const found: { at: number; items: Notice[] }[] = [];
  for (const name of fs.readdirSync(sessions)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = path.join(sessions, name);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.pop(); // a last line still being written has no newline yet
    let ready: Record<string, unknown>;
    try {
      ready = JSON.parse(lines[0] ?? "");
    } catch {
      continue;
    }
    if (ready.type !== "ready" || ready.grant !== "executive-chef" || ready.workspace !== root) continue;
    const items: Notice[] = [];
    for (const line of lines.slice(1)) {
      const r = JSON.parse(line) as Record<string, unknown>;
      if (r.type !== "notification") continue;
      if (typeof r.delivery !== "string" || !DELIVERY.test(r.delivery) || !["question", "done", "blocked"].includes(r.kind as string) ||
          typeof r.card !== "string" || typeof r.text !== "string")
        throw new Error(`${file}: notification ${r.seq} is malformed`);
      items.push({ delivery: r.delivery, kind: r.kind as Notice["kind"], card: r.card, text: r.text, session: String(ready.sessionId) });
    }
    found.push({ at: fs.statSync(file).birthtimeMs, items });
  }
  return found.sort((a, b) => a.at - b.at).flatMap((f) => f.items);
}

/** The hook a notice becomes, in nodeterm's copilot dialect as the omp bridge speaks it: a question or a block is
 *  "needs you", done is a turn's stop with its line. Each carries its delivery ID, so the pane host can drop a repeat. */
function hook({ delivery, kind, card, text, session }: Notice) {
  const line = kind === "question" ? text : `${card} ${kind}: ${text}`;
  const payload = kind === "done"
    ? { hook_event_name: "Stop", session_id: session, last_assistant_message: line, delivery_id: delivery }
    : { hook_event_name: "Notification", session_id: session, notification_type: "elicitation_dialog", message: line, delivery_id: delivery };
  return { agent: "copilot" as const, payload };
}

/** Sends every notification the pane host has not acknowledged, oldest first, and records each as sent only after
 *  the host accepts it. Run after each new record and on start, so a restart sends what was never acknowledged. */
export async function push(input: unknown) {
  const { root, sessions } = request(input, ["root", "sessions"]);
  await granted(root);
  const sentDir = path.join(root, ".git", "jstack", "pushes");
  fs.mkdirSync(sentDir, { recursive: true, mode: 0o700 });
  const post = makePoster((ms) => AbortSignal.timeout(ms));
  const sent: string[] = [], waiting: string[] = [];
  for (const n of notices(root, sessions)) {
    const mark = path.join(sentDir, n.delivery);
    if (fs.existsSync(mark)) continue;
    if (post && (await post(hook(n)))) {
      fs.writeFileSync(mark, `${n.session}\n`);
      sent.push(n.delivery);
    } else waiting.push(n.delivery);
  }
  return { sent, waiting };
}

/** The kitchen route also counts cooks: working is a station whose cook runs, as the line check reports it. */
async function kitchenWithCooks(input: unknown) {
  const { root } = request(input, ["root"]);
  const k = await kitchen(root);
  const checked = k.problems.length ? null : lineCheck(station, root).data;
  const working = checked ? checked.stations.filter((s: { cook: unknown }) => s.cook).length : 0;
  return { ...k, cooks: { working, parked: 0 } };
}

async function main(route: string | undefined): Promise<number> {
  const routes: Record<string, (input: unknown) => unknown> = { kitchen: kitchenWithCooks, trail: trailRow, lookup, push };
  try {
    const run = route && Object.hasOwn(routes, route) ? routes[route] : null;
    if (!run) throw new Refused("no-route", `No route ${route ?? ""}`.trim(), `Use one of ${Object.keys(routes).join(", ")}.`);
    const text = fs.readFileSync(0, "utf8");
    if (text.length > 1 << 20) throw new Refused("bad-request", "The request exceeds 1 MiB", "Send a smaller request.");
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      throw new Refused("bad-request", "The request is not JSON", "Send one JSON object on stdin.");
    }
    console.log(JSON.stringify(await run(input)));
    return 0;
  } catch (e) {
    if (e instanceof Refused) {
      console.log(JSON.stringify({ status: "refused", code: e.code, reason: e.message, next: e.next }));
      return 3;
    }
    console.log(JSON.stringify({ status: "failed", code: "could-not-run", reason: (e as Error).message, next: "Fix what the reason names, then retry; nothing was changed." }));
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv[2]);
