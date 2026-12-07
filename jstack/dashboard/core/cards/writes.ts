// The cards' writes, for a module to spread into its `writes` (core/writes.ts runs them). Every write from
// the page is the human's, the chef's, and arrives with the owner key (core/writes.ts refuses it otherwise):
// agents write through jstack's CLI, never the page. The store commits each write signed with the key, so git's
// commit gate sees the human made it. Edits check what they change (`was`) and keep the old words in git.
// Server only. A module guards it with `typeof window === "undefined" ? cardWrites(...) : {}`; the schemas are
// built inside cardWrites and the store loads inside each run, so the page's build has no use for zod or fs.
import { z } from "zod";
import type { Written, WriteSpec } from "../contract.ts";
import { type Card, ID, PRIORITIES, STATUSES } from "./card.ts";
import { type Action, type Actor, Refused } from "./rules.ts";
import type { Binding, Broker, Mutation } from "./plans-client.ts";
import type * as PlansClient from "./plans-client.ts";

/** The board's writes. In a kitchen whose binding is live, each goes to jstack's Plans writer as one signed typed call
 *  through `broker` (the installed `jstack plans write` unless a test gives another); otherwise to the in-repo board. */
export function cardWrites({ chef, dir = ".plans", broker }: { chef: string; dir?: string; broker?: Broker }): Record<string, WriteSpec> {
  const who: Actor = { kind: "human", name: chef };
  const line = z.string().max(300);
  // `operation` is the ID the page chose for this press, kept when the press is sent again, so a resend is a repeat
  // in a bound kitchen. `version` is the blob the page showed the card at there (Card.version).
  const operation = z.string().max(128).optional();
  const card = { id: z.string().regex(ID, "not a card ID"), seen: z.string().optional(), operation, version: z.string().regex(/^[0-9a-f]{40,64}$/, "not a blob").optional() };
  const item = z.string().regex(/^a\d+$/, "not an acceptance item");
  const how = z.enum(["command", "look"]);
  const command = line.nullable().optional();
  const result = z.enum(["pass", "fail"]);
  const note = line.nullable().optional();
  const words = z.object({ was: z.string(), to: z.string().max(100_000) });
  const title = { area: z.string().max(60), title: line };
  const reportText = z.string().trim().min(1).max(30_000);
  const screenshot = z.string().max(2048).refine((link) => {
    if (!URL.canParse(link)) return false;
    const url = new URL(link);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  }, "Use an HTTP or HTTPS screenshot URL without credentials");

  // The reply carries the cards as written, so the page shows them at once, not at the stream's next tick.
  const done = async (run: () => Promise<Card | Card[]>): Promise<Written> => {
    try {
      const cards = [await run()].flat();
      return { ok: true, text: cards.map((c) => c.id).join(", "), value: cards };
    } catch (e) {
      // A refused undo names the later change to undo first, so the page can say it as its History does.
      if (e instanceof Refused) return { ok: false, why: e.message, ...(e.first ? { value: { first: e.first, what: e.what } } : {}) };
      throw e;
    }
  };
  // WriteSpec's input is checked by its own schema before run; the cast only forgets the schema's type.
  const spec = <I extends z.ZodType>(s: WriteSpec<I>) => s as unknown as WriteSpec;
  // The store is imported inside run, not at the top: it needs node:fs, which the page's build cannot have.
  // The import must also sit in a `typeof window` branch: Turbopack follows an import in any function body,
  // called or not, and fails the page's build on node:fs; it drops a branch that cannot run in the browser.
  const store = () => (typeof window === "undefined" ? import("./store.ts") : Promise.reject(new Error("cards: a write ran in the browser")));
  const plans = () => (typeof window === "undefined" ? import("./plans-client.ts") : Promise.reject(new Error("cards: a write ran in the browser")));
  /** Sends one typed call to a live binding's Plans writer, or null when the kitchen is not bound. */
  const bound = async (root: string, owner: string, mutation: (p: typeof PlansClient, b: Binding) => Mutation, operation?: string) => {
    const p = await plans();
    const b = p.liveBinding(root);
    return b ? p.plansWrite(root, owner, b, [mutation(p, b)], operation, broker) : null;
  };
  /** A bound kitchen splits and undoes cards from jstack level 4. */
  const notYet = async (root: string, what: string) => {
    if ((await plans()).liveBinding(root)) throw new Refused(`${what} arrives with jstack level 4 in a bound kitchen`, "level");
  };
  /** A write that applies one action to a card, or several in turn as one commit. */
  const act = <S extends z.ZodRawShape>(shape: S, action: (input: z.infer<z.ZodObject<S & typeof card>>) => Action | Action[]) =>
    spec({
      input: z.object({ ...card, ...shape }),
      run: (input, { root, owner }) =>
        done(async () => {
          const { id, seen, operation, version } = input as { id: string; seen?: string; operation?: string; version?: string };
          const written = await bound(root, owner, (p, b) => {
            const actions = [action(input)].flat();
            // The blob the page showed: a resend is then the same request, which the broker answers with its first
            // receipt. Checking it here against the tip would refuse a resend of a change already made.
            if (version) return { kind: "card", card: id, version, by: chef, actions };
            // A page without it sent the card's updated stamp; the writer checks the blob read at the same tip.
            const { card: read, version: tip } = p.tipCard(b, id);
            if (seen !== undefined && read.updated !== seen) throw new Refused(`${id} changed since you read it; reload and try again`, "card-changed");
            return { kind: "card", card: id, version: tip, by: chef, actions };
          }, operation);
          if (written) return written;
          const { change } = await store();
          return change(root, id, action(input), who, { dir, seen, owner });
        }),
    });

  return {
    create: spec({
      input: z.union([
        z.object({ ...title, operation, kind: z.literal("feature").optional(), body: z.string().max(100_000).optional() }),
        z.object({ ...title, operation, kind: z.enum(["bug", "security"]), issue: reportText, fix: reportText, screenshots: z.array(screenshot).max(8) }),
      ]),
      run: (input, { root, owner }) =>
        done(async () => {
          const { area, title, kind } = input;
          const body = "issue" in input
            ? `## Issue\n\n${input.issue}\n\n## Proposed fix\n\n${input.fix}${input.screenshots.length ? `\n\n## Screenshots\n\n${input.screenshots.map((link, index) => `![Screenshot ${index + 1}](<${new URL(link).href}>)`).join("\n\n")}` : ""}`
            : input.body;
          const written = await bound(root, owner, () => ({ kind: "create", by: chef, card: { area, title, kind, body } }), input.operation);
          if (written) return written;
          const { create } = await store();
          return create(root, { area, title, kind, body }, who, { dir, owner });
        }),
    }),
    // Undo a card commit the board's History lists: each card back as it was, in one commit you sign.
    undo: spec({
      input: z.object({ sha: z.string().regex(/^[0-9a-f]{7,40}$/, "not a commit") }),
      run: (input, { root, owner }) =>
        done(async () => {
          await notYet(root, "Undo");
          const { undo } = await store();
          return undo(root, input.sha, who, { dir, owner });
        }),
    }),
    // The title, the words or both, as one commit; `was` is each as the page showed it.
    edit: act({ title: words.optional(), body: words.optional() }, (i) =>
      (["title", "body"] as const).flatMap((field) => (i[field] ? [{ do: "edit" as const, field, was: i[field].was, to: i[field].to }] : [])),
    ),
    // A split, as one commit: the new card takes `title` and `body`; `keep` is the words that stay, when they change.
    split: spec({
      input: z.object({ ...card, title: line, body: z.string().max(100_000).optional(), keep: words.optional() }),
      run: (input, { root, owner }) =>
        done(async () => {
          await notYet(root, "Splitting a card");
          const { split } = await store();
          return split(root, input.id, input, who, { dir, seen: input.seen, owner });
        }),
    }),
    // The chef never sizes a card, but may change an agent's estimate: the range is then his.
    estimate: act({ range: z.string().max(40) }, (i) => ({ do: "estimate", range: i.range })),
    priority: act({ priority: z.enum(PRIORITIES).nullable() }, (i) => ({ do: "priority", priority: i.priority })),
    // A look check says why no command can prove it (CARD-7): `why`.
    addItem: act({ text: line, how, command, why: note }, (i) => ({ do: "addItem", text: i.text, how: i.how, command: i.command, why: i.why })),
    editItem: act({ item, was: z.string(), text: line, how, command, why: note }, (i) => ({ do: "editItem", item: i.item, was: i.was, text: i.text, how: i.how, command: i.command, why: i.why })),
    removeItem: act({ item }, (i) => ({ do: "removeItem", item: i.item })),
    move: act({ to: z.enum(STATUSES) }, (i) => ({ do: "move", to: i.to })),
    approve: act({}, () => ({ do: "approve" })),
    archive: act({ archived: z.boolean() }, (i) => ({ do: "archive", archived: i.archived })),
    // An accepted check may be the chef's own words and metric: `text`, and a command or nothing (he looks, saying why).
    decide: act(
      { suggestion: z.string().regex(/^s\d+$/, "not a suggestion"), state: z.enum(["accepted", "rejected"]), text: line.optional(), how: how.optional(), command, why: note },
      (i) => ({ do: "decide", suggestion: i.suggestion, state: i.state, text: i.text, how: i.how, command: i.command, why: i.why ?? undefined }),
    ),
    verify: act({ item, result, note }, (i) => ({ do: "verify", item: i.item, result: i.result, note: i.note })),
    log: act({ text: line }, (i) => ({ do: "log", text: i.text })),
  };
}
