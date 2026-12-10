import { describe, expect, it } from "vitest";
import type { Card } from "./card.ts";
import { type Actor, apply, humanOnly } from "./rules.ts";

const at = "2026-12-08T10:00:00Z";
const jstack: Actor = { kind: "jstack", name: "jstack" };
const chef: Actor = { kind: "chef", name: "Chiperus" };

const card = (over: Partial<Card> = {}): Card => ({
  id: "PS-1",
  title: "A card",
  area: "studio",
  status: "ready",
  owner: "Ben",
  agent: null,
  estimate: null,
  priority: null,
  created: at,
  updated: at,
  archived: null,
  acceptance: [{ id: "a1", text: "It works", how: "command", command: "bun test", claim: null, verified: null }],
  suggestions: [],
  log: [],
  body: "Words",
  file: ".plans/studio/cards/PS-1.md",
  ...over,
});
const sliced = (over: Partial<Card> = {}) =>
  card({
    slices: [
      { id: "one", title: "One", words: "First", state: "open", allocation: null },
      { id: "two", title: "Two", words: "Second", state: "taken", allocation: "alloc-2" },
    ],
    ...over,
  });

describe("taking a slice", () => {
  it("moves a ready card to doing, sets its agent and marks an explicit slice taken by the allocation", () => {
    const was = sliced();
    const now = apply(was, { do: "take", slice: "one", holder: "cook-1", allocation: "alloc-1" }, jstack, at);
    expect(now).toMatchObject({ status: "doing", agent: "cook-1" });
    expect(now.slices![0]).toEqual({ id: "one", title: "One", words: "First", state: "taken", allocation: "alloc-1" });
    expect(now.slices![1]).toEqual(was.slices![1]);
    expect(now.log.at(-1)).toEqual({ at, by: "jstack", text: "took slice one for cook-1" });
    // jstack's take is not a change only the chef makes, so git's gate passes it without the owner's key.
    expect(humanOnly(was, now)).toBeNull();
  });

  it("takes the implicit slice of a card without slices by the card's ID", () => {
    const now = apply(card(), { do: "take", slice: "PS-1", holder: "cook-1", allocation: "alloc-1" }, jstack, at);
    expect(now).toMatchObject({ status: "doing", agent: "cook-1" });
    expect(now).not.toHaveProperty("slices");
    expect(() => apply(now, { do: "take", slice: "PS-1", holder: "cook-2", allocation: "alloc-2" }, jstack, at)).toThrow(expect.objectContaining({ code: "slice-taken" }));
    expect(() => apply(now, { do: "take", slice: "PS-1", holder: "cook-1", allocation: "alloc-2", was: null }, jstack, at)).toThrow(expect.objectContaining({ code: "slice-taken" }));
    // A resume names the launch it replaces, and takes the card again.
    expect(apply(now, { do: "take", slice: "PS-1", holder: "cook-2", allocation: "alloc-2", was: "alloc-1" }, jstack, at)).toMatchObject({ status: "doing", agent: "cook-2" });
  });

  it("takes a card in review back to doing only for a correction naming the launch it replaces", () => {
    const landed = card({ status: "review", agent: "cook-1" });
    expect(() => apply(landed, { do: "take", slice: "PS-1", holder: "cook-2", allocation: "alloc-2" }, jstack, at)).toThrow(expect.objectContaining({ code: "not-ready" }));
    expect(apply(landed, { do: "take", slice: "PS-1", holder: "cook-2", allocation: "alloc-2", was: "alloc-1" }, jstack, at)).toMatchObject({ status: "doing", agent: "cook-2" });
  });

  it("takes a taken slice again only for a launch that replaces the one holding it", () => {
    const take = { do: "take", slice: "two", holder: "cook-2", allocation: "alloc-3" } as const;
    const was = sliced({ status: "doing", agent: "cook-1" });
    const now = apply(was, { ...take, was: "alloc-2" }, jstack, at);
    expect(now.slices![1]).toMatchObject({ state: "taken", allocation: "alloc-3" });
    expect(humanOnly(was, now)).toBeNull();
    expect(() => apply(was, { ...take, was: "alloc-9" }, jstack, at)).toThrow(expect.objectContaining({ code: "slice-taken" }));
    expect(() => apply(was, { ...take, was: null }, jstack, at)).toThrow(expect.objectContaining({ code: "slice-taken" }));
  });

  it("refuses an actor other than jstack, an unknown slice, a taken slice and a card not ready or doing", () => {
    const take = { do: "take", slice: "one", holder: "cook-1", allocation: "alloc-1" } as const;
    for (const who of [chef, { kind: "human", name: "Ben" }, { kind: "agent", name: "cook-1" }] as Actor[]) expect(() => apply(sliced(), take, who, at)).toThrow();
    expect(() => apply(sliced(), { ...take, slice: "three" }, jstack, at)).toThrow(expect.objectContaining({ code: "no-slice" }));
    expect(() => apply(card(), { ...take, slice: "one" }, jstack, at)).toThrow(expect.objectContaining({ code: "no-slice" }));
    expect(() => apply(sliced(), { ...take, slice: "two" }, jstack, at)).toThrow(expect.objectContaining({ code: "slice-taken" }));
    expect(() => apply(sliced({ status: "idea" }), take, jstack, at)).toThrow(expect.objectContaining({ code: "not-ready" }));
    expect(() => apply(sliced({ archived: at }), take, jstack, at)).toThrow(expect.objectContaining({ code: "archived" }));
    // jstack takes and does nothing else.
    expect(() => apply(sliced(), { do: "log", text: "hello" }, jstack, at)).toThrow(expect.objectContaining({ code: "actor" }));
  });
});

describe("scoping a card", () => {
  it("adds owned paths sorted and once each, and refuses a path out of the repo", () => {
    const now = apply(card({ owns: ["src/b"] }), { do: "scope", paths: ["src/a", "src/b", "docs"] }, chef, at);
    expect(now.owns).toEqual(["docs", "src/a", "src/b"]);
    expect(humanOnly(card({ owns: ["src/b"] }), now)).toBe("it changes the paths the card owns");
    for (const p of ["../x", "/etc", "", "a//b", "a/./b"]) expect(() => apply(card(), { do: "scope", paths: [p] }, chef, at)).toThrow(expect.objectContaining({ code: "bad-path" }));
    expect(() => apply(card(), { do: "scope", paths: ["src"] }, { kind: "agent", name: "cook-1" }, at)).toThrow();
  });
});
