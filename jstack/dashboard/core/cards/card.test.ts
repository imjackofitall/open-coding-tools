import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { apply, type Card, CONFIDENCES, cardsCommand, PRIORITIES, parseCard, readDeck, STATUSES, serialiseCard } from "./index.ts";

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

// Words a human might type, each a trap for one writer or another: YAML's words and indicators, numbers and times,
// spaces at either end, control characters, line and page separators, a byte order mark, a lone surrogate.
const WORDS = ["null", "Yes", "N", "~", "100", "1e3", ".inf", "0x1F", " lead", "trail ", "a: b", "a #b", "# hash", "Short, human words", "it's done?", 'say "hi"', "tab\there", "Café 🍣", "- dash", "[x]", "{y}", "@me", "!tag", "&a", "*b", "| >", "%x", "`x`", "'q'", "a\\b", "a\rb", "\x00\x1b\x7f\x85", "\u2028\u2029", "\ufeff", "\ud800", "2026-11-30T12:00:00Z"];
const ENDS = ["", "\n", "\n\n", "\r\n", "\n---\n"];

/** mulberry32: a seeded random source, so a failing card is the same card on every run. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

/** A card of any shape the format allows, its text from `text`. */
function anyCard(n: number, rand: () => number, text: () => string): Card {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
  const some = <T>(max: number, f: (k: number) => T) => Array.from({ length: Math.floor(rand() * (max + 1)) }, (_, k) => f(k));
  const or = <T>(f: () => T) => (rand() < 0.5 ? null : f());
  const results = ["pass", "fail"] as const;
  const hows = ["command", "look"] as const;
  // Of every text, only the body and a suggestion's new words may span lines.
  const lines = () => [pick(ENDS.slice(0, 3)), ...some(4, () => `${text()}${pick(ENDS)}`)].join("");
  return {
    id: `PS-${n}`,
    title: text(),
    area: text(),
    status: pick(STATUSES),
    owner: text(),
    agent: or(text),
    estimate: or(() => ({ range: text(), confidence: or(() => pick(CONFIDENCES)), why: or(text), by: text(), at: text() })),
    priority: or(() => pick(PRIORITIES)),
    created: text(),
    updated: text(),
    archived: or(text),
    ...(rand() < 0.3 ? { owns: some(3, (k) => `src/${k}/${text()}`) } : {}),
    ...(rand() < 0.3 ? { dependsOn: some(2, (k) => `PS-${k + 1}`) } : {}),
    ...(rand() < 0.3 ? { slices: some(2, (k) => ({ id: `x${k}`, title: text(), words: `Words${lines()}`, state: pick(["open", "taken"] as const), allocation: or(text) })) } : {}),
    acceptance: some(3, (k) => ({
      id: `a${k + 1}`,
      text: text(),
      how: pick(hows),
      command: or(text),
      ...(rand() < 0.5 ? { why: text() } : {}),
      ...(rand() < 0.3 ? { check: text() } : {}),
      claim: or(() => ({ result: pick(results), evidence: text(), by: text(), at: text(), note: or(text) })),
      verified: or(() => ({ result: pick(results), by: text(), at: text(), note: or(text) })),
    })),
    suggestions: some(4, (k) => {
      const kind = pick(["change", "check", "words"] as const);
      return { id: `s${k + 1}`, by: text(), at: text(), kind, text: kind === "words" ? `New words${lines()}` : text(), how: or(() => pick(hows)), command: or(text), ...(rand() < 0.5 ? { why: text() } : {}), state: pick(["open", "accepted", "rejected", "replaced"] as const) };
    }),
    log: [{ at: text(), by: text(), text: text() }, ...some(3, () => ({ at: text(), by: text(), text: text() }))],
    body: lines(),
    file: `.plans/studio/cards/PS-${n}.md`,
  };
}

describe("card format", () => {
  it("keeps the runtime separate from the model and clears both when the assignment is reset", () => {
    const done = card({ status: "done", agent: "cook", agentRuntime: "omp", agentModel: "openai-codex/gpt-6.2-sol" });
    const result = parseCard(serialiseCard(done), done.file);
    expect(result).toEqual({ ok: true, card: done });
    const reset = apply(done, { do: "move", to: "idea" }, { kind: "human", name: "Ben" }, done.updated);
    expect(reset).not.toHaveProperty("agentModel");
    expect(reset).not.toHaveProperty("agentRuntime");
  });

  it("CARD-6 any card, written, reads back and writes again byte for byte", () => {
    // The cards jstack's Python CLI wrote: read and written, they are the same file.
    expect(fixtures.length).toBeGreaterThanOrEqual(2);
    for (const rel of fixtures) {
      const text = fs.readFileSync(path.join(kitchen, rel), "utf8");
      const parsed = parseCard(text, rel);
      expect(parsed.ok, rel).toBe(true);
      if (parsed.ok) expect(serialiseCard(parsed.card), rel).toBe(text);
    }
    // Any card, of any shape: one per word with that word in every field, then a thousand mixed at random.
    const rand = seeded(6);
    const mixed = () => Array.from({ length: 1 + Math.floor(rand() * 3) }, () => WORDS[Math.floor(rand() * WORDS.length)]!).join(rand() < 0.5 ? " " : "");
    const cards = [...WORDS.map((w, n) => anyCard(n + 1, rand, () => w)), ...Array.from({ length: 1000 }, (_, n) => anyCard(WORDS.length + n + 1, rand, mixed))];
    for (const c of cards) {
      const text = serialiseCard(c);
      const parsed = parseCard(text, c.file);
      expect(parsed, c.id).toEqual({ ok: true, card: c });
      if (parsed.ok) expect(serialiseCard(parsed.card), c.id).toBe(text);
      // LF only: every \r a field holds is written as JSON writes it, so only the body may carry one.
      expect(text.slice(0, text.length - c.body.length), c.id).not.toContain("\r");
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

  it("reads and writes a card's owned paths, the cards it waits on, its slices and its named checks", () => {
    const sliced = card({
      status: "ready",
      owns: ["jstack/cli/plans-board.ts", "jstack/dashboard"],
      dependsOn: ["PS-2"],
      slices: [{ id: "board", title: "Read the board", words: "Read every card.\nKeep a bad one.\n", state: "open", allocation: null }],
      acceptance: [{ id: "a1", text: "It reads", how: "command", command: "bun test", check: "plans-board", slice: "board", claim: null, verified: null }],
    });
    const text = serialiseCard(sliced);
    expect(text).toContain("archived: null\nowns:\n  - jstack/cli/plans-board.ts\n  - jstack/dashboard\ndependsOn:\n  - PS-2\nslices:\n  - id: board\n");
    expect(text).toContain("    check: plans-board\n    slice: board\n");
    expect(parseCard(text, sliced.file)).toEqual({ ok: true, card: sliced });
    // Absent fields stay absent: today's cards carry none of them.
    expect(serialiseCard(card())).not.toMatch(/owns|dependsOn|slices|check:|slice:/);
    const bad = (from: string, to: string) => parseCard(text.replace(from, to), sliced.file);
    expect(bad("  - jstack/dashboard\n", "  - ../x\n")).toMatchObject({ ok: false, why: expect.stringContaining("owns.1") });
    expect(bad("  - jstack/dashboard\n", "  - /etc\n")).toMatchObject({ ok: false });
    expect(bad("  - jstack/dashboard\n", '  - ""\n')).toMatchObject({ ok: false });
    expect(bad("  - PS-2\n", "  - two\n")).toMatchObject({ ok: false, why: expect.stringContaining("dependsOn.0") });
    expect(bad("  - id: board\n", "  - id: -board\n")).toMatchObject({ ok: false });
    expect(bad("    state: open\n", "    state: done\n")).toMatchObject({ ok: false });
    expect(bad("    slice: board\n", "    slice: other\n")).toMatchObject({ ok: false, why: expect.stringContaining("a1 names slice other") });
    // A card without slices has one, named by its ID.
    const plain = card({ acceptance: [{ id: "a1", text: "It reads", how: "command", command: "bun test", slice: "PS-1", claim: null, verified: null }] });
    expect(parseCard(serialiseCard(plain), plain.file)).toEqual({ ok: true, card: plain });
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

describe("the card library in an installed jstack", () => {
  it("CARD-11 binding.ts and proof.ts load from a copy of core with no packages", () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "card-core-")));
    try {
      fs.cpSync(fileURLToPath(new URL("..", import.meta.url)), path.join(tmp, "core"), { recursive: true });
      // The files are a temporary copy, named at run time, so the child loads them by path.
      const load = "for (const f of process.argv.slice(1)) await import(f);";
      const files = ["binding.ts", "proof.ts"].map((f) => path.join(tmp, "core/cards", f));
      const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "-e", load, ...files], { cwd: tmp, env: { PATH: "/usr/bin:/bin", NODE_ENV: "test" }, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
