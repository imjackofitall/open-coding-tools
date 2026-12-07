// What Chiperus's level-1 routes read from a kitchen, for the installed broker only. The owner's installed `jstack`
// (cli/go/project_chef.go) resolves the kitchen from its signed installation record, runs these through its bundled
// adapter (cli/project-read.ts) with a controlled environment, and does every write itself under its locks. Nothing
// here runs from a kitchen's checkout, and nothing here writes the plans.
//
// Until jstack's level 2 there is no kitchen switch and no parking, so every kitchen reports on with none parked,
// and the report says that these are defaults, not records.
import fs from "node:fs";
import path from "node:path";
import { parse } from "../dashboard/core/config.ts";
import { makePoster } from "../runtimes/omp/nodeterm-status.ts";

export type Problem = { code: string; reason: string; next: string };
export type Binding = { code: string; project: string; plans: string };
export type Report = {
  kitchen: string | null;
  checkout: string;
  grant: "approved" | "missing";
  plans: string | null;
  trail: string | null;
  on: boolean;
  cookLimit: number | null;
  parkMinutes: number | null;
  cookModel: string | null;
  cooks: { working: number; parked: number };
  defaults: string[];
  problems: Problem[];
};

export class Refused extends Error {
  readonly code: string;
  readonly next: string;
  constructor(code: string, reason: string, next: string) {
    super(reason);
    this.code = code;
    this.next = next;
  }
}

/** How long a lease's heartbeat counts as a cook at work: the line check's quiet threshold. */
const QUIET_MS = 30 * 60_000;
const RESERVED = ["menus", "approvals", "proposals", "reports", "cutover.json"];
const LEVEL_1_DEFAULTS = ["on: no kitchen switch before jstack level 2", "parked: no parking before jstack level 2"];

const positive = (v: unknown) => (typeof v === "string" && /^[1-9][0-9]{0,5}$/.test(v) ? Number(v) : null);
const table = (v: unknown) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The project a checkout's signed grant names. The broker's binding check verifies the signature over it. */
export function grantProject(code: string): string {
  const file = path.join(code, ".git", "jstack", "spec-card-checkout.json");
  if (!fs.existsSync(file)) throw new Refused("no-grant", "This checkout has no approved checkout grant",
    "Ask the chef to sign this checkout's managed grant with the owner preview, jstack/executive-chef/spec-card-owner.ts.");
  const signed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  const payload = signed && typeof signed === "object" && "payload" in signed && typeof signed.payload === "string" ? JSON.parse(signed.payload) : null;
  if (!payload || typeof payload !== "object" || typeof payload.project !== "string")
    throw new Refused("no-grant", "The checkout grant names no project", "Ask the chef to sign a fresh managed grant for this checkout.");
  return payload.project;
}

/** A `.plans/` path in [paths.shared], resolved by the path rule into the bound namespace, as a plans-relative path. */
export function plansPath(key: string, value: unknown, project: string): string {
  const fix = `Set [paths.shared] ${key} in kitchen.config to a path that starts .plans/, such as .plans/${key}.`;
  if (typeof value !== "string" || !value.startsWith(".plans/") || value.includes("\\") || /[\x00-\x1f]/.test(value))
    throw new Refused("bad-plans-path", `kitchen.config's [paths.shared] ${key} is not a path inside .plans/`, fix);
  const rest = value.slice(".plans/".length).replace(/\/+$/, "");
  const parts = rest.split("/");
  if (!rest || parts.some((p) => !p || p === "." || p === "..") || RESERVED.includes(parts[0]!))
    throw new Refused("bad-plans-path", `kitchen.config's [paths.shared] ${key} leaves .plans/ or names a reserved path`, fix);
  return `.plans/${project}/${rest}`;
}

/** Cooks at work: stations whose lease names a holder and whose heartbeat is younger than the quiet threshold. */
function working(code: string, now: number): number {
  const admin = path.join(code, ".git", "worktrees");
  if (!fs.existsSync(admin)) return 0;
  let count = 0;
  for (const name of fs.readdirSync(admin)) {
    const lease = path.join(admin, name, "jstack-lease.json");
    const gitdir = path.join(admin, name, "gitdir");
    const stat = fs.statSync(lease, { throwIfNoEntry: false });
    if (!stat?.isFile() || !fs.existsSync(gitdir) || now - stat.mtimeMs > QUIET_MS) continue;
    const station = path.dirname(fs.readFileSync(gitdir, "utf8").trim());
    if (path.dirname(station) !== path.join(code, ".stations")) continue;
    const held: unknown = JSON.parse(fs.readFileSync(lease, "utf8"));
    if (held && typeof held === "object" && "holder" in held && typeof held.holder === "string" && held.holder) count++;
  }
  return count;
}

/** The kitchen Chiperus would run in: its binding (supplied by the broker's check), settings, trail and cooks, with
 *  each problem that stops it starting. Reads only. */
export function kitchenReport(code: string, bind: (project: string) => Binding, now = Date.now()): Report {
  const problems: Problem[] = [];
  const report: Report = { kitchen: null, checkout: code, grant: "missing", plans: null, trail: null, on: true,
    cookLimit: null, parkMinutes: null, cookModel: null, cooks: { working: 0, parked: 0 }, defaults: LEVEL_1_DEFAULTS, problems };
  const refused = (e: unknown) => {
    if (e instanceof Refused) problems.push({ code: e.code, reason: e.message, next: e.next });
    else problems.push({ code: "no-grant", reason: (e as Error).message, next: "Ask the chef to check this checkout's grant and binding." });
  };
  let doc: Record<string, unknown> = {};
  try {
    doc = parse(fs.readFileSync(path.join(code, "kitchen.config"), "utf8"));
  } catch (e) {
    problems.push({ code: "no-kitchen-config", reason: `kitchen.config cannot be read: ${(e as Error).message}`, next: "Run Chiperus from the root of the kitchen's main checkout, beside its kitchen.config." });
  }
  const team = table(doc.team);
  report.cookLimit = positive(team.cook_limit);
  report.parkMinutes = positive(team.park_minutes);
  report.cookModel = typeof team.cook_model === "string" && team.cook_model ? team.cook_model : null;
  if (report.cookLimit === null) problems.push({ code: "no-cook-limit", reason: "kitchen.config sets no [team] cook_limit, a whole number of cooks", next: "Add cook_limit = 2 (or the most cooks this kitchen may run at once) under [team] in kitchen.config." });
  if (report.parkMinutes === null) problems.push({ code: "no-park-time", reason: "kitchen.config sets no [team] park_minutes, a whole number of minutes", next: "Add park_minutes = 10 (or how long a parked cook has to reach a safe point) under [team] in kitchen.config." });
  try {
    const binding = bind(grantProject(code));
    report.kitchen = binding.project;
    report.plans = binding.plans;
    report.grant = "approved";
    report.trail = path.join(binding.plans, plansPath("trail", table(table(doc.paths).shared).trail, binding.project));
  } catch (e) {
    refused(e);
  }
  report.cooks.working = working(code, now);
  return report;
}

export type TrailScope = { code: string; plans: string; project: string; namespace: string; trail: string };

/** Where a bound kitchen's trail rows go: the namespace and trail folder, as plans-relative paths. The broker checks
 *  the card and writes the row under the plans lock. */
export function trailScope(code: string, bind: (project: string) => Binding): TrailScope {
  const report = kitchenReport(code, bind);
  const [first] = report.problems;
  if (first) throw new Refused(first.code, first.reason, first.next);
  const project = report.kitchen!;
  return { code, plans: report.plans!, project, namespace: `.plans/${project}`, trail: path.relative(report.plans!, report.trail!) };
}

type Notice = { delivery: string; kind: "question" | "done" | "blocked"; card: string; text: string; session: string };
const DELIVERY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The notification records in this kitchen's executive chef journals, oldest journal first, in record order. */
function notices(code: string, sessions: string): Notice[] {
  const found: { at: number; items: Notice[] }[] = [];
  if (!fs.existsSync(sessions)) return [];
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
    if (ready.type !== "ready" || ready.grant !== "executive-chef" || ready.workspace !== code) continue;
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
 *  "needs you", done is a turn's stop with its line. It carries its delivery ID, though nodeterm's hook receiver
 *  today neither reads nor deduplicates it. */
function hook({ delivery, kind, card, text, session }: Notice) {
  const line = kind === "question" ? text : `${card} ${kind}: ${text}`;
  const payload = kind === "done"
    ? { hook_event_name: "Stop", session_id: session, last_assistant_message: line, delivery_id: delivery }
    : { hook_event_name: "Notification", session_id: session, notification_type: "elicitation_dialog", message: line, delivery_id: delivery };
  return { agent: "copilot" as const, payload };
}

/** Sends every notification the pane host has not acknowledged, oldest first. A delivery counts as sent only when
 *  nodeterm's hook receiver answers 2xx, its acknowledgement; a refusal, such as 403 for a forged node token, or no
 *  answer leaves it waiting for the next push. */
export async function push(code: string, sessions: string) {
  const sentDir = path.join(code, ".git", "jstack", "pushes");
  fs.mkdirSync(sentDir, { recursive: true, mode: 0o700 });
  const post = makePoster((ms) => AbortSignal.timeout(ms));
  const sent: string[] = [], waiting: string[] = [];
  for (const n of notices(code, sessions)) {
    const mark = path.join(sentDir, n.delivery);
    if (fs.existsSync(mark)) continue;
    if (post && (await post(hook(n)))) {
      fs.writeFileSync(mark, `${n.session}\n`);
      sent.push(n.delivery);
    } else waiting.push(n.delivery);
  }
  return { sent, waiting };
}
