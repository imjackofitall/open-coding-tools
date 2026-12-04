import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync, type Stats } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Refusal } from "./refusal.ts";

type LogReference = Readonly<{ id: string; bytes: number }>;
type PonytailLevel = "lite" | "full" | "ultra";
type Allocation = Readonly<{ card: string; allocationId: string }>;
type Assignment = Readonly<{ slice: string; holder: string }> & (Allocation | { card?: never; allocationId?: never });
type PlateEvidence = Readonly<{ check: string; status: 0; log: LogReference }>;

export type SessionEvent =
  | { type: "prompt"; text: string; continuation?: true }
  | { type: "steer"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; path?: string; success?: boolean; status?: number; code?: string;
      check?: string; log?: LogReference; reason?: string; next?: string }
  | { type: "usage"; contextTokens: number | null; totalTokens: number; apiPriceMicrousd?: number }
  | { type: "outcome"; status: "completed" | "refused" | "failed" | "cancelled"; code?: string; verification?: "passed" | "failed" | "not run" }
  | { type: "mutation-start"; id: string; name: string; path?: string }
  | { type: "mutation-end"; id: string; status: "completed" | "refused" | "failed" }
  | { type: "ponytail"; level: PonytailLevel }
  | { type: "plate"; status: "passed" | "refused" | "failed"; commit?: string; code?: string } // Legacy v1 journals.
  | { type: "plate_ready"; assignment: Assignment; commit: string; evidence?: PlateEvidence }
  | { type: "termination"; status: "completed" | "blocked" | "cancelled" | "failed"; code?: string };

type Ready = { type: "ready"; workspace: string; grant: string; assignment?: Assignment };
type Payload = Ready | SessionEvent;
// Deliver saved records and replay by (sessionId, seq). For unattended runs, ready starts an attempt
// and termination closes it. A completed attempt without plate_ready is only a clean exit.
// Missing termination or a torn record at EOF is an interrupted attempt, not a successful hand-in.
type Envelope = { version: 1; seq: number; sessionId: string };
export type SessionRecord = Readonly<Envelope & Payload>;
type ReadyRecord = Readonly<Envelope & Ready>;
type Message = Readonly<{ role: "user" | "assistant"; text: string }>;

type RecoveryWrite = Readonly<{ name: string; path?: string }>;
type RecoveryCheck = Readonly<{ check?: string; status?: number; code?: string; log?: LogReference }>;
type IncompleteTurn = Readonly<{ status: "interrupted" | "failed"; task: string; writes: readonly RecoveryWrite[] }>;
export type SessionRecovery = (IncompleteTurn |
  Readonly<{ status: "check-failed"; task?: never; writes: readonly RecoveryWrite[] }>) &
  Readonly<{ failedChecks: readonly RecoveryCheck[] }>;

export type Session = {
  readonly id: string;
  readonly ready: ReadyRecord;
  readonly history: readonly Message[];
  readonly ponytail: PonytailLevel | undefined;
  readonly recent: readonly SessionRecord[];
  readonly recovery: SessionRecovery | undefined;
  append(event: SessionEvent): SessionRecord;
  close(): void;
};

export type SessionOptions = { directory: string; workspace: string; grantIdentity: string; id?: string; assignment?: Assignment };
export type SessionInspection = {
  readonly id: string;
  readonly workspace: string;
  readonly events: readonly SessionRecord[];
  readonly history: readonly Message[];
  readonly pendingMutation: string | null;
};

const maxRecord = 64 * 1024;
const maxJournal = 32 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Darwin open(2) flags. O_EXLOCK is released by the kernel even on process death.
const exclusive = 0x20;
const noLinks = constants.O_NONBLOCK | 0x20000000; // Darwin O_NOFOLLOW_ANY supersedes O_NOFOLLOW.

const storage = () => new Refusal("session-storage", "Session storage must be private, unlinked and separate from the workspace", "Use a mode 700 directory owned by you outside the workspace.");
const invalid = (message: string) => new Refusal("session-invalid", message, "Inspect another session or start a new one. This journal was not changed.");
const uncertain = () => new Refusal("session-mutation-uncertain", "The previous session stopped during a workspace operation", "Inspect the workspace and session before starting a new session. Nothing was replayed.");
const authority = () => new Refusal("session-authority", "Session workspace or grant does not match this launch", "Resume with the original workspace and grant or start a new session.");

function requireDarwin() {
  if (process.platform !== "darwin") throw new Refusal("session-unavailable", "Session locking requires macOS", "Run Chipolata on a supported host.");
}

function ancestors(path: string): string[] {
  const paths = [path];
  while (path !== dirname(path)) {
    path = dirname(path);
    paths.push(path);
  }
  return paths;
}

const sameDirectory = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | noLinks);
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function privateDirectory(requested: string, uid: number, workspace?: { path: string; stat: Stats }, create = false) {
  const directory = resolve(requested);
  for (const path of ancestors(directory).reverse()) {
    let stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat && create) {
      try { mkdirSync(path, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      syncDirectory(dirname(path));
      stat = lstatSync(path, { throwIfNoEntry: false });
    }
    // A root-owned sticky directory such as /private/tmp cannot be used to swap our entries.
    if (!stat?.isDirectory() || (stat.uid !== uid && stat.uid !== 0) ||
      ((stat.mode & 0o022) && !(stat.uid === 0 && (stat.mode & 0o1000)))) throw storage();
    if (workspace && sameDirectory(stat, workspace.stat)) throw storage();
    if (path === directory && (stat.uid !== uid || (stat.mode & 0o077) ||
      (workspace && ancestors(workspace.path).some(parent => sameDirectory(stat, lstatSync(parent)))))) throw storage();
  }
  return directory;
}

function privateFile(fd: number, uid: number) {
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid || (stat.mode & 0o077)) throw storage();
  return stat;
}

const text = (value: unknown): value is string => typeof value === "string";
const tag = (value: unknown): value is string => text(value) && /^[a-z0-9_.:-]{1,128}$/i.test(value);
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const tokens = (value: unknown): value is number => integer(value) && value >= 0;
const optional = <T>(check: (value: unknown) => value is T) => (value: unknown): value is T | undefined => value === undefined || check(value);
const oneOf = <T extends string>(...values: T[]) => (value: unknown): value is T => values.some(option => option === value);
const isAllocation = (value: Record<string, unknown>): value is Record<string, unknown> & Allocation =>
  text(value.card) && value.card.trim().length > 0 && text(value.allocationId) &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.allocationId);
const isAssignment = (value: unknown): value is Assignment =>
  object(value) && text(value.slice) && value.slice.length > 0 && text(value.holder) && value.holder.trim().length > 0 &&
  ((value.card === undefined && value.allocationId === undefined) || isAllocation(value));
const assignmentFields = ({ slice, holder, card, allocationId }: Assignment): Assignment =>
  Object.freeze(card === undefined ? { slice, holder } : { slice, holder, card, allocationId });
const sameAssignment = (a?: Assignment, b?: Assignment) => a?.slice === b?.slice && a?.holder === b?.holder &&
  a?.card === b?.card && a?.allocationId === b?.allocationId;
const isLog = (value: unknown): value is LogReference => object(value) && text(value.id) && uuid.test(value.id) && tokens(value.bytes);
const isCheck = (value: unknown): value is string => text(value) && /^[0-9a-f]{64}$/.test(value);
const isPlateEvidence = (value: unknown): value is PlateEvidence =>
  object(value) && isCheck(value.check) && value.status === 0 && isLog(value.log);
const isCommit = (value: unknown): value is string => text(value) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
type Schema<E> = { [K in keyof Omit<E, "type">]-?: (value: unknown) => value is E[K] };

// Project typed fields only: never persist raw tool inputs/outputs, grant details or auth objects.
const fields = {
  ready: {
    workspace: (value: unknown): value is string => text(value) && isAbsolute(value) && resolve(value) === value,
    grant: isCheck,
    assignment: optional(isAssignment),
  },
  prompt: { text, continuation: optional((value): value is true => value === true) },
  steer: { text },
  text: { text },
  tool: {
    name: tag, path: optional(text), success: optional((value): value is boolean => typeof value === "boolean"),
    status: optional(integer), code: optional(tag), check: optional(text), reason: optional(text), next: optional(text),
    log: optional(isLog),
  },
  usage: { contextTokens: (value): value is number | null => value === null || tokens(value), totalTokens: tokens,
    apiPriceMicrousd: optional(tokens) },
  outcome: {
    status: oneOf("completed", "refused", "failed", "cancelled"), code: optional(tag),
    verification: optional(oneOf("passed", "failed", "not run")),
  },
  "mutation-start": { id: tag, name: tag, path: optional(text) },
  "mutation-end": { id: tag, status: oneOf("completed", "refused", "failed") },
  ponytail: { level: oneOf("lite", "full", "ultra") },
  plate: { status: oneOf("passed", "refused", "failed"), commit: optional(isCommit), code: optional(tag) },
  plate_ready: { assignment: isAssignment, commit: isCommit, evidence: optional(isPlateEvidence) },
  termination: { status: oneOf("completed", "blocked", "cancelled", "failed"), code: optional(tag) },
} satisfies { [E in Payload as E["type"]]: Schema<E> };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function eventType(value: unknown): value is Payload["type"] {
  return typeof value === "string" && Object.hasOwn(fields, value);
}

function payload(value: unknown): Payload {
  if (!object(value) || !eventType(value.type)) throw invalid("Unknown session event");
  const event: { type: Payload["type"]; [key: string]: unknown } = { type: value.type };
  for (const [key, check] of Object.entries(fields[value.type])) {
    const input = value[key];
    if (!check(input)) throw invalid(`Invalid ${value.type} event field: ${key}`);
    if (input !== undefined) {
      if (key === "log" && isLog(input)) event.log = Object.freeze({ id: input.id, bytes: input.bytes + 0 });
      else if (key === "assignment" && isAssignment(input)) event.assignment = assignmentFields(input);
      else if (key === "evidence" && isPlateEvidence(input))
        event.evidence = Object.freeze({ check: input.check, status: 0, log: Object.freeze({ id: input.log.id, bytes: input.log.bytes + 0 }) });
      else event[key] = input === 0 ? 0 : input;
    }
  }
  return event as Payload;
}

type State = {
  seq: number;
  ready?: ReadyRecord;
  terminated?: boolean;
  pendingMutation: Extract<SessionRecord, { type: "mutation-start" }> | null;
  turn?: { prompt: string; steering: string[]; chunks: string[]; writes: RecoveryWrite[] };
  incomplete?: IncompleteTurn;
  continuationObjective?: string;
  continuationSteering?: string[];
  failedChecks: Map<string, { check: RecoveryCheck; writes: readonly RecoveryWrite[] }>;
  ponytail?: PonytailLevel;
  recent: SessionRecord[];
  history: Message[];
};

const blank = (): State => ({ seq: 0, pendingMutation: null, failedChecks: new Map(), history: [], recent: [] });

function recovery(state: State): SessionRecovery | undefined {
  if (!state.incomplete && !state.failedChecks.size) return;
  const failedChecks: RecoveryCheck[] = [];
  let lastFailure;
  for (const failed of state.failedChecks.values()) {
    failedChecks.push(failed.check);
    lastFailure = failed;
  }
  if (state.incomplete) return { ...state.incomplete, failedChecks };
  if (lastFailure) return { status: "check-failed", writes: lastFailure.writes, failedChecks };
}

function requested(turn: NonNullable<State["turn"]>) {
  return turn.steering.length ? `${turn.prompt}\n\nUser steering:\n${turn.steering.join("\n")}` : turn.prompt;
}

function checkTransition(state: State, event: Payload) {
  if (!state.ready && event.type !== "ready") throw invalid("Journal does not start with a ready event");
  if (event.type === "ready" && (state.pendingMutation !== null ||
    (state.ready && (state.ready.workspace !== event.workspace || state.ready.grant !== event.grant ||
      !sameAssignment(state.ready.assignment, event.assignment)))))
    throw invalid("Invalid ready event");
  if (state.terminated && event.type !== "ready") throw invalid("Journal has an event after termination without a new ready event");
  if (event.type === "prompt" && event.continuation && state.continuationObjective !== event.text)
    throw invalid("Continuation does not match a turn-tool-limit refusal");
  if (event.type === "steer" && !state.turn) throw invalid("Steering does not match an active turn");
  if (event.type === "termination" && event.status === "completed" && (state.turn || state.pendingMutation))
    throw invalid("A session cannot complete with an unfinished turn or mutation");
  const assignment = state.ready?.assignment;
  if (event.type === "plate_ready" && (!assignment || !sameAssignment(event.assignment, assignment) ||
    (event.evidence === undefined) !== (assignment.allocationId === undefined)))
    throw invalid("Plate does not match the station assignment and check evidence");
  if (event.type === "mutation-start" && state.pendingMutation !== null) throw uncertain();
  if (event.type === "mutation-end" && state.pendingMutation?.id !== event.id) throw invalid("Mutation end does not match the outstanding mutation");
}

function advance(state: State, event: SessionRecord) {
  state.seq = event.seq;
  if (event.type === "tool" || event.type === "outcome" || event.type === "plate" || event.type === "plate_ready" ||
      event.type === "mutation-start" || event.type === "mutation-end") {
    if (state.recent.length === 128) state.recent.shift();
    state.recent.push(event);
  }
  switch (event.type) {
    case "ready":
      state.terminated = false;
      state.ready = event;
      state.continuationObjective = undefined;
      state.continuationSteering = undefined;
      if (state.turn) state.incomplete = { status: "interrupted", task: requested(state.turn), writes: state.turn.writes };
      state.turn = undefined;
      break;
    case "prompt":
      state.continuationObjective = undefined;
      state.turn = { prompt: event.text, steering: event.continuation ? state.continuationSteering ?? [] : [], chunks: [],
        writes: event.continuation ? [...state.incomplete!.writes] : [] };
      state.continuationSteering = undefined;
      break;
    case "steer": state.turn!.steering.push(event.text); break;
    case "text": state.turn?.chunks.push(event.text); break;
    case "tool": {
      if (event.name !== "run_check") break;
      const { check, status, code, log } = event;
      if (check === undefined && status === undefined) break; // A refusal before selecting a check is not a check result.
      const name = check ?? "default";
      if (event.success === false || (status !== undefined && status !== 0)) {
        // Keep unresolved checks ordered by their most recent failures.
        state.failedChecks.delete(name);
        state.failedChecks.set(name, { check: { check, status, code, log }, writes: state.turn?.writes ?? [] });
      } else if (status === 0) state.failedChecks.delete(name);
      break;
    }
    case "outcome":
      state.continuationObjective = event.status === "refused" && event.code === "turn-tool-limit" ? state.turn?.prompt : undefined;
      state.continuationSteering = state.continuationObjective === undefined ? undefined : state.turn?.steering;
      if (!state.turn) break;
      if (event.status === "completed") {
        state.incomplete = undefined;
        state.history.push({ role: "user", text: requested(state.turn) }, { role: "assistant", text: state.turn.chunks.join("") });
      } else {
        state.incomplete = { status: event.status === "cancelled" ? "interrupted" : "failed",
          task: requested(state.turn), writes: state.turn.writes };
      }
      state.turn = undefined;
      break;
    case "mutation-start": state.pendingMutation = event; break;
    case "mutation-end": {
      if (event.status === "completed" && state.turn && state.pendingMutation) {
        const { name, path } = state.pendingMutation;
        state.turn.writes.push({ name, path });
      }
      state.pendingMutation = null;
      break;
    }
    case "ponytail": state.ponytail = event.level; break;
    case "termination": state.terminated = true; break;
  }
}

function readJournal(fd: number, size: number, sessionId: string, events?: SessionRecord[]): State {
  if (size === 0 || size > maxJournal) throw invalid("Invalid session journal size");
  const bytes = Buffer.allocUnsafe(size);
  for (let offset = 0; offset < size;) {
    const read = readSync(fd, bytes, offset, size - offset, offset);
    if (!read) throw invalid("The session journal changed while it was being read");
    offset += read;
  }
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const state = blank();
  for (let first = 0; first < size;) {
    const last = bytes.indexOf(0x0a, first);
    if (last < 0 || last - first + 1 > maxRecord) throw invalid("The session journal has an incomplete or oversized record");
    let raw: unknown;
    try { raw = JSON.parse(decode.decode(bytes.subarray(first, last))); }
    catch { throw invalid("The session journal contains invalid JSON or UTF-8"); }
    const seq = state.seq + 1;
    if (!object(raw) || raw.version !== 1 || raw.seq !== seq || raw.sessionId !== sessionId)
      throw invalid("The session journal has an invalid version, ID or sequence");
    const event = payload(raw);
    if (Object.keys(raw).length !== Object.keys(event).length + 3) throw invalid("Unexpected session event fields");
    checkTransition(state, event);
    const record = Object.freeze({ ...event, version: 1, seq, sessionId } as const);
    advance(state, record);
    events?.push(record);
    first = last + 1;
  }
  return state;
}

function journalPath(directory: string, id: string) {
  if (!uuid.test(id)) throw invalid("Invalid session ID");
  return join(directory, `${id}.jsonl`);
}

export function inspectSession(requested: string, id: string): SessionInspection {
  requireDarwin();
  const { uid } = userInfo();
  const file = journalPath(privateDirectory(requested, uid), id);
  const fd = openSync(file, constants.O_RDONLY | noLinks);
  try {
    const events: SessionRecord[] = [];
    const state = readJournal(fd, privateFile(fd, uid).size, id, events);
    if (!state.ready) throw invalid("Journal has no ready event");
    return { id, workspace: state.ready.workspace, events, history: state.history, pendingMutation: state.pendingMutation?.id ?? null };
  } finally { closeSync(fd); }
}

export function openSession({ directory: requested, workspace: selected, grantIdentity, id: resume, assignment }: SessionOptions): Session {
  requireDarwin();
  const workspace = realpathSync(selected);
  const stat = lstatSync(workspace);
  if (!stat.isDirectory() || !grantIdentity || !fields.ready.assignment(assignment)) throw authority();
  const grant = createHash("sha256").update(JSON.stringify([grantIdentity, stat.dev, stat.ino])).digest("hex");
  const { uid } = userInfo();
  const directory = privateDirectory(requested, uid, { path: workspace, stat }, resume === undefined);
  const id = resume ?? randomUUID();
  const file = journalPath(directory, id);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_APPEND | noLinks | exclusive |
      (resume === undefined ? constants.O_CREAT | constants.O_EXCL : 0), 0o600);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EAGAIN" || code === "EWOULDBLOCK")
      throw new Refusal("session-busy", "Another writer is using this session", "Close the other session before resuming.");
    if (code === "ELOOP") throw storage();
    throw error;
  }
  let closed = false;
  let failed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      closeSync(fd);
    }
  };
  try {
    let { size } = privateFile(fd, uid);
    const state = resume === undefined ? blank() : readJournal(fd, size, id);
    if (resume !== undefined && (state.ready?.workspace !== workspace || state.ready.grant !== grant)) throw authority();
    if (state.pendingMutation !== null) throw uncertain();

    function persist(event: Ready): ReadyRecord;
    function persist(event: SessionEvent): SessionRecord;
    function persist(event: Payload): SessionRecord {
      if (closed || failed) throw invalid("This session is no longer writable");
      checkTransition(state, event);
      const record: SessionRecord = Object.freeze({ ...event, version: 1 as const, seq: state.seq + 1, sessionId: id });
      const reserve = event.type === "mutation-end" ? 0 : state.pendingMutation !== null || event.type === "mutation-start" ? maxRecord : 0;
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line);
      if (bytes > maxRecord) throw new Refusal("session-record-too-large", "A session event exceeds 64 KiB", "Use a shorter message or write a smaller event.");
      if (size + bytes + reserve > maxJournal) throw new Refusal("session-full", "The session journal has reached its size limit", "Start a new session.");
      try {
        if (writeSync(fd, line) !== bytes) throw new Error("Short session journal write");
        fsyncSync(fd);
      } catch (error) {
        failed = true;
        throw error;
      }
      size += bytes;
      advance(state, record);
      return record;
    }

    const ready = persist({ type: "ready", workspace, grant,
      ...(assignment && { assignment: assignmentFields(assignment) }) });
    if (resume === undefined) syncDirectory(directory);
    return {
      id,
      ready,
      get history() { return state.history; },
      get ponytail() { return state.ponytail; },
      get recent() { return state.recent; },
      get recovery() { return recovery(state); },
      append(event) {
        const clean = payload(event);
        if (clean.type === "ready") throw invalid("Ready events are created when opening a session");
        return persist(clean);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
