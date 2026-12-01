import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Card, cardsCommand, parseCard, readDeck, serialiseCard } from "./index.ts";

// The cards jstack's Python CLI writes and round-trips too (jstack/cli/fixtures/README.md).
const kitchen = fileURLToPath(new URL("../../../cli/fixtures/kitchen/", import.meta.url));
const fixtures = fs.globSync(".plans/*/cards/*.md", { cwd: kitchen });

const card = (over: Partial<Card> = {}): Card => ({
  id: "PS-1",
  title: "A card",
  area: "studio",
  status: "idea",
  owner: "Ben",
  agent: null,
  estimate: null,
  priority: null,
  created: "2026-11-30T12:00:00Z",
  updated: "2026-11-30T12:00:00Z",
  archived: null,
  acceptance: [],
  suggestions: [],
  log: [{ at: "2026-11-30T12:00:00Z", by: "Ben", text: "created" }],
  body: "",
  file: ".plans/studio/cards/PS-1.md",
  ...over,
});
const again = (c: Card) => {
  const parsed = parseCard(serialiseCard(c), c.file);
  if (!parsed.ok) throw new Error(parsed.why);
  return parsed.card;
};

describe("card format", () => {
  it("writes the Python CLI's fixture cards back byte for byte", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(2);
    for (const rel of fixtures) {
      const text = fs.readFileSync(path.join(kitchen, rel), "utf8");
      const parsed = parseCard(text, rel);
      expect(parsed.ok, rel).toBe(true);
      if (parsed.ok) expect(serialiseCard(parsed.card)).toBe(text);
    }
  });

  it("keeps any words a human types, through a write and a read", () => {
    const words = ["null", "Yes", "N", "100", "", " lead", "trail ", "a: b", "# hash", "Short, human words", "it's done?", 'say "hi"', "tab\there", "Café 🍣", "- dash", "[x]", "{y}", "@me", "a\\b", "2026-11-30T12:00:00Z"];
    for (const w of words.filter(Boolean)) {
      const c = card({
        title: w,
        owner: w,
        acceptance: [{ id: "a1", text: w, how: "command", command: w, claim: { result: "pass", evidence: w, by: "cook-1", at: "2026-11-30T12:00:00Z", note: w }, verified: null }],
        suggestions: [{ id: "s1", by: "cook-1", at: "2026-11-30T12:00:00Z", kind: "check", text: w, how: "command", command: w, state: "open" }],
        estimate: { range: w, confidence: "2", why: w, by: w, at: "2026-11-30T12:00:00Z" },
        body: `${w}\n---\nmore\n`,
      });
      expect(again(c), w).toEqual(c);
      expect(serialiseCard(again(c))).toBe(serialiseCard(c));
    }
  });

  it("refuses a card it cannot write back whole, and says which field", () => {
    const text = serialiseCard(card({ estimate: { range: "0.3-0.7", confidence: "3", why: "Like the last slice", by: "cook-1", at: "2026-11-30T12:00:00Z" } }));
    expect(parseCard(text.replace('confidence: "3"', 'confidence: "9"'), "x/PS-1.md")).toMatchObject({ ok: false, why: "estimate.confidence: must be one of 1, 2, 3, 4, 5" });
    expect(parseCard(text.replace("priority: null", "priority: P4"), "x/PS-1.md")).toMatchObject({ ok: false, why: "priority: must be one of P0, P1, P2, P3" });
    expect(parseCard(text.replace("priority: null", "priority: null\ncolour: red"), "x/PS-1.md")).toMatchObject({ ok: false, why: "colour: is not a card field" });
    expect(parseCard(text.replace("status: idea", "status: started"), "x/PS-1.md")).toMatchObject({ ok: false });
    expect(parseCard(text, "x/PS-2.md")).toMatchObject({ ok: false, why: "id PS-1 does not match the file name" });
    expect(parseCard("no front matter", "x/PS-1.md")).toMatchObject({ ok: false });
  });

  it("reads a card from before estimates, sized S, M or L by the chef, as not estimated, and writes no size back", () => {
    const text = serialiseCard(card()).replace("estimate: null\n", "size: M\n");
    const parsed = parseCard(text, "x/PS-1.md");
    expect(parsed).toMatchObject({ ok: true, card: { estimate: null } });
    if (parsed.ok) expect(serialiseCard(parsed.card)).toBe(serialiseCard(card()));
  });

  it("reads a card from the old shaping lane as an idea, and writes it back as one", () => {
    const text = serialiseCard(card()).replace("status: idea", "status: shaping");
    const parsed = parseCard(text, "x/PS-1.md");
    expect(parsed).toMatchObject({ ok: true, card: { status: "idea" } });
    if (parsed.ok) expect(serialiseCard(parsed.card)).toContain("\nstatus: idea\n");
  });

  it("reads every card through its command, and names a broken one", () => {
    const spec = cardsCommand(".plans");
    expect(cardsCommand(".plans/")).toBe(spec);
    const stdout = execFileSync(spec.argv[0]!, spec.argv.slice(1), { cwd: kitchen, encoding: "utf8" });
    const deck = readDeck({ done: true, code: 0, stdout: `${stdout}.plans/studio/cards/PS-9.md\0not a card\0`, stderr: "", at: 0 });
    expect(deck.ok).toBe(true);
    if (!deck.ok) return;
    expect(deck.cards.map((c) => c.id)).toEqual(["PS-12", "PS-13"]);
    // The command's view of a card is the file itself.
    for (const c of deck.cards) expect(serialiseCard(c)).toBe(fs.readFileSync(path.join(kitchen, c.file), "utf8"));
    expect(deck.problems).toEqual([{ file: ".plans/studio/cards/PS-9.md", why: "does not start with a --- line" }]);
    expect(readDeck({ done: false })).toMatchObject({ ok: false, pending: true });
    expect(() => cardsCommand("../elsewhere")).toThrow();
  });

  it("reads a card's words byte for byte, with or without a last newline, so a save's `was` matches the file", () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "deck-"));
    const dir = path.join(root, ".plans/studio/cards");
    fs.mkdirSync(dir, { recursive: true });
    const texts = {
      "PS-1": serialiseCard(card({ body: "No last newline" })),
      "PS-2": serialiseCard(card({ id: "PS-2", file: ".plans/studio/cards/PS-2.md", body: "Two at the end\n\n" })),
    };
    for (const [id, text] of Object.entries(texts)) fs.writeFileSync(path.join(dir, `${id}.md`), text);
    const spec = cardsCommand(".plans");
    const deck = readDeck({ done: true, code: 0, stdout: execFileSync(spec.argv[0]!, spec.argv.slice(1), { cwd: root, encoding: "utf8" }), stderr: "", at: 0 });
    fs.rmSync(root, { recursive: true, force: true });
    if (!deck.ok) throw new Error(deck.why);
    expect(deck.cards.map((c) => [c.id, c.body])).toEqual([["PS-1", "No last newline"], ["PS-2", "Two at the end\n\n"]]);
    for (const c of deck.cards) expect(serialiseCard(c)).toBe(texts[c.id as keyof typeof texts]);
  });
});
