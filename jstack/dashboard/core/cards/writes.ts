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

export function cardWrites({ chef, dir = ".plans" }: { chef: string; dir?: string }): Record<string, WriteSpec> {
  const who: Actor = { kind: "human", name: chef };
  const line = z.string().max(300);
  const card = { id: z.string().regex(ID, "not a card ID"), seen: z.string().optional() };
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
  /** A write that applies one action to a card, or several in turn as one commit. */
  const act = <S extends z.ZodRawShape>(shape: S, action: (input: z.infer<z.ZodObject<S & typeof card>>) => Action | Action[]) =>
    spec({
      input: z.object({ ...card, ...shape }),
      run: (input, { root, owner }) =>
        done(async () => {
          const { change } = await store();
          const { id, seen } = input as { id: string; seen?: string };
          return change(root, id, action(input), who, { dir, seen, owner });
        }),
    });

  return {
    create: spec({
      input: z.union([
        z.object({ ...title, kind: z.literal("feature").optional(), body: z.string().max(100_000).optional() }),
        z.object({ ...title, kind: z.enum(["bug", "security"]), issue: reportText, fix: reportText, screenshots: z.array(screenshot).max(8) }),
      ]),
      run: (input, { root, owner }) =>
        done(async () => {
          const { create } = await store();
          if (!("issue" in input)) return create(root, input, who, { dir, owner });
          const { area, title, kind, issue, fix, screenshots } = input;
          const images = screenshots.map((link, index) => `![Screenshot ${index + 1}](<${new URL(link).href}>)`);
          const body = `## Issue\n\n${issue}\n\n## Proposed fix\n\n${fix}${images.length ? `\n\n## Screenshots\n\n${images.join("\n\n")}` : ""}`;
          return create(root, { area, title, kind, body }, who, { dir, owner });
        }),
    }),
    // Undo a card commit the board's History lists: each card back as it was, in one commit you sign.
    undo: spec({
      input: z.object({ sha: z.string().regex(/^[0-9a-f]{7,40}$/, "not a commit") }),
      run: (input, { root, owner }) =>
        done(async () => {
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
