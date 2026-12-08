// A card: one markdown file, `.plans/<area>/cards/<ID>.md`. YAML front matter, then the human's own words.
// Read with the `yaml` package, so a human may write any YAML; written in one canonical form, so the page and
// jstack's CLI (jstack/cli/jstack.ts, which uses this library) write the same bytes for the same card. The form
// is set out in jstack/cli/fixtures/README.md, and the tests round-trip the cards there. In short: every key, in
// a fixed order; two-space indent; list items and claim/verified as block maps; `[]` for an empty list;
// text bare only when BARE allows it, else as JSON writes it; then `---`, a blank line and the body.
//
// Requirement: CARD-6 A card the library writes reads back byte for byte
// Reading a card the library wrote and writing it again MUST give the same bytes: its keys in their order, the
// quoting, the indent and blank lines, LF line endings, and the body to its last byte, with or without a last
// newline. The read SHALL give back every field as written, so a save's `was` and git's diff see only the change.
// Scenario: WHEN any card is written, read and written again THEN the file is unchanged.
// Scenario: WHEN the store writes an idea with suggestions, a merge, an archive, a size or a priority THEN it reads back.
// Relied on: CARD-6 any card, written, reads back and writes again byte for byte
// Relied on: CARD-6 every card shape the store writes reads back byte for byte
import { parse as parseYaml } from "yaml";

export const STATUSES = ["idea", "ready", "doing", "review", "done"] as const;
export type Status = (typeof STATUSES)[number];
/** How sure an agent is of its estimate, 1 (a guess that says so) to 5 (the same kind of work measured lately). */
export const CONFIDENCES = ["1", "2", "3", "4", "5"] as const;
export type Confidence = (typeof CONFIDENCES)[number];
/** P0 is the most urgent. The executive chef proposes one in a card's words; only the chef sets it. */
export const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export type Priority = (typeof PRIORITIES)[number];

export type Claim = { result: "pass" | "fail"; evidence: string; by: string; at: string; note: string | null };
export type Verdict = { result: "pass" | "fail"; by: string; at: string; note: string | null };
/** `why`: on a look check, the reason no command can prove it (CARD-7); written only when there is one. `check`: the
 *  ID of the kitchen check-list entry that proves it, and `slice` the slice it belongs to; each written only when set. */
export type Item = { id: string; text: string; how: "command" | "look"; command: string | null; why?: string; check?: string; slice?: string; claim: Claim | null; verified: Verdict | null };
/** A part of a card one cook works. `allocation`: the launch that took it, or null while open. */
export type Slice = { id: string; title: string; words: string; state: "open" | "taken"; allocation: string | null };
/** `kind`: a change to the card; a check the agent suggests as an acceptance item (accepting it makes it one); or
 *  new `words` for the card's body, which replace them when the chef accepts (the one text that may span lines).
 *  A check carries its metric, set by the agent: `how` it is proved, the `command` that proves it, or the chef
 *  looks when no command can (null on a change, and on a check written before checks carried one), saying `why`
 *  no command can (written only when there is a reason). `replaced`: an open suggestion its agent replaced with a
 *  newer set, closed so the chef never has to reject it. `kind`, `how` and `command` are optional only so a
 *  suggestion built in memory may leave them out; read and written, they are always there. */
export type Suggestion = {
  id: string;
  by: string;
  at: string;
  kind?: "change" | "check" | "words";
  text: string;
  how?: Item["how"] | null;
  command?: string | null;
  why?: string;
  state: "open" | "accepted" | "rejected" | "replaced";
};
export type Entry = { at: string; by: string; text: string };
/** A card's size, as makersketch sizes work (.plans/areas/estimation.md): `range` in % of the chef's weekly limit
 *  ("0.3-0.7", or one number), set by an agent with its `confidence` and the reason (`why`). The chef never sizes,
 *  but may change the range: then it is his, and `confidence` and `why` are null. The log keeps each estimate, so
 *  the actual can be set beside it later. */
export type Estimate = { range: string; confidence: Confidence | null; why: string | null; by: string; at: string };
/** `body`: the human's words after the front matter. `file`: the card's path, relative to the repo root. */
export const CARD_KINDS = ["feature", "bug", "security"] as const;
export type CardKind = typeof CARD_KINDS[number];

export type Card = {
  id: string;
  title: string;
  area: string;
  status: Status;
  kind?: CardKind;
  approvedAt?: string;
  owner: string;
  agent: string | null;
  agentModel?: string;
  agentRuntime?: string;
  estimate: Estimate | null;
  priority: Priority | null;
  created: string;
  updated: string;
  /** When the chef archived it, or null: an archived card keeps its file and its ID, off the lanes. */
  archived: string | null;
  acceptance: Item[];
  suggestions: Suggestion[];
  log: Entry[];
  body: string;
  /** The paths the card owns, repo-relative (a folder holds everything under it); the cards it waits on; and its
   *  slices. Each written only when set, so a card from before cards had them reads back unchanged. */
  owns?: string[];
  dependsOn?: string[];
  slices?: Slice[];
  file: string;
  /** In a bound kitchen, the blob the plans branch's tip holds it as: the version a write sends back. */
  version?: string;
};

/** A card's ID: the area's prefix, a hyphen and a number, e.g. PS-12. */
export const ID = /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/;
/** A slice's ID; a card's ID is one too, naming the slice of a card with no slices. */
export const SLICE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Why `p` is not a repo-relative path a card may own, or null. A path out of the repo would let a cook's reservation
 *  reach files no card can own. */
export function pathFault(p: unknown): string | null {
  if (typeof p !== "string" || !p) return "must be a path";
  if (p.includes("\n")) return "must be one line";
  if (p.startsWith("/")) return "must be relative to the repo, not absolute";
  if (p.split("/").some((s) => !s || s === "." || s === "..")) return "must name a path inside the repo, with no empty, . or .. part";
  return null;
}

// Checked by hand, not with zod: the page imports this file, and zod would add about 33 KB to it.
class Bad extends Error {}
type Obj = Record<string, unknown>;
// `size` was the chef's S, M or L before cards carried an estimate: still read, never written.
const KEYS = ["id", "title", "area", "status", "kind", "approvedAt", "owner", "agent", "agentModel", "agentRuntime", "estimate", "size", "priority", "created", "updated", "archived", "owns", "dependsOn", "slices", "acceptance", "suggestions", "log"];

function obj(v: unknown, at: string, keys: string[]): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Bad(`${at}: must be a map`);
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra) throw new Bad(`${at ? `${at}.` : ""}${extra}: is not a card field`);
  return v as Obj;
}
/** A one-line string; `null` allowed (and the default when missing) only if `nullable`. */
function str(o: Obj, k: string, at: string, nullable = false): string {
  const v = o[k];
  if ((v === null || v === undefined) && nullable) return null as unknown as string;
  if (typeof v !== "string" || !v) throw new Bad(`${at}${k}: must be ${nullable ? "text or null" : "text"}`);
  if (v.includes("\n")) throw new Bad(`${at}${k}: must be one line`);
  return v;
}
const maybe = (o: Obj, k: string, at: string) => str(o, k, at, true) as string | null;
function one<T extends string>(o: Obj, k: string, at: string, of: readonly T[], fallback?: T): T {
  const v = o[k] ?? fallback;
  if (!of.includes(v as T)) throw new Bad(`${at}${k}: must be one of ${of.join(", ")}`);
  return v as T;
}
function rows<T>(o: Obj, k: string, each: (v: unknown, at: string) => T): T[] {
  const v = o[k] ?? [];
  if (!Array.isArray(v)) throw new Bad(`${k}: must be a list`);
  return v.map((r, n) => each(r, `${k}.${n}`));
}
const RESULT = ["pass", "fail"] as const;
function claim(v: unknown, at: string): Claim | null {
  if (v === null || v === undefined) return null;
  const o = obj(v, at, ["result", "evidence", "by", "at", "note"]);
  const p = `${at}.`;
  return { result: one(o, "result", p, RESULT), evidence: str(o, "evidence", p), by: str(o, "by", p), at: str(o, "at", p), note: maybe(o, "note", p) };
}
function verdict(v: unknown, at: string): Verdict | null {
  if (v === null || v === undefined) return null;
  const o = obj(v, at, ["result", "by", "at", "note"]);
  const p = `${at}.`;
  return { result: one(o, "result", p, RESULT), by: str(o, "by", p), at: str(o, "at", p), note: maybe(o, "note", p) };
}
/** The reason on a look check, as a field to spread: none when it has none, so older cards read back unchanged. */
function why(o: Obj, at: string): { why?: string } {
  const w = maybe(o, "why", at);
  return w === null ? {} : { why: w };
}
function item(v: unknown, at: string): Item {
  const o = obj(v, at, ["id", "text", "how", "command", "why", "check", "slice", "claim", "verified"]);
  const p = `${at}.`;
  const of = o.slice === undefined ? {} : { slice: str(o, "slice", p) };
  if (of.slice !== undefined && !SLICE_ID.test(of.slice)) throw new Bad(`${p}slice: must be a slice ID`);
  return {
    id: str(o, "id", p),
    text: str(o, "text", p),
    how: one(o, "how", p, ["command", "look"] as const),
    command: maybe(o, "command", p),
    ...why(o, p),
    ...(o.check === undefined ? {} : { check: str(o, "check", p) }),
    ...of,
    claim: claim(o.claim, `${p}claim`),
    verified: verdict(o.verified, `${p}verified`),
  };
}
function owned(v: unknown, at: string): string {
  const why = pathFault(v);
  if (why) throw new Bad(`${at}: ${why}`);
  return v as string;
}
function cardId(v: unknown, at: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw new Bad(`${at}: must be a card ID like PS-12`);
  return v;
}
function slice(v: unknown, at: string): Slice {
  const o = obj(v, at, ["id", "title", "words", "state", "allocation"]);
  const p = `${at}.`;
  const id = str(o, "id", p);
  if (!SLICE_ID.test(id)) throw new Bad(`${p}id: must be a slice ID`);
  // A slice's words are its brief, so like a card's body they may span lines.
  if (typeof o.words !== "string" || !o.words.trim()) throw new Bad(`${p}words: must be text`);
  return { id, title: str(o, "title", p), words: o.words, state: one(o, "state", p, ["open", "taken"] as const), allocation: maybe(o, "allocation", p) };
}
function suggestion(v: unknown, at: string): Suggestion {
  const o = obj(v, at, ["id", "by", "at", "kind", "text", "how", "command", "why", "state"]);
  const p = `${at}.`;
  // A suggestion written before suggestions had a kind is a change; one written before checks had a metric has none.
  const kind = one(o, "kind", p, ["change", "check", "words"] as const, "change");
  if (kind === "words" && (typeof o.text !== "string" || !o.text.trim())) throw new Bad(`${p}text: must be text`);
  return {
    id: str(o, "id", p),
    by: str(o, "by", p),
    at: str(o, "at", p),
    kind,
    text: kind === "words" ? (o.text as string) : str(o, "text", p),
    how: o.how === null || o.how === undefined ? null : one(o, "how", p, ["command", "look"] as const),
    command: maybe(o, "command", p),
    ...why(o, p),
    state: one(o, "state", p, ["open", "accepted", "rejected", "replaced"] as const, "open"),
  };
}
function estimate(v: unknown): Estimate | null {
  if (v === null || v === undefined) return null;
  const o = obj(v, "estimate", ["range", "confidence", "why", "by", "at"]);
  const p = "estimate.";
  return { range: str(o, "range", p), confidence: o.confidence === null || o.confidence === undefined ? null : one(o, "confidence", p, CONFIDENCES), why: maybe(o, "why", p), by: str(o, "by", p), at: str(o, "at", p) };
}
function entry(v: unknown, at: string): Entry {
  const o = obj(v, at, ["at", "by", "text"]);
  const p = `${at}.`;
  return { at: str(o, "at", p), by: str(o, "by", p), text: str(o, "text", p) };
}
function front(v: unknown): Omit<Card, "body" | "file"> {
  const o = obj(v, "", KEYS);
  const id = str(o, "id", "");
  if (!ID.test(id)) throw new Bad("id: must look like PS-12");
  return {
    id,
    title: str(o, "title", ""),
    area: str(o, "area", ""),
    // Shaping was a lane once; refining now happens on the idea itself, so an old card reads as an idea.
    status: o.status === "shaping" ? "idea" : one(o, "status", "", STATUSES),
    ...(o.kind === undefined ? {} : { kind: one(o, "kind", "", CARD_KINDS) }),
    ...(o.approvedAt === undefined ? {} : { approvedAt: str(o, "approvedAt", "") }),
    owner: str(o, "owner", ""),
    agent: maybe(o, "agent", ""),
    ...(o.agentModel === undefined ? {} : { agentModel: str(o, "agentModel", "") }),
    ...(o.agentRuntime === undefined ? {} : { agentRuntime: str(o, "agentRuntime", "") }),
    estimate: estimate(o.estimate),
    // A card written before cards had a priority has none.
    priority: o.priority === null || o.priority === undefined ? null : one(o, "priority", "", PRIORITIES),
    created: str(o, "created", ""),
    updated: str(o, "updated", ""),
    // A card written before cards could be archived is not.
    archived: maybe(o, "archived", ""),
    ...(o.owns === undefined ? {} : { owns: rows(o, "owns", owned) }),
    ...(o.dependsOn === undefined ? {} : { dependsOn: rows(o, "dependsOn", cardId) }),
    ...(o.slices === undefined ? {} : { slices: slices(rows(o, "slices", slice)) }),
    acceptance: rows(o, "acceptance", item),
    suggestions: rows(o, "suggestions", suggestion),
    log: rows(o, "log", entry),
  };
}
function slices(all: Slice[]): Slice[] {
  const twice = all.find((s, n) => all.findIndex((t) => t.id === s.id) !== n);
  if (twice) throw new Bad(`slices: ${twice.id} is named twice`);
  return all;
}

export type Parsed = { ok: true; card: Card } | { ok: false; file: string; why: string };

/** A card from its file's text. Never throws: a bad card says why, naming the field. */
export function parseCard(text: string, file: string): Parsed {
  const bad = (why: string): Parsed => ({ ok: false, file, why });
  if (!text.startsWith("---\n")) return bad("does not start with a --- line");
  const close = /\n---(\n|$)/.exec(text.slice(3));
  if (!close) return bad("has no closing --- line");
  const end = close.index + 3;
  let yaml: unknown;
  try {
    yaml = parseYaml(text.slice(4, end + 1));
  } catch (e) {
    return bad(`front matter is not YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  let card: Omit<Card, "body" | "file">;
  try {
    card = front(yaml);
  } catch (e) {
    if (e instanceof Bad) return bad(e.message);
    throw e;
  }
  if (file.split("/").pop() !== `${card.id}.md`) return bad(`id ${card.id} does not match the file name`);
  // A check names a slice the card has; a card with no slices has one, named by the card's ID.
  const named = card.slices?.map((s) => s.id) ?? [card.id];
  const stray = card.acceptance.find((i) => i.slice !== undefined && !named.includes(i.slice));
  if (stray) return bad(`acceptance: ${stray.id} names slice ${stray.slice}, which ${card.id} does not have`);
  const rest = text.slice(end + 5);
  return { ok: true, card: { ...card, body: rest.startsWith("\n") ? rest.slice(1) : rest, file } };
}

const BARE = /^[A-Za-z][A-Za-z0-9 _.,/@+()'?!-]*$/;
const RESERVED = /^(null|true|false|yes|no|on|off|y|n)$/i;

/** One value in canonical form: bare when safe, else as JSON writes a string. */
export function scalar(v: string | null): string {
  if (v === null) return "null";
  return BARE.test(v) && !v.endsWith(" ") && !RESERVED.test(v) ? v : JSON.stringify(v);
}

/** A block map's lines at `indent` spaces; the first line's indent is left to the caller. */
const block = (rows: [string, string | null][], indent: number) => rows.map(([k, v], n) => `${n ? " ".repeat(indent) : ""}${k}: ${scalar(v)}\n`).join("");
const nested = (key: string, rows: [string, string | null][] | null) => `    ${key}:${rows ? `\n      ${block(rows, 6)}` : " null\n"}`;
const list = (key: string, items: string[]) => (items.length ? `${key}:\n${items.map((i) => `  - ${i}`).join("")}` : `${key}: []\n`);

/** A card in canonical form: the same card always gives the same bytes. */
export function serialiseCard(c: Card): string {
  const head = (keys: readonly (keyof Card)[]) => block(keys.map((k) => [k, c[k] as string | null]), 0);
  const e = c.estimate;
  const top =
    head(["id", "title", "area", "status", "owner", "agent"]) +
    (c.kind === undefined ? "" : head(["kind"])) +
    (c.approvedAt === undefined ? "" : head(["approvedAt"])) +
    (c.agentModel === undefined ? "" : `agentModel: ${scalar(c.agentModel)}\n`) +
    (c.agentRuntime === undefined ? "" : `agentRuntime: ${scalar(c.agentRuntime)}\n`) +
    `estimate:${e ? `\n  ${block([["range", e.range], ["confidence", e.confidence], ["why", e.why], ["by", e.by], ["at", e.at]], 2)}` : " null\n"}` +
    head(["priority", "created", "updated", "archived"]) +
    (c.owns === undefined ? "" : list("owns", c.owns.map((p) => `${scalar(p)}\n`))) +
    (c.dependsOn === undefined ? "" : list("dependsOn", c.dependsOn.map((d) => `${scalar(d)}\n`))) +
    (c.slices === undefined ? "" : list("slices", c.slices.map((s) => block([["id", s.id], ["title", s.title], ["words", s.words], ["state", s.state], ["allocation", s.allocation]], 4))));
  const items = c.acceptance.map(
    (i) =>
      block([["id", i.id], ["text", i.text], ["how", i.how], ["command", i.command], ...(i.why ? [["why", i.why] as [string, string]] : []), ...(i.check ? [["check", i.check] as [string, string]] : []), ...(i.slice ? [["slice", i.slice] as [string, string]] : [])], 4) +
      nested("claim", i.claim && [["result", i.claim.result], ["evidence", i.claim.evidence], ["by", i.claim.by], ["at", i.claim.at], ["note", i.claim.note]]) +
      nested("verified", i.verified && [["result", i.verified.result], ["by", i.verified.by], ["at", i.verified.at], ["note", i.verified.note]]),
  );
  const suggestions = c.suggestions.map((s) =>
    block([["id", s.id], ["by", s.by], ["at", s.at], ["kind", s.kind ?? "change"], ["text", s.text], ["how", s.how ?? null], ["command", s.command ?? null], ...(s.why ? [["why", s.why] as [string, string]] : []), ["state", s.state]], 4),
  );
  const log = c.log.map((e) => block([["at", e.at], ["by", e.by], ["text", e.text]], 4));
  return `---\n${top}${list("acceptance", items)}${list("suggestions", suggestions)}${list("log", log)}---\n\n${c.body}`;
}
