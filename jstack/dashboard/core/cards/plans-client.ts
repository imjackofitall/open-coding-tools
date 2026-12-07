// The kitchen display's writes to a bound kitchen's plans: each board action becomes one typed call, signed with the
// chef's key in the one envelope every chef write carries, and sent to jstack's broker as `jstack plans write`
// (specifications/jstack/api-contract.md, "Protected writes"). The envelope's bytes are the ones the broker checks:
// "jstack-chef-request-v1\0" and the RFC 8785 canonical JSON of {operation, destination, verb, request, time}
// (jstack/cli/go/chef_request.go). Server only.
import { spawn } from "node:child_process";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OWNER_HEADER } from "../writes.ts";
import { parseCard, type Card } from "./card.ts";
import { byArea } from "./deck.ts";
import { git, isOwner, keyDir } from "./proof.ts";
import { Refused, type Action } from "./rules.ts";

const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

/** RFC 8785 for what a request holds: objects, arrays, strings, booleans, null and safe integers. */
export function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`${value} has no canonical form here: send integers only`);
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    // JavaScript orders strings by UTF-16 code units, as RFC 8785 asks.
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  throw new Error(`a ${typeof value} has no canonical form`);
}

export type Envelope = { operation: string; destination: string; verb: string; request: unknown; time: number };

/** The wire form of one chef envelope, signed with the owner seed (hex). */
export function signEnvelope(seed: string, envelope: Envelope): string {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
  const payload = Buffer.concat([Buffer.from("jstack-chef-request-v1\0"), Buffer.from(canonical(envelope))]);
  return JSON.stringify({ envelope, signature: sign(null, payload, key).toString("hex") });
}

/** One typed mutation, as jstack/cli/CONTRACT.md "plans write" sets out. */
export type Mutation =
  | { kind: "card"; card: string; version: string; by: string; actions: Action[] }
  | { kind: "create"; by: string; card: { area: string; title: string; kind?: string; body?: string } };

export type Binding = { kitchen: string; namespace: string; plans_root: string; plans_branch: string };

/** The live binding of the checkout at `root`, or null when the kitchen is not bound. */
export function liveBinding(root: string): Binding | null {
  const dir = keyDir(root);
  if (!dir) return null;
  let record: { state?: string; binding?: Binding };
  try {
    record = JSON.parse(fs.readFileSync(path.join(dir, "binding.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return record.state === "live" && record.binding ? record.binding : null;
}

/** A card as the plans branch's tip holds it, with its version, the blob the writer checks. */
export function tipCard(b: Binding, id: string): { card: Card; version: string; path: string } {
  const listed = git(b.plans_root, ["ls-tree", "-r", "--name-only", b.plans_branch, "--", `.plans/${b.namespace}`]);
  const file = listed.stdout.split("\n").find((p) => p.endsWith(`/cards/${id}.md`));
  if (listed.status !== 0 || !file) throw new Refused(`${id} is not a card in this kitchen's plans`, "no-card");
  const version = git(b.plans_root, ["rev-parse", `${b.plans_branch}:${file}`]).stdout.trim();
  const parsed = parseCard(git(b.plans_root, ["cat-file", "blob", version]).stdout, file);
  if (!parsed.ok) throw new Refused(`${file} cannot be read: ${parsed.why}`, "bad-record");
  return { card: parsed.card, version, path: file };
}

// Every folder under .plans/<namespace>/ is a card area but the plans' own records.
const RECORDS = ["menus", "approvals", "proposals", "reports"];

/** Every card under .plans/<namespace>/<area>/cards/ as the plans branch's tip holds it, each with its blob as its
 *  version, read from Git's objects: the branch is the authority, never a checkout's files (R-PLANS-25). Null when the
 *  kitchen is not bound. A read without the chef's owner key is refused (R-PLANS-15). */
export type BoundDeck = { cards: Card[]; problems: { file: string; why: string }[] };
export function boundDeck(root: string, seed: string): BoundDeck | null {
  const b = liveBinding(root);
  if (!b) return null;
  if (!isOwner(root, seed)) throw new Refused("reading a bound kitchen's plans needs the chef's owner key", "not-owner");
  const prefix = `.plans/${b.namespace}/`;
  const listed = git(b.plans_root, ["ls-tree", "-r", "-z", b.plans_branch, "--", prefix]);
  if (listed.status !== 0) throw new Error(`cannot list ${b.plans_branch} in ${b.plans_root}: ${listed.stderr.trim()}`);
  // Each entry is "<mode> <type> <blob>\t<path>".
  const files = listed.stdout.split("\0").flatMap((entry) => {
    const [meta = "", file = ""] = entry.split("\t");
    const [, type, version = ""] = meta.split(" ");
    const [area = "", cards, name = "", ...deeper] = file.slice(prefix.length).split("/");
    return type === "blob" && cards === "cards" && name.endsWith(".md") && !deeper.length && !RECORDS.includes(area) ? [{ file, version }] : [];
  });
  const cards: Card[] = [];
  const problems: { file: string; why: string }[] = [];
  if (!files.length) return { cards, problems };
  // One cat-file for every blob, each answered as "<blob> blob <size>\n<bytes>\n"; sizes count bytes.
  const batch = git(b.plans_root, ["cat-file", "--batch"], `${files.map((f) => f.version).join("\n")}\n`);
  if (batch.status !== 0) throw new Error(`cannot read the cards at ${b.plans_branch}: ${batch.stderr.trim()}`);
  const bytes = Buffer.from(batch.stdout);
  let at = 0;
  for (const { file, version } of files) {
    const header = bytes.indexOf(10, at);
    const size = Number(bytes.subarray(at, header).toString().split(" ")[2]);
    const parsed = parseCard(bytes.subarray(header + 1, header + 1 + size).toString(), file);
    at = header + 2 + size;
    if (parsed.ok) cards.push({ ...parsed.card, version });
    else problems.push({ file, why: parsed.why });
  }
  return { cards: cards.sort(byArea), problems };
}

/** GET /api/cards: a bound kitchen's cards for the page, which sends the owner key as every write does. The stream
 *  holds no key, so in a bound kitchen this is the board's only source of cards. */
export function cardsGet(root: string) {
  return async function GET(request: Request): Promise<Response> {
    const headers = { "Cache-Control": "no-store" };
    try {
      const deck = boundDeck(root, request.headers.get(OWNER_HEADER) ?? "");
      if (!deck) return Response.json({ ok: false, why: "this kitchen is not bound: its board is in the stream" }, { status: 404, headers });
      return Response.json({ ok: true, ...deck }, { headers });
    } catch (e) {
      if (e instanceof Refused) return Response.json({ ok: false, why: e.message }, { status: 403, headers });
      throw e;
    }
  };
}

/** The CLI envelope `jstack plans write --json` answers. */
export type BrokerAnswer = { exit: number; data: unknown; errors: { code: string; message: string }[] };
/** Runs `jstack plans write --signed -` and answers its CLI envelope. The installed launcher is the broker. */
export type Broker = (root: string, signed: string) => Promise<BrokerAnswer>;
export const installedBroker: Broker = (root, signed) =>
  // The dashboard's TypeScript library predates Promise.withResolvers.
  new Promise<BrokerAnswer>((resolve, reject) => {
    const exe = path.join(os.homedir(), "Library", "Application Support", "jstack", "bin", "jstack");
    const child = spawn(exe, ["plans", "write", "--signed", "-", "--json"], { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`jstack plans write answered ${JSON.stringify(out)}`));
      }
    });
    child.stdin.end(signed);
  });

/** Sends one typed call for the board, signed with `seed`, and answers the cards it names as the tip now holds them,
 *  each with its version. `operation` is the ID the page chose, so a resent action is a repeat, not a second write. */
export async function plansWrite(root: string, seed: string, b: Binding, mutations: Mutation[], operation: string = randomUUID(), broker: Broker = installedBroker, now = Date.now()): Promise<Card[]> {
  const signed = signEnvelope(seed, { operation, destination: b.kitchen, verb: "plans write", request: { mutations }, time: Math.floor(now / 1000) });
  const answer = await broker(root, signed);
  if (answer.exit !== 0) {
    const [first] = answer.errors;
    throw new Refused(first?.message ?? "jstack plans write refused the change", first?.code);
  }
  const ids = mutations.flatMap((m) => (m.kind === "card" ? [m.card] : []));
  const events = (answer.data as { events?: { subject: string; outcome: string }[] })?.events ?? [];
  for (const e of events) if (e.outcome === "created") ids.push(e.subject);
  return [...new Set(ids)].map((id) => {
    const { card, version } = tipCard(b, id);
    return { ...card, version };
  });
}
