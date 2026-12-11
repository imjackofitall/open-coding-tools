#!/usr/bin/env -S bun --no-install --no-env-file
// Native verbs run the installed jstack binary. This entry also hosts the named Bun commands.
// CONTRACT.md holds each verb's arguments, envelope and exit codes.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
// Types only, erased at run time, so the paths need not hold in a kitchen (cardLibrary finds the files).
import type * as CardModule from "../dashboard/core/cards/card.ts";
import type { Card } from "../dashboard/core/cards/card.ts";
import type * as RulesModule from "../dashboard/core/cards/rules.ts";
import type { Action, Check } from "../dashboard/core/cards/rules.ts";
import type * as StoreModule from "../dashboard/core/cards/store.ts";
import type * as BindingModule from "../dashboard/core/cards/binding.ts";
import type * as PlansModule from "../dashboard/core/cards/plans-client.ts";
import { finishedCookNodes, NodetermError, nodeterm, tidy } from "../executive-chef/canvas.ts";
import { LANES, landings, launchCard, mainRoot, ORCH, passes } from "../executive-chef/kitchen.ts";
import { lineCheck, table } from "../executive-chef/line-check.ts";
import { lintCard } from "./card-lint.ts";
import { commit } from "./commit.ts";
import { docCheck, docRender, docShow } from "./doc.ts";
import { isMain, nativeInstall, nativeTool, ownerSeed } from "./entry.ts";
import { legacyLandingRefusal, type LegacyLandingFence } from "./legacy-destination.ts";
import { q } from "./quote.ts";
import { leaseName, stationName, tryStationLock } from "./station-lock.ts";
import { type At, gitNoRecurse as gitAt, keepWorktrees, landable, linkPrivate, moveMain, noRecurseIn, repointed, submodulesOf, toMain } from "./submodule.ts";

const DONE = 0;
const ISSUES = 1;
const COULD_NOT_RUN = 2;
const REFUSED = 3;
const HERE = fileURLToPath(import.meta.url);

const SELF = `bun --no-install --no-env-file ${q(HERE)}`;

type Err = { code: string; message: string; fix: string };
type Source = { source: string; readAt: string };
type Data = Record<string, any>;
export type Envelope = { verb: string; exit: number; ok: boolean; data: Data | null; errors: Err[]; sources: Source[] };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
const envelope = (verb: string, exit: number, data: Data | null, errors: Err[], sources: Source[]): Envelope => ({ verb, exit, ok: exit === DONE, data, errors, sources });
const err = (code: string, message: string, fix: string): Err => ({ code, message, fix });
const isFile = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

const dumps = (v: unknown) => JSON.stringify(v, null, 2).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

// Also used by the synced omp extension tests.
export function sync(srcDir: string, kitchenDir: string, allowUncommitted = false, dryRun = false): Envelope {
  const cmd = nativeTool("jstack", HERE);
  const p = spawnSync(cmd, [
    "sync", "--from", srcDir, "--to", kitchenDir, "--json",
    ...(allowUncommitted ? ["--allow-uncommitted"] : []), ...(dryRun ? ["--dry-run"] : []),
  ], { encoding: "utf8" });
  if (!p.stdout) throw new Error(p.error ? nativeInstall(cmd) : p.stderr.trim());
  return JSON.parse(p.stdout) as Envelope;
}

// --- card

// Requirement: FIX-1 A refusal's fix line is a command that would succeed
// A card refusal's fix line SHALL be the next command to run, one that succeeds as things stand, and MUST NOT be the
// refused command again: it is the step that clears the refusal (bring an archived card back, take a ready card, see
// the uncommitted edits, undo the later change first), or, when no command clears it, the one that shows the card as
// it is now. A file or folder that cannot be read gets the command that lists the nearest one there.
// Scenario: WHEN card edit names an archived card, a check it does not have or a suggestion that is no check THEN each fix line exits 0, and once the card is brought back the edit goes through.
// Scenario: WHEN an agent claims a ready card it has not taken, or the chef changes a card with uncommitted edits THEN the fix takes the card, or shows the edits.
// Relied on: FIX-1 every refusal's fix line is a command that would succeed, never the refused one
class CardError extends Error {
  code: string;
  fix: string;
  constructor(code: string, message: string, fix = "") {
    super(message);
    this.code = code;
    this.fix = fix;
  }
}
// A bound kitchen's refusals are refusals too: a CLI refusal exits 3 (api-contract.md, the CLI envelope).
const BINDING_REFUSALS = ["bound", "revoked", "cutover", "binding-unreadable"];
const REFUSALS = ["not-ready", "not-taken", "not-yours", "verified", "unclaimed", "not-doing", "archived", "card-locked", "card-changed", "card-dirty", "commit-refused", "self-verify", "not-landed", "untasted", "refused", "owner-needed", "not-owner", ...BINDING_REFUSALS];

type Lib = { card: typeof CardModule; rules: typeof RulesModule; store: typeof StoreModule; plans: typeof PlansModule };
let lib: Lib;

/** Each needs --chef (CARD-5). */
const CHEF_VERBS = ["merge", "move", "edit", "archive", "priority", "size", "split", "decide", "approve", "undo"];
async function cardLibrary(): Promise<Lib> {
  const top = path.dirname(path.dirname(HERE));
  const dash = [path.join(top, "dashboard"), path.join(path.dirname(top), "dashboard")].find((d) => isFile(path.join(d, "core", "cards", "store.ts")));
  if (!dash) throw new CardError("no-card-library", `no dashboard/core/cards/ beside ${top}`, `${SELF} sync --from <jstack dir> --to <kitchen dir>`);
  const load = (f: string) => import(pathToFileURL(path.join(dash, "core", "cards", f)).href);
  try {
    const [card, rules, store, plans] = await Promise.all([load("card.ts"), load("rules.ts"), load("store.ts"), load("plans-client.ts")]);
    return { card, rules, store, plans };
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ERR_MODULE_NOT_FOUND")) throw e;
    throw new CardError("no-card-library", `the card library cannot load: ${e.message.split("\n")[0]}`, `npm --prefix ${q(dash)} install`);
  }
}

/** The executive chef's owner key seed, from jstack's owner-key helper, which asks the chef for his fingerprint.
 *  An object, so a test replaces `read` and never reaches the chef's key. */
export const ownerKeychain = {
  read(account: string): string {
    try {
      return ownerSeed(account);
    } catch (e) {
      throw new CardError("no-owner-key", `no owner key for ${account}, so the plans were not read: ${(e as Error).message}`);
    }
  },
};

// The station verbs and open-cook are synchronous at their check, so they load the binding rules with require from
// wherever cardLibrary looks.
let bindingLib: typeof BindingModule | undefined;
export function bindingLibrary(): typeof BindingModule {
  const top = path.dirname(path.dirname(HERE));
  const dash = [path.join(top, "dashboard"), path.join(path.dirname(top), "dashboard")].find((d) => isFile(path.join(d, "core", "cards", "binding.ts")));
  if (!dash) throw new StationError(COULD_NOT_RUN, "no-card-library", `no dashboard/core/cards/ beside ${top}`, `${SELF} sync --from <jstack dir> --to <kitchen dir>`);
  return (bindingLib ??= createRequire(import.meta.url)(path.join(dash, "core", "cards", "binding.ts")));
}

const summary = (c: Card, rel: string) => ({
  id: c.id,
  title: c.title,
  area: c.area,
  status: c.status,
  kind: c.kind,
  approvedAt: c.approvedAt,
  owner: c.owner,
  agent: c.agent,
  agentModel: c.agentModel,
  estimate: c.estimate,
  priority: c.priority,
  updated: c.updated,
  archived: c.archived,
  path: rel,
  acceptance: { items: c.acceptance.length, claimed: c.acceptance.filter((i) => i.claim).length, verified: c.acceptance.filter((i) => i.verified?.result === "pass").length },
});

const order = (rel: string): [string, string, number] => {
  const id = path.basename(rel, ".md");
  const cut = id.lastIndexOf("-");
  return [rel.split("/")[1], id.slice(0, cut), Number(id.slice(cut + 1))];
};
const byOrder = (a: string, b: string) => {
  const [x, y] = [order(a), order(b)];
  return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] - y[2];
};

function find(root: string, id: string, fix: (rest: string) => string, unique = false): string {
  if (!lib.card.ID.test(id)) throw new CardError("bad-id", `${id} is not a card id (like PS-12)`, fix("card list"));
  const plans = fs.statSync(path.join(root, ".plans"), { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(path.join(root, ".plans"), { withFileTypes: true }) : [];
  const areas = plans.filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const holds = (area: string) => isFile(path.join(root, ".plans", area, "cards", `${id}.md`));
  const area = areas.find(holds);
  if (!area) throw new CardError("no-card", `no card ${id} under .plans/*/cards/`, fix("card list"));
  if (unique && areas.some((a) => a !== area && holds(a)))
    throw new CardError("duplicate-card", `${id} is in more than one card area; fix the duplicate before linting it`, fix("card list"));
  return `.plans/${area}/cards/${id}.md`;
}

export type CardArgs = {
  id?: string;
  item?: string;
  text?: string[];
  agent?: string;
  model?: string;
  result?: string;
  evidence?: string;
  note?: string;
  ready?: boolean;
  title?: string;
  body?: string;
  priority?: string;
  slice?: string[];
  checks?: Check[];
  estimate?: string;
  confidence?: string;
  why?: string;
  metrics?: Metric[];
  words?: string;
  chef?: string;
  owner?: string;
  back?: boolean;
  keep?: string;
  at?: string;
};
type Metric = { check: string; how?: string; command?: string; why?: string };

const slicesOf = (slice: string[]) => `## Slices\n\n${slice.map((s) => `- ${s.trim()}`).join("\n")}`;
const SLICES = /^## Slices\n\n(?:- .*(?:\n|$))*/m;

function proposal(a: CardArgs): string {
  const parts = [a.body?.trim(), a.slice?.length ? slicesOf(a.slice) : "", a.priority ? `Proposed priority: ${a.priority}. The chef sets it.` : ""].filter(Boolean);
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

/** --slice alone replaces only the card's slices section. */
function suggestedWords(a: CardArgs, body: string): string {
  if (a.words !== undefined) return proposal({ body: a.words, slice: a.slice });
  const section = `${slicesOf(a.slice ?? [])}\n`;
  return SLICES.test(body) ? body.replace(SLICES, section) : `${body.trimEnd()}${body.trim() ? "\n\n" : ""}${section}`;
}

// Requirement: CARD-8 A cook's card verbs reach the kitchen's cards from its station
// A card verb run with no --kitchen SHALL work the cards of the kitchen it runs in: from inside a station, the
// main checkout's, as the cards live in .plans/, which git ignores, so no station has them.
// Scenario: WHEN a cook runs card show from its station THEN it reads the card in the main checkout.
// Relied on: CARD-8 card show and log from a station work the main checkout's cards
function hereKitchen(cwd: string): string {
  const r = gitAt(cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
  if (r.status !== 0) return cwd;
  const [tree, common] = r.stdout.trim().split("\n");
  const main = path.dirname(common);
  if (path.basename(common) !== ".git" || tree === main) return cwd;
  return path.join(main, path.relative(tree, fs.realpathSync(cwd)));
}

export async function card(verb: string, kitchen: string, a: CardArgs): Promise<Envelope> {
  const root = kitchen === "." ? hereKitchen(process.cwd()) : path.resolve(kitchen);
  const name = `card ${verb}`;
  const sources: Source[] = [];
  const fix = (rest: string) => `${SELF} ${rest}${kitchen === "." ? "" : ` --kitchen ${q(kitchen)}`}`;
  try {
    lib ??= await cardLibrary();
    const lint = (c: Card) => lintCard(c, lib.rules.CHECKS).map(({ code, message }) =>
      err(code, `${c.file}: ${message}`, fix(`card suggest ${q(c.id)} --help`)));
    const written = (c: Card, did: string, check: boolean) => {
      const warnings = check ? lint(c) : [];
      return envelope(name, DONE, { ...summary(c, c.file), did, ...(warnings.length ? { lint: warnings } : {}) }, [], sources);
    };
    // Requirement: CARD-10 A card write in a bound kitchen is refused for its binding
    // Every card verb that writes SHALL refuse a bound kitchen by its binding before it looks for the card, since the
    // cutover takes the old .plans/ away, and MUST NOT tell the writer the card is missing.
    // Scenario: WHEN a live kitchen has no .plans/ folder and card move runs THEN it is refused as bound.
    // Relied on: CARD-10 after the cutover took the old board away, card move names the binding, not a missing card
    if (!["list", "lint", "show"].includes(verb)) lib.store.refuseBoardWrite(root);
    // A bound kitchen's cards are its plans branch's, read as the chef with his owner key, the display's reader
    // (R-PLANS-21): its in-repo board is retired.
    if (verb === "list" && lib.plans.liveBinding(root)) {
      const again = fix("card list --owner <ACCOUNT>");
      if (!a.owner) throw new CardError("owner-needed", "card list in a bound kitchen reads its plans as the executive chef: name the Keychain account of his owner key with --owner ACCOUNT", again);
      let deck: PlansModule.BoundDeck;
      try {
        deck = lib.plans.boundDeck(root, ownerKeychain.read(a.owner))!;
      } catch (e) {
        throw e instanceof lib.rules.Refused ? new CardError(e.code ?? "not-owner", `${a.owner}'s Keychain key is not this kitchen's owner key`, again) : e;
      }
      for (const c of deck.cards) sources.push({ source: c.file, readAt: now() });
      const errors = deck.problems.map((p) => err("bad-card", `${p.file}: ${p.why}`, again));
      const rows = deck.cards.filter((c) => !a.ready || (c.status === "ready" && !c.archived)).map((c) => ({ ...summary(c, c.file), version: c.version }));
      return envelope(name, errors.length ? ISSUES : DONE, { cards: rows }, errors, sources);
    }
    if (verb === "list" || (verb === "lint" && !a.id)) {
      const { cards, problems } = await lib.store.loadCards(root);
      const read = [...cards.map((c) => c.file), ...problems.map((p) => p.file)].filter((f) => lib.card.ID.test(path.basename(f, ".md"))).sort(byOrder);
      for (const f of read) sources.push({ source: f, readAt: now() });
      const errors = problems
        .filter((p) => lib.card.ID.test(path.basename(p.file, ".md")))
        .sort((x, y) => byOrder(x.file, y.file))
        .map((p) => err("bad-card", `${p.file}: ${p.why}`, `git diff -- ${q(p.file)}`));
      if (verb === "lint") {
        for (const c of cards.sort((x, y) => byOrder(x.file, y.file))) errors.push(...lint(c));
        return envelope(name, errors.length ? ISSUES : DONE, { checked: read.length }, errors, sources);
      }
      const rows = cards
        .sort((x, y) => byOrder(x.file, y.file))
        .filter((c) => !a.ready || (c.status === "ready" && !c.archived))
        .map((c) => summary(c, c.file));
      return envelope(name, errors.length ? ISSUES : DONE, { cards: rows }, errors, sources);
    }
    if (verb === "propose") {
      const who = a.agent?.trim() ?? "";
      if (!who || /[\r\n]/.test(who)) throw new CardError("bad-text", "the agent's name must be one line of text", fix("card propose --help"));
      const estimate = a.estimate === undefined ? undefined : { range: a.estimate, confidence: a.confidence as CardModule.Confidence | undefined, why: a.why };
      const c = await lib.store.create(root, { area: a.id ?? "", title: a.title ?? "", body: proposal(a), checks: a.checks, estimate }, { kind: "agent", name: who });
      sources.push({ source: c.file, readAt: now() });
      return written(c, c.log[0].text, true);
    }
    if (CHEF_VERBS.includes(verb)) {
      const chef = a.chef?.trim() ?? "";
      if (!chef || /[\r\n]/.test(chef)) throw new CardError("bad-text", "the executive chef's name must be one line of text", fix(`card ${verb} --help`));
      const who = { kind: "chef" as const, name: chef };
      const many = (cards: Card[]) => {
        for (const c of cards) sources.push({ source: c.file, readAt: now() });
        return envelope(name, DONE, { cards: cards.map((c) => summary(c, c.file)), did: cards.map((c) => `${c.id} ${c.log[c.log.length - 1].text}`).join("; ") }, [], sources);
      };
      // A refused undo's fix is the later undo it names (FIX-1).
      if (verb === "undo")
        return many(
          await lib.store.undo(root, a.id ?? "", who).catch((e) => {
            throw e instanceof lib.rules.Refused && e.first ? new CardError(e.code ?? "refused", e.message, fix(`card undo ${e.first} --chef ${q(chef)}`)) : e;
          }),
        );
      const id = a.id as string;
      const rel = find(root, id, fix);
      sources.push({ source: rel, readAt: now() });
      if (verb === "merge") return many(await lib.store.merge(root, id, (find(root, a.item ?? "", fix), a.item as string), who));
      const was = await lib.store.loadCard(root, id);
      if (verb === "split")
        return many(await lib.store.split(root, id, { title: a.title ?? "", body: a.words ?? "", keep: a.keep === undefined ? undefined : { was: was.body, to: a.keep } }, who));
      const to = a.item ?? "";
      const choose = (what: string, from: readonly string[]) => {
        if (!from.includes(to)) throw new CardError("bad-text", `${to} is not a ${what}: choose from ${from.join(", ")}`, fix(`card ${verb} --help`));
      };
      if (verb === "move") choose("lane", lib.card.STATUSES);
      if (verb === "priority") choose("priority", [...lib.card.PRIORITIES, "none"]);
      // Both forms are in use.
      const verdict = ({ accept: "accepted", accepted: "accepted", reject: "rejected", rejected: "rejected" } as const)[a.text?.[1] ?? ""];
      if (verb === "decide" && !verdict) throw new CardError("bad-text", "say accept, accepted, reject or rejected", fix("card decide --help"));
      const metrics: Action[] = (a.metrics ?? []).map((m) => {
        const how = m.how ?? (m.command !== undefined ? "command" : undefined);
        if (!how) throw new CardError("bad-text", `say how ${m.check} is proved: --how command, test or look`, fix("card edit --help"));
        return { do: "metric", check: m.check, how: how === "look" ? "look" : "command", command: m.command ?? null, why: m.why };
      });
      const actions: Action[] =
        verb === "move"
          ? [{ do: "move", to: to as CardModule.Status }]
          : verb === "edit"
            ? [...(a.title !== undefined ? [{ do: "edit" as const, field: "title" as const, was: was.title, to: a.title }] : []), ...(a.words !== undefined ? [{ do: "edit" as const, field: "body" as const, was: was.body, to: a.words }] : []), ...metrics]
            : verb === "archive"
              ? [{ do: "archive", archived: !a.back }]
              : verb === "priority"
                ? [{ do: "priority", priority: to === "none" ? null : (to as CardModule.Priority) }]
                : verb === "size"
                  ? [{ do: "estimate", range: to }]
                  : verb === "approve"
                    ? [{ do: "approve" }]
                    : [{ do: "decide", suggestion: to, state: verdict! }];
      const c = await lib.store.change(root, id, actions, who);
      return written(c, c.log.slice(was.log.length).map((l) => l.text).join("; "), verb === "edit");
    }
    const id = a.id as string;
    const rel = find(root, id, fix, verb === "lint");
    sources.push({ source: rel, readAt: now() });
    const seen = await lib.store.loadCard(root, id);
    if (verb === "lint") {
      const errors = lint(seen);
      return envelope(name, errors.length ? ISSUES : DONE, { checked: 1 }, errors, sources);
    }
    if (verb === "show") {
      const { file: _, ...c } = seen;
      return envelope(name, DONE, { ...c, path: rel }, [], sources);
    }
    if (verb === "verify") return await verify(root, seen, a, fix, sources);

    // These checks run under the card's lock, on the card as it is then.
    const line = (text: string | undefined, what: string) => {
      if (!text?.trim() || /[\r\n]/.test(text)) throw new CardError("bad-text", `${what} must be one line of text`);
      return text.trim();
    };
    const working = (c: Card) => {
      if (!["doing", "review"].includes(c.status) || !c.agent)
        throw new CardError("not-taken", `${c.id} is ${c.status}; take it first`, fix(c.status !== "ready" ? `card show ${c.id}` : `card take ${c.id} ${a.agent ? `--agent ${q(a.agent)}` : "--help"}`));
      if (c.agent !== who) throw new CardError("not-yours", `${c.id} is ${c.agent}'s card`, fix("card list --ready"));
    };
    const item = (c: Card) => {
      const i = c.acceptance.find((x) => x.id === a.item);
      if (!i) throw new CardError("no-item", `${c.id} has no acceptance item ${a.item}`, fix(`card show ${c.id}`));
      return i;
    };
    const by = (c: Card) => {
      if (!(a.agent || c.agent)) throw new CardError("no-agent", `${c.id} has no agent; say who you are`, fix(`card ${verb} ${c.id} --agent <name> <text>`));
      line(a.agent || c.agent || "", "the agent's name");
      if ((a.agent || c.agent)?.trim() !== who) throw new CardError("not-yours", `${c.id} is ${c.agent}'s card`, fix("card list --ready"));
    };
    const words = (a.text ?? []).join(" ");
    const who = (verb === "take" ? a.agent?.trim() : verb === "suggest" || verb === "log" ? (a.agent || seen.agent)?.trim() : a.agent || seen.agent) ?? "";
    const plans: Record<string, { check: (c: Card) => void; action: Action }> = {
      take: {
        check: (c) => {
          if (c.status !== "ready") throw new CardError("not-ready", `${c.id} is ${c.status}; agents take only ready cards`, fix("card list --ready"));
          line(a.agent, "the agent's name");
        },
        action: { do: "move", to: "doing" },
      },
      claim: {
        check: (c) => {
          working(c);
          const i = item(c);
          if (i.verified?.result === "pass") throw new CardError("verified", `${a.item} is already verified pass by ${i.verified.by}`, fix(`card show ${c.id}`));
          line(a.evidence, "evidence");
          line(a.note, "the note");
        },
        action: { do: "claim", item: a.item ?? "", result: a.result as "pass" | "fail", evidence: a.evidence ?? "", note: a.note?.trim() },
      },
      suggest: a.checks?.length
        ? { check: by, action: { do: "suggestChecks", checks: a.checks } }
        : a.words !== undefined || a.slice?.length
          ? { check: by, action: { do: "suggestWords", text: suggestedWords(a, seen.body) } }
        : a.estimate !== undefined
          ? { check: by, action: { do: "estimate", range: a.estimate, confidence: a.confidence as CardModule.Confidence | undefined, why: a.why } }
          : {
              check: (c) => {
                by(c);
                line(words, "a suggestion");
              },
              action: { do: "suggest", text: words },
            },
      review: {
        check: (c) => {
          working(c);
          if (c.status !== "doing") throw new CardError("not-doing", `${c.id} is ${c.status}, not doing`, fix(`card show ${c.id}`));
          const missing = c.acceptance.filter((i) => !i.claim).map((i) => i.id);
          if (missing.length)
            throw new CardError("unclaimed", `${c.id} has no claim yet for ${missing.join(", ")}`, fix(`card claim ${c.id} ${missing[0]} --help`));
        },
        action: { do: "move", to: "review" },
      },
      log: {
        check: (c) => {
          by(c);
          line(words, "a log line");
        },
        action: { do: "log", text: words },
      },
    };
    const plan = plans[verb];
    const c = await lib.store.change(root, id, plan.action, { kind: "agent", name: who, agentModel: verb === "take" ? a.model : undefined }, { check: plan.check });
    return written(c, c.log[c.log.length - 1].text, verb === "suggest");
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    const code = "code" in e && typeof e.code === "string" ? e.code : undefined;
    if (e instanceof CardError || (lib && e instanceof lib.rules.Refused)) {
      const c = code ?? "refused";
      const refused = REFUSALS.includes(c);
      const given = e instanceof CardError ? e.fix : "";
      const file = sources[0]?.source;
      const next =
        c === "archived"
          ? CHEF_VERBS.includes(verb) ? fix(`card archive ${q(a.id ?? "")} --back --chef ${q(a.chef?.trim() ?? "")}`) : fix("card list --ready")
          : c === "card-dirty" || c === "bad-card"
            ? `git${kitchen === "." ? "" : ` -C ${q(kitchen)}`} diff -- ${q(file ?? ".plans")}`
            : BINDING_REFUSALS.includes(c)
              ? fix("card list --owner <ACCOUNT>")
              : file ? fix(`card show ${q(a.id ?? "")}`) : fix("card list");
      const f = given || (refused || c === "bad-card" ? next : `${SELF} card ${verb} --help`);
      return envelope(name, refused ? REFUSED : COULD_NOT_RUN, null, [err(c, e.message, f)], sources);
    }
    if (code && /^E[A-Z]+$/.test(code)) {
      let there = path.resolve(root, (e as NodeJS.ErrnoException).path ?? ".");
      while (!fs.existsSync(there)) there = path.dirname(there);
      return envelope(name, COULD_NOT_RUN, null, [err("unreadable", e.message, `ls -ld ${q(there)}`)], sources);
    }
    throw e;
  }
}

// Requirement: VERIFY-1 A command check verifies itself at a landed commit a taster passed
// `card verify <ID> [aN] --agent <name> [--at <commit>]` SHALL use a matching independent receipt or run each
// command check with no verdict yet (or aN alone) in a clean worktree of the commit, which MUST be on main and
// named by a taster's PASS (TASTE-1), and SHALL write each pass, signed as the agent, with no owner key. A look check MUST stay
// the chef's, and a name that worked the card or claimed the check MUST NOT verify it (rules.ts, apply).
// Scenario: WHEN a check's command passes at a landed commit a taster passed THEN it is verified pass, by the agent.
// Relied on: VERIFY-1 a command check whose command passes at a tasted landed commit is verified pass, signed as the agent
// Relied on: VERIFY-1 nothing is verified at a commit no taster passed, off main, by the cook who worked it, or on a look check
//
// Requirement: VERIFY-2 A failing command leaves its check unverified, its output the reason
// A check whose command fails at the commit SHALL stay unverified, the card's log SHALL say so with the end of the
// command's output, and the verb SHALL exit 1 naming the check.
// Scenario: WHEN a check's command fails THEN it stays unverified and its log line holds the output.
// Relied on: VERIFY-2 a failing command leaves its check unverified, with its output as the reason
function receiptLines(file: string): unknown[] {
  try {
    if (!fs.statSync(file).isFile()) return [];
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code) return [];
    throw e;
  }
}

function verifyReceipts(root: string, at: string, card: Card, checks: Card["acceptance"]): Map<string, string> {
  const rows = receiptLines(path.join(root, ORCH, "receipts", `${at}.jsonl`));
  const matched = new Map<string, string>();
  if (!rows.length) return matched;

  // A retired station's historical holders are no longer in git worktree metadata.
  const saved = receiptLines(path.join(root, ORCH, "landed-leases", `${at}.jsonl`));
  if (saved.some((names) => !Array.isArray(names) || names.some((name) => typeof name !== "string"))) return matched;
  const live: { head: string; slice: string; card: string | null; holder: string | null; history: string[] }[] =
    station("list", { cwd: root }).data?.stations ?? [];
  const leases = live.filter((s) => s.head === at && (s.card ?? launchCard(root, s.slice)) === card.id);
  if (!saved.length && !leases.length) return matched;
  const cooks = [...saved.flat(), ...leases.flatMap((s) => [...s.history, s.holder]), card.agent, ...checks.map((i) => i.claim?.by)]
    .filter((name): name is string => typeof name === "string" && name !== "")
    .map((name) => new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu"));
  const tree = gitAt(root, "rev-parse", "--verify", `${at}^{tree}`).stdout.trim();
  const bun = process.versions.bun;
  const version = spawnSync(process.env.GO || "go", ["version"], { cwd: root, encoding: "utf8" });
  const go = version.stdout?.trim();
  if (!tree || !bun || version.status !== 0 || !go) return matched;
  const lock = spawnSync("git", ["-C", root, "show", `${at}:bun.lock`], { maxBuffer: 64 << 20 }).stdout;
  const inputs = createHash("sha256").update(`${tree}\0`).update(lock).update(`\0${bun}\0${go}`).digest("hex");
  const base = fs.realpathSync(root);
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const by = r.by;
    if (r.commit !== at || r.tree !== tree || r.inputs !== inputs || r.exit !== 0 || r.card !== card.id ||
        typeof by !== "string" || !by.trim() || /[\r\n]/.test(by) || cooks.some((cook) => cook.test(by)) ||
        typeof r.at !== "string" || !r.at.trim() || typeof r.item !== "string" || matched.has(r.item) ||
        !checks.some((i) => i.id === r.item && i.command === r.command)) continue;
    const toolchain = r.toolchain;
    if (!toolchain || typeof toolchain !== "object" || !("bun" in toolchain) || toolchain.bun !== bun ||
        !("go" in toolchain) || toolchain.go !== go) continue;
    if (typeof r.log !== "string" || !r.log || path.isAbsolute(r.log) || /[\r\n]/.test(r.log)) continue;
    try {
      const file = fs.realpathSync(path.resolve(base, r.log));
      const rel = path.relative(base, file);
      if (rel === ".." || rel.startsWith(`..${path.sep}`) || !fs.statSync(file).isFile()) continue;
      if (createHash("sha256").update(fs.readFileSync(file)).digest("hex") === r.logSha256) matched.set(r.item, r.log);
    } catch (e) {
      if (!(e as NodeJS.ErrnoException).code) throw e;
    }
  }
  return matched;
}

async function verify(root: string, seen: Card, a: CardArgs, fix: (rest: string) => string, sources: Source[]): Promise<Envelope> {
  const who = a.agent?.trim() ?? "";
  if (!who || /[\r\n]/.test(who)) throw new CardError("bad-text", "the agent's name must be one line of text", fix("card verify --help"));
  const ref = a.at ?? MAIN;
  const at = gitAt(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();
  if (!at) throw new CardError("bad-text", `${ref} is not a commit in ${root}`, fix("card verify --help"));
  const short = at.slice(0, 12);
  const verifyAt = (c: string) => fix(`card verify ${seen.id}${a.item ? ` ${a.item}` : ""} --agent ${q(who)} --at ${c}`);
  const again = verifyAt(short);
  const automatic = who === "dashboard-verifier";
  const latestLanding = (c: Card) => {
    const l = landings(root).findLast((l) => l.evidenced && l.card === c.id);
    return l?.to === at && Date.parse(l.at) >= lib.rules.latestWork(c);
  };
  if (automatic && (seen.status !== "review" || seen.archived || !latestLanding(seen)))
    throw new CardError("untasted", `${short} is not the independently reviewed landing for ${seen.id} in Review`, again);
  // FIX-1: off main, verify at main's commit; untasted, line-check lists what waits on a taster.
  if (gitAt(root, "merge-base", "--is-ancestor", at, MAIN).status !== 0)
    throw new CardError("not-landed", `${short} is not on ${MAIN}: a check is verified at a landed commit`, verifyAt(gitAt(root, "rev-parse", "--short=12", MAIN).stdout.trim()));
  if (!landings(root).some((l) => l.to === at && l.evidenced) && !passes(root).some((p) => at.startsWith(p)))
    throw new CardError("untasted", `no accepted review or taster's PASS covers ${short}: for an older landing, an independent taster writes \`PASS ${short}\` on the first line of ${LANES}/<lane>/verdict.md`, `cd ${q(root)} && ${SELF} line-check`);
  const one = a.item ? seen.acceptance.find((i) => i.id === a.item) : undefined;
  if (a.item && !one) throw new CardError("no-item", `${seen.id} has no acceptance item ${a.item}`, fix(`card show ${seen.id}`));
  if (one?.verified) throw new CardError("verified", `${one.id} is already verified ${one.verified.result} by ${one.verified.by}`, fix(`card show ${seen.id}`));
  const checks = one ? [one] : seen.acceptance.filter((i) => i.how === "command" && !i.verified);
  const actor = { kind: "agent" as const, name: who };
  // Refuse a look check or the cook's own card before any command runs.
  for (const i of checks) lib.rules.apply(seen, { do: "verify", item: i.id, result: "pass" }, actor, now());
  if (!checks.length) return envelope("card verify", DONE, { ...summary(seen, seen.file), did: "nothing to verify: every command check has its verdict" }, [], sources);

  const receipts = verifyReceipts(root, at, seen, checks);
  let wt: string | undefined;
  let ran: { id: string; ok: boolean; out: string; note?: string }[];
  try {
    ran = checks.map((i) => {
      const log = receipts.get(i.id);
      if (log) return { id: i.id, ok: true, out: "", note: `verified pass from receipt ${log}` };
      if (!wt) {
        // The tree's own edits decide nothing; dependencies linked in as test.sh --at does.
        const dir = path.join(root, ".scratch", "at.noindex", `${at}-${process.pid}`);
        if (gitAt(root, "worktree", "add", "--quiet", "--detach", dir, at).status !== 0)
          throw new CardError("unreadable", `git cannot check out ${short} in ${dir}`, again);
        wt = dir;
        for (const nm of ["node_modules", "jstack/dashboard/node_modules", "dashboard/node_modules"])
          if (fs.existsSync(path.join(root, nm)) && fs.existsSync(path.dirname(path.join(dir, nm))) && !fs.existsSync(path.join(dir, nm))) fs.symlinkSync(path.join(root, nm), path.join(dir, nm));
      }
      const r = spawnSync("bash", ["-c", i.command as string], { cwd: wt, encoding: "utf8", maxBuffer: 64 << 20 });
      return { id: i.id, ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    });
  } finally {
    if (wt) gitAt(root, "worktree", "remove", "--force", wt);
  }
  const tail = (out: string) => out.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).slice(-3).join(" / ").slice(-200) || "no output";
  const actions: Action[] = ran.map((r) =>
    r.ok ? { do: "verify", item: r.id, result: "pass", note: r.note ?? `its command passed at ${short}, which a taster passed` } : { do: "log", text: `${r.id} stays unverified: its command failed at ${short}: ${tail(r.out)}` },
  );
  const c = await lib.store.change(root, seen.id, actions, actor, {
    check(current) {
      if (automatic && (current.archived || !latestLanding(current) || gitAt(root, "merge-base", "--is-ancestor", at, MAIN).status !== 0))
        throw new CardError("card-changed", `${seen.id} changed landing while its checks ran: no verdict was saved`, again);
      if (current.status !== seen.status || checks.some((i) => {
        const live = current.acceptance.find((item) => item.id === i.id);
        return !live || live.verified || live.how !== i.how || live.command !== i.command || live.text !== i.text;
      })) throw new CardError("card-changed", `${seen.id} changed while its checks ran: no verdict was saved`, again);
    },
  });
  const failed = ran.filter((r) => !r.ok).map((r) => err("command-failed", `${r.id} stays unverified: its command failed at ${short}: ${tail(r.out)}`, again));
  return envelope("card verify", failed.length ? ISSUES : DONE, { ...summary(c, c.file), did: c.log.slice(seen.log.length).map((l) => l.text).join("; ") }, failed, sources);
}

// --- station
// Cooks sharing one checkout lost each other's work (fault verified-in-dirty-checkout), so each slice gets
// its own worktree (CONTRACT.md). A branch, not a detached head, so its commits outlive the worktree. A station's
// submodule is a worktree of the main checkout's, so landing it is a fast-forward there. A beat only touches the
// lease's mtime, so it never writes back a holder reclaim took.
const STATIONS = ".stations";
const MAIN = "main";
type Lease = { slice: string; holder: string | null; since: string; history: string[]; card?: string; readonly allocationId?: string };
type Station = { slice: string; dir: string; head: string; branch: string | null };
export type StationArgs = { slice?: string; holder?: string; cwd?: string; card?: string; expectedHead?: string };

class StationError extends Error {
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

function repoRoot(cwd: string): string {
  const r = gitAt(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const common = r.stdout.trim();
  if (r.status !== 0 || path.basename(common) !== ".git")
    throw new StationError(COULD_NOT_RUN, "not-a-repo", `${cwd} is not in a git checkout`, `git -C ${q(cwd)} rev-parse --show-toplevel`);
  return fs.realpathSync(path.dirname(common));
}

function stationsOf(root: string): Station[] {
  const home = path.join(root, STATIONS);
  const out: Station[] = [];
  for (const block of gitAt(root, "worktree", "list", "--porcelain").stdout.split("\n\n")) {
    const f: Record<string, string> = Object.fromEntries(block.split("\n").filter(Boolean).map((l) => [l.split(" ", 1)[0], l.slice(l.indexOf(" ") + 1)]));
    if (!f.worktree || !fs.existsSync(f.worktree)) continue;
    const dir = fs.realpathSync(f.worktree);
    if (path.dirname(dir) === home) out.push({ slice: path.basename(dir), dir, head: f.HEAD, branch: f.branch?.replace(/^refs\/heads\//, "") ?? null });
  }
  return out.sort((a, b) => (a.slice < b.slice ? -1 : 1));
}

function stationHere(root: string, cwd: string): string {
  const top = gitAt(cwd, "rev-parse", "--show-toplevel").stdout.trim();
  if (top && path.dirname(fs.realpathSync(top)) === path.join(root, STATIONS)) return path.basename(top);
  throw new StationError(COULD_NOT_RUN, "not-in-station", `${cwd} is not in a station, so name the slice`, `${SELF} station list`);
}

const leaseFile = (dir: string) => gitAt(dir, "rev-parse", "--path-format=absolute", "--git-path", leaseName).stdout.trim();

function readLease(file: string): Lease | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new StationError(COULD_NOT_RUN, "bad-lease", `cannot read ${file}: ${(e as Error).message}`, `cat ${q(file)}`);
  }
}
function writeLease(file: string, lease: Lease) {
  fs.writeFileSync(`${file}.tmp`, `${dumps(lease)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

function describe(root: string, s: Station) {
  const file = leaseFile(s.dir);
  const lease = readLease(file);
  const beat = fs.statSync(file, { throwIfNoEntry: false })?.mtime;
  const ahead = gitAt(root, "rev-list", "--count", `${MAIN}..${s.head}`);
  return {
    slice: s.slice,
    path: path.relative(root, s.dir),
    branch: s.branch,
    head: s.head,
    holder: lease?.holder ?? null,
    history: lease?.history ?? [],
    card: lease?.card ?? null,
    heartbeat: beat ? beat.toISOString().replace(/\.\d+Z$/, "+00:00") : null,
    age: beat ? Math.max(0, Math.round((Date.now() - beat.getTime()) / 1000)) : null,
    ahead: ahead.status === 0 ? Number(ahead.stdout) : null,
    dirty: gitAt(s.dir, "status", "--porcelain").stdout.split("\n").filter(Boolean).length,
  };
}

// Requirement: STATION-3 A station's dependencies are its own
// station new SHALL give the station every node_modules folder the main checkout has beside a tracked
// package.json, as a copy-on-write clone (APFS clonefile, or a reflink where the filesystem has one): seconds, no
// disk until a file changes, and nothing the station installs or edits there reaches the main checkout's. It MUST
// NOT be a symlink: Turbopack refuses a node_modules that links outside its root.
// Scenario: WHEN a station is made and a file in its node_modules changes THEN the main checkout's copy stays as it was.
// Relied on: STATION-3 new makes a worktree on its own branch with its own dependencies and a lease
function dependencies(root: string, dir: string, subs: readonly string[]) {
  const cloned: string[] = [];
  const missing: string[] = [];
  const cp = process.platform === "darwin" ? ["-c", "-R"] : ["--reflink=auto", "-R"];
  // A submodule's package.json is in its own index.
  for (const [sub, pkg] of ["", ...subs].flatMap((sub) => gitAt(path.join(dir, sub), "ls-files", "-z", "--", ":(glob)**/package.json").stdout.split("\0").filter(Boolean).map((p) => [sub, p]))) {
    const rel = path.join(sub, path.dirname(pkg), "node_modules");
    const to = path.join(dir, rel);
    if (!fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory() || fs.existsSync(to)) continue;
    if (spawnSync("cp", [...cp, path.join(root, rel), to]).status === 0) cloned.push(rel);
    else {
      fs.rmSync(to, { recursive: true, force: true });
      missing.push(rel);
    }
  }
  return { cloned, missing };
}

// Requirement: STATION-4 land fast-forwards main and never overwrites uncommitted work
// station land SHALL move main to slice/<slice>'s head only when that head descends from main, so main's new head is
// the very commit the lanes passed. It MUST update the main checkout's index and working tree as a fast-forward merge
// would, and refuse, leaving main and every file as they were, when an uncommitted change or an untracked file is in a
// path the slice changes. Changes elsewhere stay. It starts no merge: omp's git guard refuses `git merge` in a shared
// main checkout, and a fast-forward has no merge to start, so it runs the two steps the merge would (read-tree, then
// update-ref), which the guard allows.
// Scenario: WHEN the main checkout has an uncommitted change in a path the slice changes THEN land refuses and main stays; once that change is gone, land moves main to the slice's head and keeps changes elsewhere.
// Relied on: STATION-4 land fast-forwards main to the slice's head and never overwrites uncommitted work
//
// Requirement: STATION-5 a landed gitlink names a commit the main checkout's submodule has
// station land SHALL first fast-forward the main of each submodule whose gitlink the slice moves to the commit the
// slice's gitlink names, with the same refusals as main (not-on-main, not-current, would-overwrite), and only then
// main. A refusal anywhere MUST leave every main and every file as they were, putting back a submodule already moved.
// Scenario: WHEN the slice moves a submodule whose main has a commit the slice's does not THEN land refuses and neither main moves; once the cook merges it in, both fast-forward.
// Scenario: WHEN the slice's gitlink names a commit only the submodule's remote has THEN land refuses with a fix line that, run where land ran, fetches it, and land then goes through.
// Relied on: STATION-5 a station's submodules are worktrees of the main checkout's, and land moves them before main
// Relied on: STATION-5 a gitlink only the submodule's remote has is refused with a fix line that works
const LAND_LOCK = "jstack-land.lock";
type Move = { repo: string; where: string; was: At; to: string };

/** read-tree writes nothing when a change is in its way; the refs move only from where they were, so a commit made
 *  meanwhile is never lost. */
function fastForward(m: Move, slice: string, at: (p: string) => string) {
  gitAt(m.repo, "update-index", "-q", "--refresh");
  const tree = gitAt(m.repo, "read-tree", "-m", "-u", m.was.head, m.to);
  if (tree.status !== 0) throw new StationError(REFUSED, "would-overwrite", `${m.where}${tree.stderr.trim()}`, `git -C ${at(m.repo)} status --short`);
  const ref = moveMain(m.repo, m.was, { main: m.to, head: m.to }, `jstack station land ${slice}`);
  if (ref.status !== 0) {
    const back = gitAt(m.repo, "read-tree", "-m", "-u", m.to, m.was.head);
    const why = back.status === 0 ? "its files are back as they were" : `its files could not be put back: ${back.stderr.trim()}`;
    throw new StationError(COULD_NOT_RUN, "main-moved", `${m.where}${MAIN} moved during the land, so nothing landed and ${why}`, `git -C ${at(m.repo)} status --short`);
  }
}

function land(root: string, slice: string, at: (p: string) => string, expectedHead?: string) {
  const branch = `slice/${slice}`;
  const rev = (repo: string, ref: string) => gitAt(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();
  const onMain = (repo: string) => gitAt(repo, "symbolic-ref", "-q", "HEAD").stdout.trim() === `refs/heads/${MAIN}`;
  const to = rev(root, `refs/heads/${branch}`);
  if (!to) throw new StationError(COULD_NOT_RUN, "no-slice", `there is no branch ${branch}`, `git -C ${at(root)} branch --list 'slice/*'`);
  if (expectedHead && to !== expectedHead)
    throw new StationError(REFUSED, "moved", `${branch} moved to ${to.slice(0, 12)} after ${expectedHead.slice(0, 12)} was tested`, `${SELF} integrate ${q(slice)}  # test the new head`);
  if (!onMain(root)) throw new StationError(REFUSED, "not-on-main", `the main checkout is not on ${MAIN}`, `git -C ${at(root)} status`);
  const lock = gitAt(root, "rev-parse", "--path-format=absolute", "--git-path", LAND_LOCK).stdout.trim();
  try {
    fs.closeSync(fs.openSync(lock, "wx"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw new StationError(COULD_NOT_RUN, "land-locked", `another land holds ${at(lock)}`, `rm ${at(lock)}  # once no land is running`);
  }
  try {
    const from = rev(root, `refs/heads/${MAIN}`);
    const submodules: { path: string; from: string; to: string; commits: number }[] = [];
    const data = { slice, branch, from, to, commits: 0, submodules };
    if (gitAt(root, "merge-base", "--is-ancestor", to, from).status === 0) return data;
    const station = path.join(root, STATIONS, slice);
    if (gitAt(root, "merge-base", "--is-ancestor", from, to).status !== 0)
      throw new StationError(REFUSED, "not-current", `${MAIN} has commits ${branch} does not: the cook merges ${MAIN} in, then the lanes run again`, `git -C ${at(station)} merge ${MAIN}`);
    data.commits = Number(gitAt(root, "rev-list", "--count", `${from}..${to}`).stdout);

    // diff-tree -z: `:oldmode newmode oldsha newsha status`, then the path.
    const moves: Move[] = [];
    const raw = gitAt(root, "diff-tree", "-r", "-z", "--no-renames", from, to).stdout.split("\0");
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , subTo] = raw[i].split(" ");
      if (mode !== "160000") continue;
      const p = raw[i + 1];
      const repo = path.join(root, p);
      const where = `${p}: `;
      // The station's submodule shares this object store: only the remote can have the commit.
      if (!fs.existsSync(path.join(repo, ".git")))
        throw new StationError(REFUSED, "submodule-missing", `${branch} moves ${p}, which the main checkout has not initialised`, `git -C ${at(root)} submodule update --init -- ${q(p)}`);
      if (!rev(repo, subTo)) {
        const remote = gitAt(repo, "config", "--get", `branch.${MAIN}.remote`).stdout.trim() || "origin";
        throw new StationError(REFUSED, "submodule-missing", `${branch} moves ${p} to ${subTo.slice(0, 12)}, which the main checkout's ${p} does not have`, `git -C ${at(repo)} fetch ${q(remote)} ${subTo}`);
      }
      // A recursing pull leaves a submodule detached at or behind main; its checkout still moves with main.
      const head = landable(repo);
      if (!head)
        throw new StationError(REFUSED, "not-on-main", `${where}the main checkout's ${p} is not on ${MAIN}, nor detached at it or behind it`, toMain(repo, at(repo)));
      const subFrom = rev(repo, `refs/heads/${MAIN}`);
      if (subFrom === subTo && head === subTo) continue;
      // A gitlink not descending from the submodule's main would undo its commits.
      if (gitAt(repo, "merge-base", "--is-ancestor", subFrom, subTo).status !== 0)
        throw new StationError(REFUSED, "not-current", `${where}${p}'s ${MAIN} has commits ${branch}'s ${p} does not: the cook merges it in, then the lanes run again`, `git -C ${at(path.join(station, p))} merge ${MAIN}`);
      moves.push({ repo, where, was: { main: subFrom, head }, to: subTo });
      if (subFrom !== subTo) submodules.push({ path: p, from: subFrom, to: subTo, commits: Number(gitAt(repo, "rev-list", "--count", `${subFrom}..${subTo}`).stdout) });
    }

    const landed: Move[] = [];
    try {
      for (const m of [...moves, { repo: root, where: "", was: { main: from, head: from }, to }]) {
        fastForward(m, slice, at);
        landed.push(m);
      }
    } catch (e) {
      // Put each landed move back, refs then files.
      const stuck = landed
        .reverse()
        .filter((m) => moveMain(m.repo, { main: m.to, head: m.to }, m.was, "jstack station land: put back").status !== 0 || gitAt(m.repo, "read-tree", "-m", "-u", m.to, m.was.head).status !== 0);
      if (stuck.length && e instanceof StationError) e.message += `; ${stuck.map((m) => m.where.slice(0, -2)).join(", ")} could not be put back from ${branch}'s commit to ${MAIN}'s`;
      throw e;
    }
    return data;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// Requirement: STATION-1 Only the lease holder works a station
// station lease MUST exit 3 for every cook but the station's holder, so a cook whose lease was reclaimed stops at
// its next edit (worker.md rule 7). station new MUST refuse a station someone holds, and MUST refuse a cook that held
// it before: a reclaimed cook never takes its station back.
// Scenario: WHEN the executive chef reclaims cook A's station and gives it to cook B THEN A's lease check fails and B's passes.
// Relied on: STATION-1 a reclaimed cook's lease check fails and it never takes the station back
//
// Requirement: STATION-2 done cleans up only work that is on main
// station done MUST refuse a station with uncommitted changes or with commits main does not have, removing nothing.
// A station whose work is all on main loses its worktree and its slice branch.
// Scenario: WHEN a station has an unlanded commit THEN done refuses; once main has it, done removes the worktree and branch.
// Relied on: STATION-2 done refuses unlanded or uncommitted work and removes a landed station
//
// Requirement: STATION-12 done never lands anything
// station done MUST NOT move main. It MUST refuse a station with a commit whose patch main lacks, naming each such
// commit and saying that integrate lands work and done only removes a station.
// Scenario: WHEN done meets a station with a commit main lacks THEN it exits 3 naming the commit, and main is where it was.
// Relied on: STATION-12 done refuses a station with commits main lacks, names them and leaves main where it was
//
// Requirement: STATION-13 done counts landed work by patch
// station done SHALL count a commit as landed when main has a commit with the same patch, so a station cut from a
// history main has since rewritten (new shas, same patches) is removed. Merge commits carry no patch of their own.
// Scenario: WHEN main is rewritten with the station's patches under new shas THEN done removes the station.
// Relied on: STATION-13 done removes a station whose patches main has under rewritten shas
export function station(verb: string, a: StationArgs, fence: LegacyLandingFence = legacyLandingRefusal): Envelope {
  const name = `station ${verb}`;
  const cwd = path.resolve(a.cwd ?? ".");
  const sources: Source[] = [];
  const at = (dir: string) => q(path.relative(cwd, dir) || ".");
  let release: (() => void) | null = null;
  try {
    const root = repoRoot(cwd);
    sources.push({ source: `git -C ${root} worktree list`, readAt: now() });
    if (verb === "list") return envelope(name, DONE, { stations: stationsOf(root).filter((s) => !a.slice || s.slice === a.slice).map((s) => describe(root, s)) }, [], sources);
    // A bound kitchen's stations are the managed launch's, so the older verbs stop before any effect.
    try {
      bindingLibrary().refuseBound(root, name, verb === "land"
        ? "Use land, from jstack level 3; a bound kitchen lands nothing before level 3."
        : "Use the managed launch, park, resume and reconcile, from jstack level 2, where a cook checks its lease over its card channel.");
    } catch (e) {
      const { code } = e as { code?: string };
      if (!code || e instanceof StationError) throw e;
      throw new StationError(REFUSED, code, (e as Error).message, verb === "land" ? "land from jstack level 3" : "launch through the managed launch from jstack level 2");
    }

    const slice = a.slice ?? stationHere(root, cwd);
    if (!stationName.test(slice))
      throw new StationError(COULD_NOT_RUN, "bad-slice", `${slice} is not a slice name: letters, digits, '.', '_' and '-'`, `${SELF} station list`);
    if (verb === "land") {
      const refusal = fence(root, slice);
      if (refusal) throw new StationError(REFUSED, "managed-destination", refusal, "check the host destination registration");
    }
    if (verb !== "lease") {
      release = tryStationLock(root, slice);
      if (!release) throw new StationError(REFUSED, "station-busy", `${slice} has an active protected operation`, `${SELF} station list`);
    }
    const rel = `${STATIONS}/${slice}`;
    const s = stationsOf(root).find((x) => x.slice === slice);
    const holder = a.holder?.trim();
    if ((verb === "new" || verb === "lease") && !holder)
      throw new StationError(COULD_NOT_RUN, "no-holder", "--holder must name the cook", `${SELF} station ${verb} ${q(slice)} --holder <cook>`);
    if ((verb === "reclaim" || verb === "done") && !s)
      throw new StationError(COULD_NOT_RUN, "no-station", `there is no station ${slice}`, `${SELF} station list`);

    if (verb === "new") {
      const broken = repointed(root);
      if (broken.length) throw new StationError(COULD_NOT_RUN, "submodule-repointed", broken.map((b) => b.message).join("; "), broken.map((b) => b.fix).join(" && "));
      if (s) {
        const lease = readLease(leaseFile(s.dir));
        if (lease?.holder) throw new StationError(REFUSED, "station-held", `${lease.holder} holds ${slice}`, `${SELF} station reclaim ${q(slice)}`);
        if (lease?.history.includes(holder!))
          throw new StationError(REFUSED, "reclaimed-holder", `${holder} held ${slice} before and was reclaimed; a fresh cook takes it`, `${SELF} station new ${q(slice)} --holder <a fresh cook>`);
      } else {
        if (gitAt(root, "check-ignore", "-q", `${STATIONS}/`).status !== 0) {
          const exclude = gitAt(root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").stdout.trim();
          fs.mkdirSync(path.dirname(exclude), { recursive: true });
          fs.appendFileSync(exclude, `\n/${STATIONS}/\n`);
        }
        const branch = `slice/${slice}`;
        const has = gitAt(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
        const add = keepWorktrees(root, () => gitAt(root, "worktree", "add", "--quiet", ...(has ? [rel, branch] : ["-b", branch, rel, MAIN])));
        if (add.status !== 0) throw new StationError(COULD_NOT_RUN, "no-worktree", add.stderr.trim(), `git -C ${at(root)} worktree list`);
        for (const p of submodulesOf(root)) {
          const sub = path.join(root, p);
          const gitlink = gitAt(root, "rev-parse", "--verify", "--quiet", `${branch}:${p}`).stdout.trim();
          if (!gitlink) continue;
          const subHas = gitAt(sub, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
          const to = path.join(root, rel, p);
          const subAdd = keepWorktrees(root, () => gitAt(sub, "worktree", "add", "--quiet", ...(subHas ? [to, branch] : ["-b", branch, to, gitlink])));
          if (subAdd.status !== 0) throw new StationError(COULD_NOT_RUN, "no-worktree", `${p}: ${subAdd.stderr.trim()}`, `git -C ${at(sub)} worktree list`);
        }
      }
      const dir = path.join(root, rel);
      const shallow = noRecurseIn(root, dir);
      if (shallow.status !== 0)
        throw new StationError(COULD_NOT_RUN, "no-worktree-config", `${rel}: submodule.recurse=false could not be set in its worktree config: ${shallow.stderr.trim()}`, `git -C ${at(root)} config extensions.worktreeConfig true && git -C ${at(dir)} config --worktree submodule.recurse false`);
      const file = leaseFile(dir);
      const previous = readLease(file);
      writeLease(file, { slice, holder: holder!, since: now(), history: [...(previous?.history ?? []), holder!], card: a.card ?? previous?.card, allocationId: randomUUID() });
      const deps = dependencies(root, dir, submodulesOf(dir));
      const data = { ...describe(root, stationsOf(root).find((x) => x.slice === slice)!), dependencies: deps, linked: linkPrivate(root, dir) };
      if (!deps.missing.length) return envelope(name, DONE, data, [], sources);
      const why = `${deps.missing.join(", ")} could not be cloned from the main checkout`;
      return envelope(name, ISSUES, data, [err("no-dependencies", why, `npm --prefix ${at(dir)} ci`)], sources);
    }

    if (verb === "lease") {
      const file = s && leaseFile(s.dir);
      const held = () => !!file && readLease(file)?.holder === holder;
      const gone = () =>
        new StationError(REFUSED, "lease-gone", `${holder} no longer holds ${slice}'s lease: make no more edits, and reply with what you changed`, "git status --short");
      if (!held()) throw gone();
      const t = new Date();
      fs.utimesSync(file!, t, t);
      // A reclaim can land between the read and the beat.
      if (!held()) throw gone();
      return envelope(name, DONE, describe(root, s!), [], sources);
    }

    if (verb === "reclaim") {
      const file = leaseFile(s!.dir);
      const lease = readLease(file);
      if (lease?.holder) writeLease(file, { ...lease, holder: null, since: now() });
      return envelope(name, DONE, { ...describe(root, s!), was: lease?.holder ?? null }, [], sources);
    }

    if (verb === "land") {
      if (!a.expectedHead && s && (readLease(leaseFile(s.dir))?.card ?? launchCard(root, slice)))
        throw new StationError(REFUSED, "integrate-required", `${slice} is working a card and needs independent landing evidence`, `${SELF} integrate ${q(slice)}`);
      return envelope(name, DONE, keepWorktrees(root, () => land(root, slice, at, a.expectedHead)), [], sources);
    }

    const d = describe(root, s!);
    if (d.dirty) throw new StationError(REFUSED, "station-dirty", `${rel} has ${d.dirty} uncommitted changes`, `git -C ${at(s!.dir)} status --short`);
    const lacks = (dir: string, label: string, head: string) => {
      const r = gitAt(dir, "log", "--format=%h %s", "--cherry-pick", "--right-only", "--no-merges", `${MAIN}...${head}`);
      const ours = r.stdout.split("\n").filter(Boolean);
      if (r.status === 0 && !ours.length) return;
      const what = r.status === 0 ? `${ours.length} commits ${MAIN} lacks: ${ours.join("; ")}` : `commits git could not compare with ${MAIN}: ${r.stderr.trim()}`;
      throw new StationError(REFUSED, "unlanded", `${label} has ${what}. integrate lands work on ${MAIN}; done only removes a station`, `${SELF} integrate ${q(slice)}`);
    };
    lacks(root, rel, s!.head);
    // Each submodule worktree goes first: git removes no worktree that holds a checked-out submodule.
    const subs = submodulesOf(s!.dir).map((p) => ({ p, repo: path.join(root, p), dir: path.join(s!.dir, p) }));
    for (const x of subs) lacks(x.dir, `${rel}/${x.p}`, "HEAD");
    for (const x of subs) {
      const branch = gitAt(x.dir, "branch", "--show-current").stdout.trim();
      const rm = keepWorktrees(root, () => gitAt(x.repo, "worktree", "remove", x.dir));
      if (rm.status !== 0) throw new StationError(COULD_NOT_RUN, "not-removed", `${x.p}: ${rm.stderr.trim()}`, `git -C ${at(x.repo)} worktree list`);
      // Leave the empty folder: an unpopulated submodule, not a deleted one.
      fs.mkdirSync(x.dir);
      if (branch.startsWith("slice/")) gitAt(x.repo, "branch", "-D", branch);
    }
    const rm = keepWorktrees(root, () => gitAt(root, "worktree", "remove", s!.dir));
    if (rm.status !== 0) throw new StationError(COULD_NOT_RUN, "not-removed", rm.stderr.trim(), `git -C ${at(root)} worktree list`);
    if (s!.branch?.startsWith("slice/")) gitAt(root, "branch", "-D", s!.branch);
    return envelope(name, DONE, { slice, path: rel, branch: s!.branch, head: s!.head }, [], sources);
  } catch (e) {
    if (!(e instanceof StationError)) throw e;
    return envelope(name, e.exit, null, [err(e.code, e.message, e.fix)], sources);
  } finally {
    release?.();
  }
}

// --- canvas

export function canvasTidy(dryRun = false): Envelope {
  const sources = [{ source: "nodeterm list --geometry=on", readAt: now() }];
  try {
    const calls = tidy(nodeterm, dryRun, undefined, undefined, finishedCookNodes(mainRoot(process.cwd()))).map((c) => c.join(" "));
    return envelope("canvas tidy", DONE, { calls, dryRun }, [], sources);
  } catch (e) {
    if (!(e instanceof NodetermError)) throw e;
    const fix = e.code === "no-canvas" ? `${SELF} canvas tidy, from a nodeterm agent node` : `${SELF} canvas tidy --dry-run, to see each call it would make`;
    return envelope("canvas tidy", COULD_NOT_RUN, null, [err(e.code, e.message, fix)], sources);
  }
}

// --- command line

function printCard(env: Envelope) {
  const d = env.data as Data;
  if (env.verb === "card lint") {
    console.log(`${d.checked} ${d.checked === 1 ? "card" : "cards"} checked`);
  } else if (env.verb === "card list") {
    for (const c of d.cards) {
      const n = c.acceptance;
      console.log(`${c.id.padEnd(8)} ${c.status.padEnd(8)} ${n.verified}/${n.items} verified  ${c.title}${c.agent ? `  (${c.agent})` : ""}${c.archived ? "  [archived]" : ""}`);
    }
    if (!d.cards.length) console.log("no cards");
  } else if (env.verb === "card show") process.stdout.write(lib.card.serialiseCard(d as Card));
  else if (d.cards) console.log(`${d.cards.map((c: Data) => `${c.id} is ${c.status}`).join(", ")}: ${d.did}`);
  else console.log(`${d.id} is ${d.status}: ${d.did}`);
  const warnings = d.lint as Err[] | undefined;
  if (warnings?.length) {
    console.error("Card written. Fix these lint findings:");
    for (const e of warnings) console.error(`${e.code}: ${e.message}`);
  }
}

function printText(env: Envelope) {
  const d = env.data ?? {};
  if (env.verb.startsWith("card ") && env.data) printCard(env);
  else if (env.verb.startsWith("station ") && env.data) printStation(env);
  else if (env.verb === "canvas tidy" && env.data) {
    for (const c of d.calls) console.log(c);
    console.log(`${d.calls.length ? `${d.calls.length} canvas calls` : "the canvas is already in its layout"}${d.dryRun ? " (dry run, nothing moved)" : ""}`);
  }
  else if ((env.verb === "doc render" || env.verb === "doc show") && env.data) console.log(`${d.out}: ${Math.round(d.bytes / 1024)} KB${d.node ? `, shown as ${d.node}${d.frame ? ` in "${d.frame}"` : ""}` : ""}`);
  else if (env.verb === "doc check" && env.data) console.log(`${d.checked} Markdown files checked; ${d.handDrawn.length ? `${d.handDrawn.length} draw by hand` : "none draw by hand"}; ${d.unswiped.length ? `${d.unswiped.length} headings have no swipe` : "every heading has its swipe"}`);
  else if (env.verb === "line-check" && env.data) console.log(table(d.stations, d.untasted));
  else if (env.verb.startsWith("commit ")) printCommit(env);
  for (const e of env.errors) console.error(`${e.code}: ${e.message}\n  fix: ${e.fix}`);
}

const ago = (s: number | null) => (s === null ? "never" : s < 120 ? `${s}s ago` : s < 7200 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`);
function printStation(env: Envelope) {
  const d = env.data as Data;
  const v = env.verb.slice("station ".length);
  if (v === "list") {
    for (const s of d.stations)
      console.log(`${s.slice.padEnd(12)} ${(s.holder ?? "(free)").padEnd(16)} heartbeat ${ago(s.age).padEnd(9)} ${s.ahead ?? "?"} ahead, ${s.dirty} uncommitted  ${s.path}`);
    if (!d.stations.length) console.log("no stations");
  } else if (v === "new") console.log(`${d.path} on ${d.branch}, held by ${d.holder}; cloned ${d.dependencies.cloned.join(", ") || "no dependencies"}`);
  else if (v === "lease") console.log(`${d.holder} holds ${d.slice}; heartbeat now`);
  else if (v === "land") {
    const subs = d.submodules.map((m: Data) => `, ${m.path} ${m.commits} commit${m.commits === 1 ? "" : "s"} to ${m.to.slice(0, 12)}`).join("");
    console.log(d.commits ? `${d.branch}: ${d.commits} commit${d.commits === 1 ? "" : "s"} landed${subs}; ${MAIN} is now ${d.to.slice(0, 12)}, was ${d.from.slice(0, 12)}` : `${d.branch} is already on ${MAIN}`);
  } else if (v === "reclaim") console.log(d.was ? `${d.slice}: lease taken back from ${d.was}; the station is free` : `${d.slice} was already free`);
  else console.log(`${d.path} and ${d.branch ?? "its detached head"} removed; their work is on ${MAIN}`);
}

function printCommit(env: Envelope) {
  const d = env.data;
  if (!d) return;
  if (env.verb === "commit learn") process.stdout.write(d.toml);
  else if (env.verb === "commit plan") {
    for (const c of d.commits) console.log(`${c.flagged ? "? " : ""}${c.message}\n${c.paths.map((p: string) => `    ${p}`).join("\n")}`);
    for (const h of d.held) console.log(`held ${h.path} (${h.why}${h.rule ? `: ${h.rule}` : ""})`);
    if (!d.commits.length) console.log("nothing to commit");
  } else {
    for (const c of d.made) console.log(`${c.sha.slice(0, 12)} ${c.message.split("\n")[0]}`);
    if (d.refused) console.log(`refused: ${d.refused.message.split("\n")[0]}\n${d.refused.why}`);
    if (!d.made.length && !d.refused) console.log("nothing committed");
  }
}

type Opt = { type: "string" | "boolean"; required?: boolean; multiple?: boolean; choices?: string[]; default?: string; meta?: string; help: string };
/** `or`: option groups that stand in for the `rest` words. */
type Verb = { help: string; opts: Record<string, Opt>; args?: string[]; optional?: string; rest?: string; or?: string[][] };

const KITCHEN: Opt = { type: "string", default: ".", meta: "KITCHEN_DIR", help: "the kitchen's root (default: here; in a station, the main checkout)" };
const AGENT: Opt = { type: "string", meta: "NAME", help: "your name; defaults to the card's agent" };
const CHEF: Opt = { type: "string", required: true, meta: "NAME", help: "the executive chef's name: these changes are his, signed as his, and the chef sees each in the board's History" };
const ESTIMATE: Record<string, Opt> = {
  estimate: { type: "string", meta: "RANGE", help: "your estimate of its size: a range in % of the chef's weekly limit, like 0.3-0.7; the chef never sizes" },
  confidence: { type: "string", choices: ["1", "2", "3", "4", "5"], help: "how sure you are of the estimate: 5, the same kind of work measured lately; 1, a guess" },
  why: { type: "string", meta: "LINE", help: "the estimate's reason: the work you compared it with, and the main risk" },
};
const CHECK: Record<string, Opt> = {
  check: { type: "string", multiple: true, meta: "LINE", help: "one check you suggest as an acceptance item, for the chef to accept or reject; give five, each with its metric" },
  command: { type: "string", multiple: true, meta: "COMMAND", help: "the metric of the --check before it: the command that proves it" },
  how: { type: "string", multiple: true, choices: ["look"], help: "the metric of the --check before it when no command can prove it: the chef looks; give the reason with --look" },
  look: { type: "string", multiple: true, meta: "LINE", help: "the metric of the --check before it when no command can prove it: why not; the chef looks (one look check a card, kept last)" },
};
const HOLDER: Opt = { type: "string", required: true, meta: "COOK", help: "the cook holding the lease" };
const VERBS: Record<string, Verb> = {
  "card list": { help: "every card, by area; in a bound kitchen, its plans as the executive chef reads them", opts: { ready: { type: "boolean", help: "only cards a human has marked ready" }, owner: { type: "string", meta: "ACCOUNT", help: "in a bound kitchen: the Keychain account whose 'jstack dash owner' key proves the executive chef" }, kitchen: KITCHEN } },
  "card show": { help: "one card, as its file holds it", opts: { kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card lint": { help: "check an authored card, or all cards, without running checks or writing", opts: { kitchen: KITCHEN }, optional: "CARD_ID" },
  "card propose": {
    help: "propose a card: a new idea in <area>, for the chef to refine, prioritise and move on",
    opts: {
      title: { type: "string", required: true, meta: "LINE", help: "the card's title, one line" },
      body: { type: "string", meta: "TEXT", help: "the card's words" },
      priority: { type: "string", choices: ["P0", "P1", "P2", "P3"], help: "the priority you propose, written into the words; the chef sets it" },
      slice: { type: "string", multiple: true, meta: "LINE", help: "one slice of the work; repeat for each" },
      ...CHECK,
      ...ESTIMATE,
      agent: { ...AGENT, required: true, help: "your name, as the card will show it" },
      kitchen: KITCHEN,
    },
    args: ["AREA"],
  },
  "card take": { help: "take a ready card: it moves to doing", opts: { agent: { ...AGENT, required: true, help: "your name, as the card will show it" }, model: { type: "string", meta: "MODEL_ID", help: "the actual model ID, if known" }, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card claim": {
    help: "say an acceptance item passes or fails, with evidence",
    opts: {
      result: { type: "string", required: true, choices: ["pass", "fail"], help: "pass or fail" },
      evidence: { type: "string", required: true, meta: "REF", help: "a path, commit or url" },
      note: { type: "string", required: true, meta: "LINE", help: "one line" },
      agent: AGENT,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID", "ACCEPTANCE_ID"],
  },
  "card suggest": {
    help: "propose a change for a human to accept or reject; or with --check, checks for an idea card; with --estimate, its size; with --words or --slice, new words",
    opts: {
      ...CHECK,
      ...ESTIMATE,
      words: { type: "string", meta: "TEXT", help: "new words for the card's body, which replace them when the chef accepts" },
      slice: { type: "string", multiple: true, meta: "LINE", help: "one slice of the work, for the new words; alone, they replace the card's slices; repeat for each" },
      agent: AGENT,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
    rest: "TEXT",
    or: [["check"], ["estimate"], ["words", "slice"]],
  },
  "card review": { help: "hand a doing card to a human: it moves to review", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card verify": {
    help: "run a card's command checks (or one) at a landed commit a taster passed: each that passes is verified pass, signed as you; each that fails stays unverified, its output in the log",
    opts: {
      agent: { ...AGENT, required: true, help: "your name: a taster or the executive chef, never the cook who worked the card" },
      at: { type: "string", meta: "COMMIT", help: "the landed commit to run them at, which a taster's PASS names (default: main)" },
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
    optional: "ACCEPTANCE_ID",
  },
  "card log": { help: "add one line to the card's log", opts: { agent: AGENT, kitchen: KITCHEN }, args: ["CARD_ID"], rest: "TEXT" },
  "card merge": { help: "the executive chef's: merge the second card into the first, which takes its words and checks; the second is archived", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "OTHER_ID"] },
  "card move": { help: "the executive chef's: move a card to a lane; Ready requires at least one accepted check", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "LANE"] },
  "card edit": {
    help: "the executive chef's: reword a card's title or words, or change how a check (a2) or an open suggested check (s3) is proved",
    opts: {
      title: { type: "string", meta: "LINE", help: "the new title" },
      words: { type: "string", meta: "TEXT", help: "the new words" },
      check: { type: "string", multiple: true, meta: "ID", help: "a check or suggested check whose metric changes, like a2 or s3; repeat for each, each with its own --how and --command or --why after it" },
      how: { type: "string", multiple: true, choices: ["command", "test", "look"], help: "how the --check before it is proved: a command (a test is one), or the chef looks" },
      command: { type: "string", multiple: true, meta: "COMMAND", help: "the command that proves the --check before it" },
      why: { type: "string", multiple: true, meta: "LINE", help: "with --how look: why no command can prove the --check before it (one look check a card, kept last)" },
      chef: CHEF,
      kitchen: KITCHEN,
    },
    args: ["CARD_ID"],
  },
  "card archive": { help: "the executive chef's: take a card off the lanes, its file and id kept; --back brings it back", opts: { back: { type: "boolean", help: "bring it back from the archive" }, chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card priority": { help: "the executive chef's: set a card's priority, P0 to P3, or none", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "PRIORITY"] },
  "card size": { help: "the executive chef's: set a card's size, a range in % of the chef's week like 0.3-0.7", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "RANGE"] },
  "card split": {
    help: "the executive chef's: split a card: a new card in its area takes --title and --words; --keep is what stays",
    opts: { title: { type: "string", required: true, meta: "LINE", help: "the new card's title" }, words: { type: "string", meta: "TEXT", help: "the words that move to the new card" }, keep: { type: "string", meta: "TEXT", help: "the words that stay in this card" }, chef: CHEF, kitchen: KITCHEN },
    args: ["CARD_ID"],
  },
  "card decide": { help: "the executive chef's: accept or reject a suggestion on a card", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID", "SUGGESTION_ID", "VERDICT"] },
  "card approve": { help: "the executive chef's: approve an idea without moving it or accepting checks", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["CARD_ID"] },
  "card undo": { help: "the executive chef's: undo a card commit, each card it changed back as it was (the board's History lists them)", opts: { chef: CHEF, kitchen: KITCHEN }, args: ["COMMIT"] },
  "station new": {
    help: "a worktree at .stations/<slice> on slice/<slice>, its dependencies cloned, leased to a cook",
    opts: { holder: { ...HOLDER, help: "the cook who takes the station" } },
    args: ["SLICE"],
  },
  "station list": { help: "each station, its holder, heartbeat age and commits ahead of main", opts: {} },
  "station lease": {
    help: "check you still hold the station's lease (exit 3 when it is gone), and beat its heartbeat",
    opts: { holder: { ...HOLDER, help: "your name, as station new gave it" } },
    optional: "SLICE",
  },
  "station reclaim": { help: "take a quiet cook's lease back, so a fresh cook can take the station", opts: {}, args: ["SLICE"] },
  "station land": { help: "fast-forward main to slice/<slice>'s head in the main checkout, never over an uncommitted change", opts: {}, args: ["SLICE"] },
  "station done": { help: "remove a station whose work is all on main, and its branch", opts: {}, optional: "SLICE" },
  "canvas tidy": {
    help: "close finished cook windows in one batch, then arrange the remaining cook windows and their area frames",
    opts: { "dry-run": { type: "boolean", help: "show what would close or move without changing the canvas" } },
  },
  "commit plan": { help: "the uncommitted changes as logical commits in kitchen.config's [commit] form", opts: {} },
  "doc render": {
    help: "a Markdown file as one self-contained page in the docs' look, its diagrams drawn from the component library",
    args: ["file"],
    opts: { out: { type: "string", meta: "FILE", help: "where to write the page (default: beside it, as .html)" } },
  },
  "doc show": {
    help: "render a Markdown file and show it on the canvas, replacing the window that showed it before",
    args: ["file"],
    opts: { frame: { type: "string", meta: "TITLE", help: "the frame to show it in (default: wherever nodeterm puts it)" } },
  },
  "doc check": {
    help: "refuse Markdown that draws pictures by hand: diagrams come from the component library",
    optional: "path",
    opts: {},
  },
  "commit apply": {
    help: "make the planned commits with explicit paths, through the repo's hooks; the first refusal stops the rest",
    opts: { plan: { type: "string", meta: "FILE", help: "an edited `commit plan --json` (- for stdin); default: the plan as it stands" } },
  },
  "commit learn": { help: "a [commit] read off this repo's recent history, as kitchen.config text to check and add", opts: {} },
  "line-check": {
    help: "every station in one table: its cook, commits ahead of main, uncommitted files, last commit, to-dos and spend; flags quiet and retired cooks; lists landings no taster has passed, oldest first",
    opts: {},
  },
  rehearse: {
    help: "run the full three-card rehearsal with real cooks in a disposable kitchen",
    opts: {
      kitchen: { type: "string", meta: "PATH", help: "root of the bound source kitchen; default: current directory" },
      output: { type: "string", meta: "DIR", help: "trusted folder outside both source checkouts; default: ~/Library/Caches" },
      resume: { type: "string", meta: "DIR", help: "continue a prepared run after signing in to its private Chiperus session" },
    },
  },
};

const synopsis = (name: string, v: Verb) => {
  const opts = Object.entries(v.opts).map(([k, o]) => {
    const s = `--${k}${o.type === "string" ? ` ${o.choices ? `{${o.choices.join(",")}}` : (o.meta ?? k.toUpperCase())}` : ""}`;
    return o.required ? s : `[${s}]`;
  });
  const words = `${v.rest} [${v.rest} ...]`;
  const or = (g: string[]) => g.map((o, n) => (n ? `[--${o} ...]` : `--${o} ...`)).join(" ");
  return `usage: jstack ${name} ${[...opts, "[--json]", ...(v.args ?? []), ...(v.optional ? [`[${v.optional}]`] : []), ...(v.rest ? [v.or ? `{${[words, ...v.or.map(or)].join(" | ")}}` : words] : [])].join(" ")}`;
};
const NATIVE = ["init", "launch", "sync", "check", "hooks", "orders", "trail", "formal", "results", "mascot", "integrate", "binding", "approve", "destinations", "events", "sign", "plans", "actor"];
const GROUPS = ["card", "station", "canvas", "commit", "doc"];
const topUsage = (group?: string) => {
  const verbs = Object.entries(VERBS).filter(([k]) => !group || k.startsWith(`${group} `));
  const heads = [...new Set(verbs.map(([k]) => k.split(" ")[group ? 1 : 0]))];
  return `usage: jstack ${group ? `${group} ` : ""}{${(group ? heads : [...heads, ...NATIVE]).join(",")}} ...\n\n${verbs.map(([k, v]) => `  ${k.padEnd(16)} ${v.help}`).join("\n")}`;
};
function usageError(usage: string, why: string): never {
  console.error(`${usage}\njstack: error: ${why}`);
  process.exit(2);
}

/** Each --check with its metric: --command, or --look and why no command can. */
function checksOf(tokens: { kind: string; name?: string; value?: string }[], usage: string): Check[] | undefined {
  const out: { text: string; how: Check["how"] | null; command: string | null; why?: string }[] = [];
  for (const t of tokens) {
    if (t.kind !== "option") continue;
    if (t.name === "check") out.push({ text: t.value ?? "", how: null, command: null });
    else if (t.name === "command" || t.name === "how" || t.name === "look") {
      const last = out.at(-1);
      if (!last || last.how) usageError(usage, `--${t.name} ${t.value} has no --check of its own before it`);
      last.how = t.name === "command" ? "command" : "look";
      last.command = t.name === "command" ? (t.value ?? "") : null;
      if (t.name === "look") last.why = t.value ?? "";
    }
  }
  const bare = out.find((c) => !c.how);
  if (bare) usageError(usage, `--check "${bare.text}" has no metric: give it --command <the command that proves it>, or --look <why no command can>`);
  return out.length ? (out as Check[]) : undefined;
}

// Requirement: CARD-9 card edit changes every check it names, in one commit
// card edit SHALL take --check more than once, each with the --how, --command and --why after it, and MUST change the
// metric of every check it names in one commit, or refuse and change none. A metric option with no --check before
// it, one given twice for a check, or a check named twice MUST be a usage error before any card is read.
// Scenario: WHEN card edit names a1 and s1, each with a new command THEN both change, in one commit that names both.
// Scenario: WHEN one of the checks named cannot change THEN neither changes and nothing is committed.
// Relied on: CARD-9 card edit with several --check flags changes every one named, in one commit
function metricsOf(tokens: { kind: string; name?: string; value?: string }[], usage: string): Metric[] | undefined {
  const out: Metric[] = [];
  for (const t of tokens) {
    if (t.kind !== "option") continue;
    if (t.name === "check") {
      if (out.some((m) => m.check === t.value)) usageError(usage, `--check ${t.value} is named twice`);
      out.push({ check: t.value ?? "" });
    } else if (t.name === "how" || t.name === "command" || t.name === "why") {
      const last = out.at(-1);
      if (!last) usageError(usage, `--${t.name} ${t.value} has no --check before it`);
      if (last[t.name] !== undefined) usageError(usage, `--check ${last.check} has --${t.name} twice`);
      last[t.name] = t.value ?? "";
    }
  }
  return out.length ? out : undefined;
}

function parse(name: string, v: Verb, args: string[]): Record<string, any> {
  const options = Object.fromEntries(Object.entries(v.opts).map(([k, o]) => [k, { type: o.type, ...(o.multiple && { multiple: true }) }])) as Record<string, { type: "string" | "boolean"; multiple?: boolean; short?: string }>;
  options.json = { type: "boolean" };
  options.help = { type: "boolean", short: "h" };
  let r: { values: Record<string, any>; positionals: string[]; tokens: { kind: string; name?: string; value?: string }[] };
  try {
    r = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
  } catch (e) {
    usageError(synopsis(name, v), (e as Error).message);
  }
  if (r.values.help) {
    const lines = Object.entries(v.opts).map(([k, o]) => `  --${k.padEnd(18)} ${o.help}`);
    console.log(`${synopsis(name, v)}\n\n${v.help}\n\n${[...lines, `  --${"json".padEnd(18)} print the envelope (CONTRACT.md)`].join("\n")}`);
    process.exit(0);
  }
  const missing = Object.entries(v.opts)
    .filter(([k, o]) => o.required && r.values[k] === undefined)
    .map(([k]) => `--${k}`);
  const want = v.args ?? [];
  const given = v.or?.filter((g) => g.some((o) => r.values[o] !== undefined)) ?? [];
  if (given.length > 1) usageError(synopsis(name, v), `give one of ${given.map((g) => `--${g[0]}`).join(" or ")}, not both`);
  const rest = given.length ? undefined : v.rest;
  if (r.positionals.length < want.length + (rest ? 1 : 0)) missing.push(...[...want, ...(rest ? [rest] : [])].slice(r.positionals.length));
  if (missing.length) usageError(synopsis(name, v), `the following arguments are required: ${missing.join(", ")}`);
  if (!rest && r.positionals.length > want.length + (v.optional ? 1 : 0))
    usageError(synopsis(name, v), `unrecognized arguments: ${r.positionals.slice(want.length + (v.optional ? 1 : 0)).join(" ")}`);
  for (const [k, o] of Object.entries(v.opts)) {
    for (const x of [r.values[k] ?? []].flat())
      if (o.choices && !o.choices.includes(x)) usageError(synopsis(name, v), `argument --${k}: invalid choice: '${x}' (choose from ${o.choices.join(", ")})`);
    r.values[k] ??= o.default;
  }
  if (!v.opts.check?.multiple) return { ...r.values, positionals: r.positionals };
  // card edit's --check names an existing check; the others' a new one.
  const usage = synopsis(name, v);
  return { ...r.values, positionals: r.positionals, ...(name === "card edit" ? { metrics: metricsOf(r.tokens, usage) } : { checks: checksOf(r.tokens, usage) }) };
}

export async function main(argv: string[]): Promise<number> {
  const [verb, sub] = argv;
  if (verb === "init" || verb === "launch") {
    console.error(`jstack ${verb}: use the installed user-owned jstack under ~/Library/Application Support/jstack/bin, not this checkout's script`);
    return REFUSED;
  }
  if (NATIVE.includes(verb)) {
    const cmd = nativeTool(verb === "integrate" ? "go-core" : "jstack", HERE);
    const p = spawnSync(cmd, argv, { stdio: "inherit" });
    if (p.error) console.error(nativeInstall(cmd));
    return p.status ?? 2;
  }
  const group = GROUPS.includes(verb);
  const name = group ? `${verb} ${sub ?? ""}` : verb;
  if (verb === "-h" || verb === "--help" || (group && (sub === "-h" || sub === "--help"))) {
    console.log(topUsage(group ? verb : undefined));
    return 0;
  }
  if (!(name in VERBS)) usageError(topUsage(group ? verb : undefined), group ? `${verb} needs one of ${topUsage(verb).split("{")[1].split("}")[0].replaceAll(",", ", ")}` : `no verb ${verb ?? ""}`.trim());
  const a = parse(name, VERBS[name], argv.slice(group ? 2 : 1));
  let env: Envelope;
  if (verb === "rehearse") {
    if (a.resume && (a.kitchen || a.output)) usageError(synopsis(name, VERBS[name]), "--resume uses the kitchen and output of that run");
    const { rehearse } = await import("../harness/rehearsal.ts");
    try {
      const result = await rehearse({ kitchen: a.kitchen ?? process.cwd(), output: a.output, resume: a.resume });
      env = envelope(name, result.ok ? DONE : ISSUES, { folder: result.root }, result.ok ? [] : [err("rehearsal-stopped", result.message, result.next ?? "Read rehearsal-report.html in the rehearsal folder.")], []);
      if (a.json) console.log(dumps(env));
      else if (result.ok) console.log(`${result.message}\nReport: ${path.join(result.root, "rehearsal-report.html")}`);
      else printText(env);
      return env.exit;
    } catch (error) {
      env = envelope(name, COULD_NOT_RUN, null, [err("rehearsal-unavailable", (error as Error).message, "Use a bound kitchen and a disposable output folder.")], []);
      if (a.json) console.log(dumps(env));
      else printText(env);
      return env.exit;
    }
  }
  if (verb === "card") {
    const [id, item] = a.positionals;
    const text = a.positionals.slice(1);
    const { agent, model, result, evidence, note, ready, title, body, priority, slice, checks, metrics, estimate, confidence, words, chef, owner, back, keep, at } = a;
    // card edit's --why belongs to each --check, in metrics.
    const why = sub === "edit" ? undefined : a.why;
    env = await card(sub, a.kitchen, { id, item, text, agent, model, result, evidence, note, ready, title, body, priority, slice, checks, metrics, estimate, confidence, why, words, chef, owner, back, keep, at });
  } else if (verb === "station") env = station(sub, { slice: a.positionals[0], holder: a.holder });
  else if (verb === "canvas") env = canvasTidy(a["dry-run"]);
  else if (verb === "line-check") {
    const r = lineCheck(station);
    env = envelope(name, r.exit, r.data, r.errors, r.sources);
  } else if (verb === "commit") {
    const r = await commit(sub, { plan: a.plan });
    env = envelope(name, r.exit, r.data, r.errors, r.sources);
  } else if (verb === "doc") {
    const file = a.positionals[0];
    const r = sub === "render" ? await docRender(file, a.out) : sub === "show" ? await docShow(file, a.frame) : await docCheck(a.positionals);
    env = envelope(name, r.exit, r.data, r.errors, []);
  } else return 2;
  if (a.json) console.log(dumps(env));
  else printText(env);
  return env.exit;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
