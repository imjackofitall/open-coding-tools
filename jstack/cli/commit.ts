// jstack commit: each repo commits in its own way, and the way is data. kitchen.config's [commit] holds the
// message form, the types, which paths make which scope, the record paths that commit on their own, and the paths
// no agent commits. `plan` turns git's status and numstat into proposed commits, `apply` makes them through the
// repo's own hooks, and `learn` reads a [commit] off the repo's history for the chef to approve.
//
// The core is pure: parseStatus, parseNumstat, parseLog, readConfig, matches, fits, plan, learn and toToml take
// text or data and return data. git runs only in the shell at the bottom.
//
// Requirement: COMMIT-1 A path the repo holds back is never committed
// plan MUST put every changed path that matches [commit] never, git config jstack.commit.hold or a merge conflict
// under held and in no commit, and apply MUST refuse, committing nothing, a plan that names one.
// Scenario: WHEN .env and a held file change beside code THEN the plan holds them back and apply refuses a plan naming one.
// Relied on: COMMIT-1 a held path is in no commit, and apply refuses a plan that names one
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Types only, erased at run time: dashboard/core/ sits in a different place in jstack and in a kitchen.
import type * as BindingModule from "../dashboard/core/cards/binding.ts";
import { type ManagedDestinationStatus, managedDestinationStatus } from "./legacy-destination.ts";
import { q } from "./quote.ts";

export type Rule = { scope: string; paths: string[]; type?: string; form?: string };
export type CommitConfig = { form: string; types: string[]; never: string[]; record: Rule[]; scope: Rule[] };
export type Change = "added" | "modified" | "deleted";
export type Entry = { path: string; change: Change | "conflict"; tracked: boolean };
export type Stat = { added: number | null; deleted: number | null };
export type File = { path: string; change: Change } & Stat;
export type Commit = { kind: "scope" | "record" | "alone"; scope: string; type: string; message: string; flagged: boolean; paths: string[]; files: File[] };
export type Held = { path: string; why: "never" | "hold" | "conflict"; rule: string };
export type Plan = { commits: Commit[]; held: Held[] };
export type Logged = { subject: string; files: string[] };
type Err = { code: string; message: string; fix: string };
type Source = { source: string; readAt: string };
export type Result = { exit: number; data: Record<string, any> | null; errors: Err[]; sources: Source[] };

export const FILE = "kitchen.config";
/** git config's multi-valued key for the paths the chef is editing himself: local, shared by every station. */
export const HOLD = "jstack.commit.hold";
/** How many commits learn reads. */
export const LEARN_FROM = 300;
const FORMS = { typed: "{type}({scope}): {subject}", area: "{scope}: {subject}", free: "{subject}" } as const;
const CONVENTIONAL = ["feat", "fix", "docs", "chore", "refactor", "test", "perf", "build", "ci", "style", "revert"];
const NEVER = [".env*", "*.pem", "*.key", "*.p12", "id_rsa*", "id_ed25519*"];
// Files that hold code, so a label whose commits touch one is a scope of the code and not a record.
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|sh|py|rs|go|swift|c|cc|cpp|h|hpp|m|mm|java|kt|rb|css|scss|html|njk|vue|svelte|sql)$/;
const DOC = /\.(md|mdx|txt)$/;
const TEST = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[^/]+$/;
const SCOPE = /^[^\s():]+$/;
const GLOB = /[*?[{]/;

// --- git's output, read ---------------------------------------------------------------------------------

/** `git status --porcelain=v2 -z --untracked-files=all --no-renames`, one entry per path. */
export function parseStatus(z: string): Entry[] {
  const out: Entry[] = [];
  const parts = z.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    const f = rec.split(" ");
    if (rec[0] === "?") out.push({ path: rec.slice(2), change: "added", tracked: false });
    else if (rec[0] === "u") out.push({ path: f.slice(10).join(" "), change: "conflict", tracked: true });
    else if (rec[0] === "1" || rec[0] === "2") {
      const xy = f[1];
      out.push({ path: f.slice(rec[0] === "1" ? 8 : 9).join(" "), change: xy.includes("D") ? "deleted" : xy[0] === "A" ? "added" : "modified", tracked: true });
      // A rename's old path follows it: without --no-renames, it is a deletion of its own.
      if (rec[0] === "2") out.push({ path: parts[++i], change: "deleted", tracked: true });
    }
  }
  return out;
}

/** `git diff --numstat -z --no-renames`: lines added and deleted by path, null for a binary file. */
export function parseNumstat(z: string): Map<string, Stat> {
  const out = new Map<string, Stat>();
  for (const rec of z.split("\0")) {
    const [a, d, ...p] = rec.split("\t");
    if (p.length) out.set(p.join("\t"), { added: a === "-" ? null : Number(a), deleted: d === "-" ? null : Number(d) });
  }
  return out;
}

/** `git log -z --name-only --format=%x1e%s`: each commit's subject and the files it changed. */
export function parseLog(z: string): Logged[] {
  return z
    .split("\x1e")
    .slice(1)
    .map((rec) => {
      const [subject, ...files] = rec.split("\0");
      return { subject, files: files.map((f) => f.replace(/^\n/, "")).filter(Boolean) };
    });
}

// --- the convention -------------------------------------------------------------------------------------

/** A path pattern read as .gitignore reads one: a slash before the end anchors it at the repo's top, else it
 *  matches a name at any depth; a match on a folder takes everything under it. */
export function matches(pattern: string, p: string): boolean {
  const pat = pattern.replace(/\/+$/, "");
  const body = pat.replace(/^\/+/, "");
  const hit = (s: string) => (GLOB.test(body) ? path.posix.matchesGlob(s, body) : s === body);
  const segs = p.split("/");
  return pat.includes("/") ? segs.some((_, i) => hit(segs.slice(0, i + 1).join("/"))) : segs.some(hit);
}

function checkForm(form: unknown, where: string): string {
  if (typeof form !== "string") throw new Error(`${where} form is not a string`);
  const names = [...form.matchAll(/\{(\w*)\}/g)].map((m) => m[1]);
  const bad = names.find((n) => !["type", "scope", "subject"].includes(n));
  if (bad !== undefined) throw new Error(`${where} form has {${bad}}: it may hold only {type}, {scope} and {subject}`);
  if (names.filter((n) => n === "subject").length !== 1) throw new Error(`${where} form must hold {subject} once`);
  return form;
}

const strings = (v: unknown, where: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`${where} is not a list of strings`);
  return v;
};

/** [commit] from the parsed kitchen.config, or null when it has none. Throws naming what is wrong. Pure. */
function readConfig(doc: Record<string, unknown>): CommitConfig | null {
  const c = doc.commit as Record<string, unknown> | undefined;
  if (c === undefined) return null;
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error("[commit] is not a table");
  const extra = Object.keys(c).find((k) => !["form", "types", "never", "record", "scope"].includes(k));
  if (extra) throw new Error(`[commit] has ${extra}, which it does not read: form, types, never, record, scope`);
  const form = checkForm(c.form, "[commit]");
  const types = strings(c.types, "[commit] types");
  if (form.includes("{type}") && !types.length) throw new Error("[commit] form has {type}, so types must list them");
  const rules = (key: "record" | "scope"): Rule[] => {
    const list = c[key] ?? [];
    if (!Array.isArray(list)) throw new Error(`[commit] ${key} is not an array of tables: write [[commit.${key}]]`);
    return list.map((r: Record<string, unknown>, i) => {
      const where = `[[commit.${key}]] ${i + 1}`;
      const extra = Object.keys(r).find((k) => !["scope", "paths", "type", "form"].includes(k));
      if (extra) throw new Error(`${where} has ${extra}, which it does not read: scope, paths, type, form`);
      if (typeof r.scope !== "string" || !SCOPE.test(r.scope)) throw new Error(`${where} scope must be one word with no spaces, colons or brackets`);
      const paths = strings(r.paths, `${where} paths`);
      if (!paths.length) throw new Error(`${where} names no paths`);
      if (r.type !== undefined && (typeof r.type !== "string" || !types.includes(r.type))) throw new Error(`${where} type must be one of types`);
      const rule: Rule = { scope: r.scope, paths };
      if (r.type !== undefined) rule.type = r.type as string;
      if (r.form !== undefined) rule.form = checkForm(r.form, where);
      return rule;
    });
  };
  return { form, types, never: strings(c.never, "[commit] never"), record: rules("record"), scope: rules("scope") };
}

/** The form filled in. With no scope, `({scope})` and `{scope}: ` drop out. Pure. */
export function render(form: string, type: string, scope: string, subject: string): string {
  const f = scope ? form : form.replace("({scope})", "").replace("{scope}: ", "");
  return f.replace("{type}", () => type).replace("{scope}", () => scope).replace("{subject}", () => subject);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when the message's first line is written in the form, with one of the types. A scope may be left out
 *  where the form holds it in brackets, as conventional commits allow. Pure. */
export function fits(message: string, form: string, types: string[]): boolean {
  const line = message.split("\n")[0];
  const re = (f: string) =>
    new RegExp(
      `^${f
        .split(/(\{\w+\})/)
        .map((p) => (p === "{type}" ? `(?:${types.map(esc).join("|")})` : p === "{scope}" ? "[^\\s():]+" : p === "{subject}" ? "\\S.*" : esc(p)))
        .join("")}$`,
    );
  return [form, form.replace("({scope})", "")].some((f) => re(f).test(line));
}

// --- plan -----------------------------------------------------------------------------------------------

const VERB: Record<Change, string> = { added: "add", modified: "update", deleted: "remove" };

/** A subject that says only what the diff says: the agent rewrites it to say why, before apply. Pure. */
export function draftSubject(files: File[]): string {
  const verbs = new Set(files.map((f) => VERB[f.change]));
  const verb = verbs.size === 1 ? [...verbs][0] : "change";
  if (files.length === 1) return `${verb} ${files[0].path}`;
  const dirs = files.map((f) => f.path.split("/").slice(0, -1));
  let common = dirs[0];
  for (const d of dirs) common = common.slice(0, [...common, null].findIndex((s, i) => s !== d[i]));
  return `${verb} ${files.length} files${common.length ? ` in ${common.join("/")}` : ""}`;
}

function typeFor(paths: string[], rule: Rule | undefined, types: string[]): string {
  if (rule?.type) return rule.type;
  const all = (t: string, re: RegExp) => types.includes(t) && paths.every((p) => re.test(p));
  return all("docs", DOC) ? "docs" : all("test", TEST) ? "test" : (types[0] ?? "");
}

/**
 * The changed paths as commits, each one logical change in the repo's form. A record's paths commit together,
 * then each scope's; a path no rule places stands alone, flagged. Held paths go in no commit. Pure.
 */
export function plan(entries: Entry[], stats: Map<string, Stat>, config: CommitConfig, hold: string[]): Plan {
  const held: Held[] = [];
  const groups = new Map<string, { kind: Commit["kind"]; scope: string; rule?: Rule; files: File[] }>();
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const never = config.never.find((g) => matches(g, e.path));
    const mine = hold.find((g) => matches(g, e.path));
    if (e.change === "conflict") held.push({ path: e.path, why: "conflict", rule: "" });
    else if (never !== undefined) held.push({ path: e.path, why: "never", rule: never });
    else if (mine !== undefined) held.push({ path: e.path, why: "hold", rule: mine });
    if (e.change === "conflict" || never !== undefined || mine !== undefined) continue;
    const file: File = { path: e.path, change: e.change, ...(stats.get(e.path) ?? { added: null, deleted: null }) };
    const hit = (r: Rule) => r.paths.some((g) => matches(g, e.path));
    const record = config.record.find(hit);
    const scope = record ? undefined : config.scope.find(hit);
    const rule = record ?? scope;
    const kind = record ? "record" : scope ? "scope" : "alone";
    const key = `${kind}\0${rule?.scope ?? e.path}`;
    if (!groups.has(key)) groups.set(key, { kind, scope: rule?.scope ?? "", rule, files: [] });
    groups.get(key)!.files.push(file);
  }
  const rank = { scope: 0, record: 1, alone: 2 };
  const commits = [...groups.entries()]
    .sort(([a, x], [b, y]) => rank[x.kind] - rank[y.kind] || (a < b ? -1 : a > b ? 1 : 0))
    .map(([, g]) => {
      const paths = g.files.map((f) => f.path);
      const type = typeFor(paths, g.rule, config.types);
      const message = render(g.rule?.form ?? config.form, type, g.scope, draftSubject(g.files));
      return { kind: g.kind, scope: g.scope, type, message, flagged: g.kind === "alone", paths, files: g.files };
    });
  return { commits, held };
}

// --- learn ----------------------------------------------------------------------------------------------

type Label = { form: keyof typeof FORMS; type?: string; scope?: string };

/** What a subject's prefix says: `type(scope): `, a conventional `type: `, an `area: `, or nothing. Pure. */
export function label(subject: string): Label {
  const m = /^([a-z]+)(?:\(([^()\s]+)\))?!?: \S/.exec(subject);
  if (m && (m[2] || CONVENTIONAL.includes(m[1]))) return m[2] ? { form: "typed", type: m[1], scope: m[2] } : { form: "typed", type: m[1] };
  const a = /^([a-z0-9][a-z0-9._-]*): \S/.exec(subject);
  return a ? { form: "area", scope: a[1] } : { form: "free" };
}

/** The folders a file sits in, four deep at most, each with the name below it on the way to the file; and the
 *  file itself, with no name below, when it is that shallow. */
const prefixes = (f: string): [string, string][] => {
  const segs = f.split("/");
  const out = segs.slice(0, -1).slice(0, 4).map((_, i): [string, string] => [segs.slice(0, i + 1).join("/"), segs[i + 1]]);
  return segs.length <= 4 ? [...out, [f, ""]] : out;
};

const byCount = (m: Map<string, number>) => [...m.entries()].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([k]) => k);
const tally = <T>(xs: T[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<T, number>());
const under = (p: string, dir: string) => p.startsWith(`${dir}/`);

/** Scope tables in first-match order: a table goes before any table holding a folder above one of its paths. A
 *  cycle splits what is left into one table a path, deepest first. Pure. */
function ordered(rules: Map<string, string[]>): Rule[] {
  const left = [...rules.keys()].sort();
  const out: Rule[] = [];
  while (left.length) {
    const before = (a: string, b: string) => a !== b && rules.get(a)!.some((p) => rules.get(b)!.some((d) => under(p, d)));
    const next = left.find((a) => !left.some((b) => before(b, a)));
    if (next === undefined) {
      const rest = left.flatMap((s) => rules.get(s)!.map((p) => ({ scope: s, paths: [p] })));
      return [...out, ...rest.sort((x, y) => y.paths[0].split("/").length - x.paths[0].split("/").length || (x.paths[0] < y.paths[0] ? -1 : 1))];
    }
    out.push({ scope: next, paths: rules.get(next)! });
    left.splice(left.indexOf(next), 1);
  }
  return out;
}

/**
 * A [commit] read off history: the form most subjects use, the types they use, and which folders each scope
 * owns: the scope most of the scoped commits touching it name, in two or more commits and two in five. A folder
 * goes to a scope only once its commits touched two things in it, so one subfolder's history never claims its
 * siblings. A scope whose commits touch only prose and data is a record. Pure.
 */
export function learn(log: Logged[]): { config: CommitConfig; forms: Record<string, number> } {
  const labels = log.map((c) => ({ ...label(c.subject), files: c.files }));
  const forms = { typed: 0, area: 0, free: 0 };
  for (const l of labels) forms[l.form]++;
  const main = forms.typed >= forms.area && forms.typed >= forms.free ? "typed" : forms.area >= forms.free ? "area" : "free";
  const types = byCount(tally(labels.flatMap((l) => (l.type ? [l.type] : []))));

  type Vote = { commits: Set<number>; below: Set<string> };
  const votes = new Map<string, Map<string, Vote>>();
  labels.forEach((l, i) => {
    if (!l.scope) return;
    for (const [p, below] of l.files.flatMap(prefixes)) {
      const by = votes.get(p) ?? votes.set(p, new Map()).get(p)!;
      const v = by.get(l.scope) ?? by.set(l.scope, { commits: new Set(), below: new Set() }).get(l.scope)!;
      v.commits.add(i);
      v.below.add(below);
    }
  });
  const candidates: { path: string; scope: string }[] = [];
  for (const [p, by] of votes) {
    const total = [...by.values()].reduce((n, v) => n + v.commits.size, 0);
    const [top, next] = byCount(new Map([...by].map(([s, v]) => [s, v.commits.size])));
    const v = by.get(top)!;
    const n = v.commits.size;
    const wide = v.below.has("") || v.below.size >= 2;
    if (wide && n >= 2 && n / total >= 0.4 && (next === undefined || n > by.get(next)!.commits.size)) candidates.push({ path: p, scope: top });
  }
  candidates.sort((a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1));
  const kept: { path: string; scope: string }[] = [];
  for (const c of candidates) {
    const parent = kept.filter((k) => under(c.path, k.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (parent?.scope !== c.scope) kept.push(c);
  }
  const owned = new Map<string, string[]>();
  for (const k of kept) owned.set(k.scope, [...(owned.get(k.scope) ?? []), k.path]);

  const record: Rule[] = [];
  for (const [scope, paths] of [...owned].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const mine = labels.filter((l) => l.scope === scope);
    const files = mine.flatMap((l) => l.files);
    if (mine.length < 3 || files.some((f) => CODE.test(f))) continue;
    const rule: Rule = { scope, paths };
    const form = byCount(tally(mine.map((l) => l.form)))[0] as keyof typeof FORMS;
    const type = byCount(tally(mine.flatMap((l) => (l.type ? [l.type] : []))))[0];
    if (form !== main) rule.form = FORMS[form];
    if ((rule.form ?? FORMS[main]).includes("{type}") && type) rule.type = type;
    record.push(rule);
    owned.delete(scope);
  }
  const config: CommitConfig = { form: FORMS[main], types: FORMS[main].includes("{type}") || record.some((r) => r.type) ? types : [], never: NEVER, record, scope: ordered(owned) };
  return { config, forms };
}

const str = (s: string) => JSON.stringify(s);
const list = (xs: string[]) => `[${xs.map(str).join(", ")}]`;

/** [commit] as kitchen.config text, ready to append. Pure. */
export function toToml(c: CommitConfig, from: string): string {
  const head = [`# ${from}`, "[commit]", `form = ${str(c.form)}`, `types = ${list(c.types)}`, `never = ${list(c.never)}`];
  const table = (key: string, r: Rule) =>
    [`[[commit.${key}]]`, `scope = ${str(r.scope)}`, `paths = ${list(r.paths)}`, ...(r.type ? [`type = ${str(r.type)}`] : []), ...(r.form ? [`form = ${str(r.form)}`] : [])].join("\n");
  return [head.join("\n"), ...c.record.map((r) => table("record", r)), ...c.scope.map((r) => table("scope", r))].join("\n\n") + "\n";
}

// --- the shell ------------------------------------------------------------------------------------------

const HERE = fileURLToPath(import.meta.url);
const SELF = `bun --no-install --no-env-file ${q(path.join(path.dirname(HERE), "jstack.ts"))}`;
const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
const git = (top: string, ...args: string[]) => spawnSync("git", ["-C", top, "--literal-pathspecs", ...args], { encoding: "utf8", maxBuffer: 64 << 20 });

class Stop extends Error {
  exit: number;
  code: string;
  fix: string;
  constructor(exit: number, code: string, message: string, fix: string) {
    super(message);
    this.exit = exit;
    this.code = code;
    this.fix = fix;
  }
}

function top(cwd: string): string {
  const r = git(cwd, "rev-parse", "--show-toplevel");
  if (r.status !== 0) throw new Stop(2, "not-a-repo", `${cwd} is not in a git checkout`, `git -C ${q(cwd)} rev-parse --show-toplevel`);
  return r.stdout.trim();
}

/** A file in dashboard/core/: beside jstack's cli/, or in the kitchen's dashboard/. */
function dashboardCore(rel: string, code: string): string {
  const at = path.dirname(path.dirname(HERE));
  const file = [path.join(at, "dashboard"), path.join(path.dirname(at), "dashboard")].map((d) => path.join(d, "core", rel)).find((f) => fs.existsSync(f));
  if (!file) throw new Stop(2, code, `no dashboard/core/${rel} beside ${at}`, `${SELF} sync --from <jstack dir> --to <kitchen dir>`);
  return file;
}

/** The TOML reader the display uses. */
export async function toml(): Promise<(s: string) => Record<string, unknown>> {
  // Not a static import: the reader sits in a different place in jstack and in a kitchen.
  return (await import(pathToFileURL(dashboardCore("config.ts", "no-toml-reader")).href)).parse;
}

/** Refuses apply where a bound kitchen keeps its history: on its integration ref, which only land moves, and in a
 *  protected plans checkout, which only the Plans writer commits to. Any other branch commits as before. */
async function refuseBoundApply(root: string, destination: (root: string) => ManagedDestinationStatus) {
  const binding = (await import(pathToFileURL(dashboardCore("cards/binding.ts", "no-card-library")).href)) as typeof BindingModule;
  let integration: string | null;
  try {
    integration = binding.boundIntegrationRef(root);
  } catch (e) {
    throw new Stop(3, "binding-unreadable", `commit apply cannot tell whether this kitchen is bound: ${(e as Error).message}`, "Repair .git/jstack/binding.json with jstack binding commands");
  }
  const head = git(root, "symbolic-ref", "-q", "HEAD").stdout.trim();
  if (integration && head === integration)
    throw new Stop(3, "bound", `commit apply is refused on ${head}, the bound kitchen's integration ref. Commit on a slice branch; land moves the integration ref, from jstack level 3.`, `git -C ${q(root)} switch -c slice/<name>`);
  const d = destination(root);
  if (d.state === "protected" && d.destination.kind === "plans")
    throw new Stop(3, "protected-destination", `commit apply is refused in ${root}, a protected plans checkout. Write the bound plans with jstack plans write, or the kitchen display, from jstack level 1.`, "jstack plans write");
}

/** [commit] from kitchen.config's whole text, or null when it has none. Throws naming what is wrong. */
export async function fromText(text: string): Promise<CommitConfig | null> {
  return readConfig((await toml())(text));
}

async function config(root: string, sources: Source[]): Promise<CommitConfig> {
  const file = path.join(root, FILE);
  const learnFix = `${SELF} commit learn >> ${q(file)}`;
  if (!fs.existsSync(file)) throw new Stop(2, "no-kitchen-config", `${file} is missing`, learnFix);
  sources.push({ source: file, readAt: now() });
  let c: CommitConfig | null;
  try {
    c = await fromText(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e instanceof Stop) throw e;
    throw new Stop(2, "bad-config", `${FILE}: ${(e as Error).message}`, `$EDITOR ${q(file)}`);
  }
  if (!c) throw new Stop(2, "no-commit-config", `${FILE} has no [commit]: read one off this repo's history, check it, then add it`, learnFix);
  return c;
}

/** What is changed now, and the chef's held paths, from git. */
function changes(root: string, sources: Source[]) {
  const st = git(root, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames");
  if (st.status !== 0) throw new Stop(2, "no-status", st.stderr.trim(), `git -C ${q(root)} status`);
  // A repo with no commit yet has no HEAD to diff against, so its files have no line counts.
  const ns = git(root, "diff", "HEAD", "--numstat", "-z", "--no-renames");
  const hold = git(root, "config", "--get-all", HOLD).stdout.split("\n").filter(Boolean);
  sources.push({ source: `git -C ${root} status --porcelain=v2`, readAt: now() }, { source: `git -C ${root} diff HEAD --numstat`, readAt: now() });
  return { entries: parseStatus(st.stdout), stats: parseNumstat(ns.status === 0 ? ns.stdout : ""), hold };
}

type Planned = { message: string; paths: string[]; flagged?: boolean };

/** The plan apply makes: the one given (an edited `plan --json`), checked against what is changed now. */
function checked(given: Planned[], fresh: Plan, entries: Entry[], c: CommitConfig, root: string): Planned[] {
  const changed = new Set(entries.map((e) => e.path));
  const held = new Map(fresh.held.map((h) => [h.path, h]));
  const seen = new Set<string>();
  const forms = [c.form, ...c.record.flatMap((r) => (r.form ? [r.form] : []))];
  for (const p of given.flatMap((x) => x.paths)) {
    const h = held.get(p);
    if (h) throw new Stop(3, "held-path", `the plan commits ${p}, which is held back (${h.why}${h.rule ? `: ${h.rule}` : ""})`, `${SELF} commit plan`);
    if (!changed.has(p)) throw new Stop(3, "stale-plan", `the plan commits ${p}, which has no change now`, `${SELF} commit plan --json`);
    if (seen.has(p)) throw new Stop(3, "bad-plan", `the plan commits ${p} twice`, `${SELF} commit plan --json`);
    seen.add(p);
  }
  for (const x of given.filter((x) => !x.flagged)) {
    if (!forms.some((f) => fits(x.message, f, c.types)))
      throw new Stop(3, "bad-message", `"${x.message.split("\n")[0]}" is not in ${root}'s form, ${forms.join(" or ")}${c.types.length ? `, with a type from ${c.types.join(", ")}` : ""}`, `${SELF} commit plan --json`);
  }
  return given;
}

type Given = { message?: unknown; paths?: unknown; flagged?: unknown };
const isPlanned = (x: Given): x is Planned =>
  typeof x?.message === "string" && Array.isArray(x.paths) && x.paths.length > 0 && x.paths.every((p) => typeof p === "string");

function readPlan(file: string, sources: Source[]): Planned[] {
  let j: { data?: { commits?: unknown }; commits?: unknown } | null;
  try {
    j = JSON.parse(fs.readFileSync(file === "-" ? 0 : file, "utf8"));
  } catch (e) {
    throw new Stop(2, "bad-plan", `the plan cannot be read: ${(e as Error).message}`, `${SELF} commit plan --json`);
  }
  const commits = (j?.data ?? j)?.commits;
  if (!Array.isArray(commits) || !commits.every(isPlanned)) throw new Stop(2, "bad-plan", "the plan needs commits, each with a message and its paths", `${SELF} commit plan --json`);
  sources.push({ source: file === "-" ? "stdin" : file, readAt: now() });
  return commits.map((x) => ({ message: x.message, paths: x.paths, flagged: x.flagged === true }));
}

/** Each commit through git's own hooks, with explicit paths; the first refusal stops the rest. */
function make(root: string, todo: Planned[], entries: Entry[]) {
  const untracked = new Set(entries.filter((e) => !e.tracked).map((e) => e.path));
  const made: { sha: string; message: string; paths: string[] }[] = [];
  for (const [i, x] of todo.entries()) {
    const fresh = x.paths.filter((p) => untracked.has(p));
    // --only commits these paths as the working tree has them, and leaves anything else staged as it is; an
    // untracked path must be known to the index first.
    if (fresh.length) git(root, "add", "--intent-to-add", "--", ...fresh);
    const r = git(root, "commit", "--only", "-m", x.message, "--", ...x.paths);
    if (r.status !== 0) {
      if (fresh.length) git(root, "reset", "-q", "--", ...fresh);
      const why = `${r.stderr}\n${r.stdout}`.split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join("\n");
      return { made, refused: { ...x, why }, left: todo.slice(i + 1) };
    }
    made.push({ sha: git(root, "rev-parse", "HEAD").stdout.trim(), ...x });
  }
  return { made, refused: null, left: [] as Planned[] };
}

export type CommitArgs = { cwd?: string; plan?: string };

export async function commit(verb: string, a: CommitArgs = {}, destination: (root: string) => ManagedDestinationStatus = managedDestinationStatus): Promise<Result> {
  const sources: Source[] = [];
  const cwd = path.resolve(a.cwd ?? ".");
  try {
    const root = top(cwd);
    if (verb === "learn") {
      const r = git(root, "log", "--no-merges", `-n${LEARN_FROM}`, "-z", "--name-only", "--format=%x1e%s");
      sources.push({ source: `git -C ${root} log -n${LEARN_FROM}`, readAt: now() });
      const log = r.status === 0 ? parseLog(r.stdout) : [];
      if (!log.length) throw new Stop(2, "no-history", `${root} has no commits to learn from`, `git -C ${q(root)} log`);
      const { config: c, forms } = learn(log);
      const from = `How commits are written here, read from the last ${log.length} by \`jstack commit learn\`; check it, then keep it.`;
      return { exit: 0, data: { commits: log.length, forms, commit: c, toml: toToml(c, from) }, errors: [], sources };
    }
    // Before git status, which can refresh the index: apply writes nothing where a bound kitchen's history lives.
    if (verb === "apply") await refuseBoundApply(root, destination);
    const c = await config(root, sources);
    const { entries, stats, hold } = changes(root, sources);
    const p = plan(entries, stats, c, hold);
    const flagged = p.commits.filter((x) => x.flagged).flatMap((x) => x.paths);
    const unplaced = { code: "unplaced", message: `no rule places ${flagged.join(", ")}, so each stands alone and apply leaves it out`, fix: `$EDITOR ${q(path.join(root, FILE))}` };
    if (verb === "plan") return { exit: flagged.length ? 1 : 0, data: { form: c.form, ...p }, errors: flagged.length ? [unplaced] : [], sources };

    // apply
    const given = a.plan ? checked(readPlan(a.plan, sources), p, entries, c, root) : p.commits;
    const out = make(root, given.filter((x) => !x.flagged), entries);
    const left = [...given.filter((x) => x.flagged), ...out.left].flatMap((x) => x.paths);
    const data = { made: out.made, refused: out.refused, left };
    if (out.refused) {
      const head = out.refused.why.split("\n").at(-1);
      return { exit: 3, data, errors: [{ code: "commit-refused", message: `git refused "${out.refused.message.split("\n")[0]}": ${head}`, fix: `git -C ${q(root)} status --short` }], sources };
    }
    const lost = given.filter((x) => x.flagged).flatMap((x) => x.paths);
    if (lost.length) return { exit: 1, data, errors: [{ ...unplaced, message: `no rule places ${lost.join(", ")}, so apply left it out` }], sources };
    return { exit: 0, data, errors: [], sources };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return { exit: e.exit, data: null, errors: [{ code: e.code, message: e.message, fix: e.fix }], sources };
  }
}
