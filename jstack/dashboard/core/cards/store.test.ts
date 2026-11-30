import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModuleDef } from "../contract.ts";
import { handleWrite, OWNER_HEADER } from "../writes.ts";
import type { Action, Actor } from "./index.ts";
import { change, create, loadCard } from "./store.ts";
import { cardWrites } from "./writes.ts";

const root = fileURLToPath(new URL("../../../../.scratch/test/k1/", import.meta.url));
const ben: Actor = { kind: "human", name: "Ben" };
const cook: Actor = { kind: "agent", name: "cook-1" };
const other: Actor = { kind: "agent", name: "cook-2" };
const file = (id: string) => `${root}.plans/studio/cards/${id}.md`;

const refused = async (p: Promise<unknown>, why: RegExp) => {
  await expect(p).rejects.toThrow(why);
};
const act = (id: string, a: Action, who: Actor = ben, seen?: string) => change(root, id, a, who, { seen });
/** A card in ready with one acceptance item, a1. */
async function ready() {
  const { id } = await create(root, { area: "studio", title: "Open the board fast", body: "My words.\n" }, ben);
  await act(id, { do: "addItem", text: "Opens in under 100 ms", how: "command", command: "npm run bench" });
  await act(id, { do: "move", to: "ready" });
  return id;
}

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}.plans/studio`, { recursive: true });
  fs.writeFileSync(`${root}.plans/studio/README.md`, "---\ntitle: Studio\nprefix: PS\n---\n");
});

describe("card rules", () => {
  it("lets only a human move a card to ready or done", async () => {
    const { id } = await create(root, { area: "studio", title: "An idea" }, ben);
    await act(id, { do: "addItem", text: "It works", how: "look" });
    await refused(act(id, { do: "move", to: "ready" }, cook), /only a human moves a card to ready/);
    await act(id, { do: "move", to: "ready" });
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "move", to: "review" }, cook);
    await refused(act(id, { do: "move", to: "done" }, cook), /only a human moves a card to done/);
    await refused(act(id, { do: "move", to: "shaping" }, cook), /only a human/);
    expect((await loadCard(root, id)).status).toBe("review");
  });

  it("moves a card to ready only with an acceptance item", async () => {
    const { id } = await create(root, { area: "studio", title: "An idea" }, ben);
    await refused(act(id, { do: "move", to: "ready" }), /at least one acceptance item/);
  });

  it("moves a card to done only when every item is verified pass", async () => {
    const id = await ready();
    await act(id, { do: "addItem", text: "Lanes read Idea to Done", how: "look" });
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "claim", item: "a1", result: "pass", evidence: ".scratch/bench.log" }, cook);
    await act(id, { do: "move", to: "review" }, cook);
    await refused(act(id, { do: "move", to: "done" }), /a1, a2 are not/);
    await act(id, { do: "verify", item: "a1", result: "pass" });
    await act(id, { do: "verify", item: "a2", result: "fail", note: "Done is first" });
    await refused(act(id, { do: "move", to: "done" }), /a2 is not/);
    await act(id, { do: "verify", item: "a2", result: "pass" });
    expect((await act(id, { do: "move", to: "done" })).status).toBe("done");
  });

  it("lets an agent take only a ready card, and work only its own", async () => {
    const { id: idea } = await create(root, { area: "studio", title: "An idea" }, ben);
    await refused(act(idea, { do: "move", to: "doing" }, cook), /takes only a ready card/);
    const id = await ready();
    expect((await act(id, { do: "move", to: "doing" }, cook)).agent).toBe("cook-1");
    await refused(act(id, { do: "claim", item: "a1", result: "pass", evidence: "x.log" }, other), /only the agent working/);
    await refused(act(id, { do: "move", to: "review" }, other), /only the agent working/);
  });

  it("never lets an agent verify, edit the human's words or decide", async () => {
    const id = await ready();
    const card = await loadCard(root, id);
    await refused(act(id, { do: "verify", item: "a1", result: "pass" }, cook), /agents never verify/);
    await refused(act(id, { do: "edit", field: "body", was: card.body, to: "Better words" }, cook), /may not edit/);
    await refused(act(id, { do: "editItem", item: "a1", was: "Opens in under 100 ms", text: "Opens", how: "look" }, cook), /may not/);
    await act(id, { do: "suggest", text: "Measure a cold start too" }, cook);
    await refused(act(id, { do: "decide", suggestion: "s1", state: "accepted" }, cook), /may not decide/);
    await refused(act(id, { do: "claim", item: "a1", result: "pass", evidence: "x.log" }), /a human verifies/);
    expect((await loadCard(root, id)).body).toBe("My words.\n");
  });

  it("asks for a new verdict after a new claim", async () => {
    const id = await ready();
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "claim", item: "a1", result: "pass", evidence: "run-1.log" }, cook);
    await act(id, { do: "verify", item: "a1", result: "fail", note: "Slow when cold" });
    const card = await act(id, { do: "claim", item: "a1", result: "pass", evidence: "run-2.log" }, cook);
    expect(card.acceptance[0]).toMatchObject({ claim: { evidence: "run-2.log" }, verified: null });
  });
});

describe("card writes", () => {
  it("retries a stale write once, checking the rules again on the newer card", async () => {
    const id = await ready();
    const seen = (await loadCard(root, id)).updated;
    // Someone else changes the card after the page showed it.
    fs.writeFileSync(file(id), fs.readFileSync(file(id), "utf8").replace(`updated: "${seen}"`, `updated: "2020-01-01T00:00:00Z"`));
    const card = await act(id, { do: "log", text: "Looked at it" }, ben, seen);
    expect(card.log.at(-1)?.text).toBe("Looked at it");
    // A stale edit of words that changed since is refused, not overwritten.
    await act(id, { do: "edit", field: "title", was: "Open the board fast", to: "Open it fast" }, ben);
    await refused(act(id, { do: "edit", field: "title", was: "Open the board fast", to: "Mine" }, ben, seen), /changed since you opened it/);
    expect((await loadCard(root, id)).title).toBe("Open it fast");
  });

  it("loses nothing when writes race", async () => {
    const id = await ready();
    await act(id, { do: "move", to: "doing" }, cook);
    const before = (await loadCard(root, id)).log.length;
    const writes = Array.from({ length: 24 }, (_, n) => (n % 2 ? act(id, { do: "suggest", text: `Idea ${n}` }, cook) : act(id, { do: "log", text: `Note ${n}` }, ben)));
    await Promise.all(writes);
    const card = await loadCard(root, id);
    expect(card.log.length - before).toBe(24);
    expect(new Set(card.suggestions.map((s) => s.id)).size).toBe(12);
    expect(fs.readdirSync(`${root}.plans/studio/cards`).filter((n) => !n.endsWith(".md"))).toEqual([]);
  });

  it("waits for another writer's lock, then keeps its change", async () => {
    const id = await ready();
    fs.writeFileSync(`${file(id)}.lock`, "4242 cli\n");
    const write = act(id, { do: "log", text: "From the page" });
    // A real wait: the lock is a file another process holds, so there is no event to await.
    await new Promise((r) => setTimeout(r, 100));
    expect((await loadCard(root, id)).log.at(-1)?.text).toBe("moved to ready");
    // The other writer (say the Python CLI) saves under its lock, then lets go.
    fs.writeFileSync(file(id), fs.readFileSync(file(id), "utf8").replace("My words.", "My words, edited."));
    fs.rmSync(`${file(id)}.lock`);
    const card = await write;
    expect(card.body).toBe("My words, edited.\n");
    expect(card.log.at(-1)?.text).toBe("From the page");
  });

  it("clears a lock left behind for over 30 s, and gives up on a live one after 2 s", async () => {
    const id = await ready();
    const lock = `${file(id)}.lock`;
    fs.writeFileSync(lock, "1 old\n");
    fs.utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    await act(id, { do: "log", text: "After the old lock" });
    fs.writeFileSync(lock, "1 live\n");
    await refused(act(id, { do: "log", text: "Blocked" }), /being saved by someone else/);
    fs.rmSync(lock);
    expect((await loadCard(root, id)).log.at(-1)?.text).toBe("After the old lock");
  });

  it("gives racing new cards their own IDs", async () => {
    const made = await Promise.all(Array.from({ length: 8 }, (_, n) => create(root, { area: "studio", title: `Idea ${n}` }, ben)));
    expect(made.map((c) => c.id).sort()).toEqual(["PS-1", "PS-2", "PS-3", "PS-4", "PS-5", "PS-6", "PS-7", "PS-8"]);
    await refused(create(root, { area: "studio", title: "Mine" }, cook), /only a human makes a card/);
  });

  it("runs through the display's write route, with the owner token on removal", async () => {
    const TOKEN = "t".repeat(32);
    const mod = { id: "board", writes: cardWrites({ chef: "Ben" }) } as unknown as ModuleDef;
    const post = (action: string, input: unknown, headers: Record<string, string> = {}) =>
      handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify({ module: "board", action, input }) }), [mod], { repo: { root, remote: "origin" }, ownerTokenEnv: "DASH_OWNER_TOKEN" }, { DASH_OWNER_TOKEN: TOKEN });
    const made = await post("create", { area: "studio", title: "From the page" });
    expect(await made.json()).toEqual({ ok: true, text: "PS-1" });
    const early = await post("move", { id: "PS-1", to: "ready" });
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ ok: false, why: "PS-1 needs at least one acceptance item before it is ready" });
    expect((await post("addItem", { id: "PS-1", text: "It opens", how: "look" })).status).toBe(200);
    expect((await post("removeItem", { id: "PS-1", item: "a1" })).status).toBe(403);
    expect((await post("removeItem", { id: "PS-1", item: "a1" }, { [OWNER_HEADER]: TOKEN })).status).toBe(200);
    expect((await loadCard(root, "PS-1")).log.map((e) => `${e.by}: ${e.text}`)).toEqual(["Ben: created", "Ben: added a1", "Ben: removed a1"]);
  });
});
