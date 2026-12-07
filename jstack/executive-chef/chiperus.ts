// What Chiperus's level-1 routes read from a kitchen, for the installed broker only. The owner's installed `jstack`
// (cli/go/project_chef.go) resolves the kitchen from its signed installation record, runs these through its bundled
// adapter (cli/project-read.ts) with a controlled environment, and does every write itself under its locks. Nothing
// here runs from a kitchen's checkout, and nothing here writes the plans. The switch and the cook counts are the
// broker's: at level 1 nothing is admitted, so it reports the switch off and no cooks.
import fs from "node:fs";
import path from "node:path";
import { parse } from "../dashboard/core/config.ts";

export type Problem = { code: string; reason: string; next: string };
export type Binding = { code: string; project: string; plans: string };
export type Report = {
  kitchen: string | null;
  checkout: string;
  grant: "approved" | "missing";
  plans: string | null;
  trail: string | null;
  cookLimit: number | null;
  parkMinutes: number | null;
  cookModel: string | null;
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

const RESERVED = ["menus", "approvals", "proposals", "reports", "cutover.json"];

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

/** The kitchen Chiperus would run in: its binding (supplied by the broker's check), settings and trail, with each
 *  problem that stops it starting. Reads only. */
export function kitchenReport(code: string, bind: (project: string) => Binding): Report {
  const problems: Problem[] = [];
  const report: Report = { kitchen: null, checkout: code, grant: "missing", plans: null, trail: null,
    cookLimit: null, parkMinutes: null, cookModel: null, problems };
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
