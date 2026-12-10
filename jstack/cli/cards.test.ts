// Tests for the card verbs (jstack.ts card ...) and the card library they write through. Run: bun test jstack/cli/
// Each test copies fixtures/kitchen/ (the cards the display's tests also read) into a temp dir.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Card, parseCard, serialiseCard } from "../dashboard/core/cards/card.ts";
import { apply, humanOnly, Refused } from "../dashboard/core/cards/rules.ts";
import { change, stamp } from "../dashboard/core/cards/store.ts";
import { cardsGet } from "../dashboard/core/cards/plans-client.ts";
import { livePlans } from "../dashboard/core/cards/plans.testkit.ts";
import { newSeed } from "../dashboard/core/cards/proof.ts";
import { card, ownerKeychain } from "./jstack.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const FIXTURES = fileURLToPath(new URL("fixtures/kitchen/", import.meta.url));
const CARDS = ".plans/studio/cards";

let k: string;
const cardPath = (id: string) => path.join(k, CARDS, `${id}.md`);
const text = (id: string) => fs.readFileSync(cardPath(id), "utf8");
const read = (id: string): Card => {
  const parsed = parseCard(text(id), `${CARDS}/${id}.md`);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.why);
  return parsed.card;
};
function cli(...args: string[]) {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, "card", ...args, "--kitchen", k, "--json"], { encoding: "utf8", timeout: 30_000 });
  const env = JSON.parse(p.stdout);
  assert.equal(env.exit, p.status, JSON.stringify(env));
  return { code: p.status, env };
}
const code = (r: { code: number | null; env: { errors: { code: string }[] } }) => [r.code, r.env.errors[0]?.code];

beforeEach(() => {
  k = fs.mkdtempSync(path.join(os.tmpdir(), "cards-"));
  fs.cpSync(FIXTURES, k, { recursive: true });
});
afterEach(() => fs.rmSync(k, { recursive: true, force: true }));

describe("format", () => {
  const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, CARDS, name), "utf8");
  const parse = (t: string, name = "PS-13.md") => {
    const p = parseCard(t, `${CARDS}/${name}`);
    assert.ok(p.ok, p.ok ? "" : p.why);
    return p.card;
  };

  test("the fixtures read and write back byte for byte", () => {
    for (const name of fs.readdirSync(path.join(FIXTURES, CARDS)).filter((n) => n.endsWith(".md"))) assert.equal(serialiseCard(parse(fixture(name), name)), fixture(name), name);
  });

  test("values that YAML would misread are quoted", () => {
    const card = parse(fixture("PS-13.md"));
    for (const title of ["null", "Yes", "12", "a: b", "ends in space ", "# hash", "-dash"]) {
      const out = serialiseCard({ ...card, title });
      assert.equal(parse(out).title, title);
      assert.ok(out.includes('title: "'), title);
    }
  });

  test("a bad card names what is wrong", () => {
    const good = fixture("PS-13.md");
    for (const [t, why] of [
      ["no front matter", /---/],
      [good.slice(0, good.indexOf("\n---\n") + 1), /closing/],
      [good.replace("status: ready", "status: started"), /status/],
      [good.replace("status: ready", "status: ready\ncolour: red"), /colour/],
    ] as const) {
      const p = parseCard(t, `${CARDS}/PS-13.md`);
      assert.ok(!p.ok);
      assert.match(p.why, why);
    }
  });
});

test("CARD-8 card show and log from a station work the main checkout's cards", () => {
  const git = (cwd: string, ...args: string[]) => assert.equal(spawnSync("git", ["-C", cwd, "-c", "core.hooksPath=no-hooks", ...args]).status, 0, args.join(" "));
  git(k, "init", "-q", "-b", "main");
  for (const [key, v] of [["user.name", "t"], ["user.email", "t@t"]]) git(k, "config", key, v);
  // The cards are git-ignored, as in a kitchen: a station has none of its own.
  fs.writeFileSync(path.join(k, ".gitignore"), ".plans/\n.stations/\n");
  git(k, "add", ".gitignore");
  git(k, "commit", "-qm", "base");
  const station = path.join(k, ".stations", "A");
  git(k, "worktree", "add", "-q", "-b", "slice/A", station);
  const here = (...args: string[]) => spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, "card", ...args, "--json"], { cwd: station, encoding: "utf8", timeout: 30_000 });
  const shown = here("show", "PS-13");
  assert.equal(shown.status, 0, shown.stdout);
  assert.equal(JSON.parse(shown.stdout).data.id, "PS-13");
  const logged = here("log", "PS-13", "from the station", "--agent", "cook-a");
  assert.equal(logged.status, 0, logged.stdout);
  assert.equal(read("PS-13").log.at(-1)?.text, "from the station");
  assert.ok(!fs.existsSync(path.join(station, ".plans")));
});

describe("card verify receipt", () => {
  function tastedCard() {
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-C", k, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const save = (rel: string, body: string) => {
      const file = path.join(k, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    };
    const id = "PS-13";
    const original = read(id);
    const command = "echo receipt-fallback; exit 7";
    save(`${CARDS}/${id}.md`, serialiseCard({
      ...original, status: "review", agent: "current-cook",
      acceptance: [
        { ...original.acceptance[0], how: "command", command },
        { ...original.acceptance[0], id: "a2", how: "command", command: "grep -qx 'lock input' bun.lock" },
      ],
    }));
    const lock = "lock input\n";
    save("bun.lock", lock);
    save(".gitignore", ".scratch/\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("add", "-A");
    git("commit", "-qm", "landed card");
    const commit = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    save("bun.lock", "dirty checkout\n");
    const orch = ".scratch/orchestration";
    save(`${orch}/lanes/taste/verdict.md`, `PASS ${commit}\n`);
    save(`${orch}/landed-leases/${commit}.jsonl`, '["earlier-cook","current-cook"]\n');
    const log = `${orch}/receipts/a1.log`;
    const body = "taster ran a1\n";
    save(log, body);
    const version = spawnSync(process.env.GO || "go", ["version"], { encoding: "utf8" });
    assert.equal(version.status, 0, version.stderr);
    const toolchain = { bun: process.versions.bun, go: version.stdout.trim() };
    const digest = (text: string) => createHash("sha256").update(text).digest("hex");
    const receipt = {
      commit, tree, card: id, item: "a1", command, toolchain, inputs: digest([tree, lock, toolchain.bun, toolchain.go].join("\0")),
      exit: 0, log, logSha256: digest(body), by: "independent-taster", at: "2026-12-01T10:00:00Z",
    };
    return { commit, receipt, save, writeReceipt: (value: Partial<typeof receipt>) => save(`${orch}/receipts/${commit}.jsonl`, `truncated row\n${JSON.stringify({ ...receipt, ...value })}\n`) };
  }

  test("reuses a receipt, runs the other command on the clean commit and signs as the verifier", () => {
    const { commit, receipt, writeReceipt } = tastedCard();
    writeReceipt({});
    const r = cli("verify", receipt.card, "--agent", "verifier");
    const after = cli("show", receipt.card).env.data.acceptance;
    assert.deepEqual([r.code, ...after.map(({ verified }: Card["acceptance"][number]) => [verified?.result, verified?.by, verified?.note])], [
      0, ["pass", "verifier", `verified pass from receipt ${receipt.log}`],
      ["pass", "verifier", `its command passed at ${commit.slice(0, 12)}, which a taster passed`],
    ]);
  });

  for (const [name, change] of [
    ["commit", { commit: "0".repeat(40) }], ["tree", { tree: "0".repeat(40) }], ["inputs", { inputs: "0".repeat(64) }],
    ["Bun", { toolchain: { bun: "other", go: "" } }], ["Go", { toolchain: { bun: process.versions.bun, go: "other" } }],
    ["earlier lease holder", { by: "Earlier-Cook." }], ["card", { card: "PS-12" }], ["item", { item: "a2" }],
    ["command", { command: "true" }], ["failed taste", { exit: 1 }], ["tampered log", { logSha256: "0".repeat(64) }],
  ] as const) {
    test(`falls back to the command for a receipt with mismatched ${name}`, () => {
      const { receipt, writeReceipt } = tastedCard();
      writeReceipt(change);
      const r = cli("verify", receipt.card, receipt.item, "--agent", "verifier");
      assert.deepEqual([...code(r), read(receipt.card).acceptance[0].verified, r.env.errors[0]?.message.endsWith("receipt-fallback")],
        [1, "command-failed", null, true]);
    });
  }
});

for (const ignored of [false, true]) {
  test(`KT-59 an executive chef move can be undone with ${ignored ? "ignored" : "tracked"} plans`, () => {
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git(k, "init", "-q");
    git(k, "config", "user.name", "Test");
    git(k, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(k, ".gitignore"), ignored ? ".plans/\n" : "");
    git(k, "add", ".");
    git(k, "commit", "-qm", "base");
    const base = git(k, "rev-parse", "HEAD");

    const moved = cli("move", "PS-13", "idea", "--chef", "executive chef");
    assert.equal(moved.code, 0, JSON.stringify(moved.env));
    const plans = path.join(k, ".plans");
    const commit = git(plans, "log", "-1", "--format=%H%n%s%n%b", "--", ".");
    assert.match(commit, /\ncard: PS-13 moved to idea\n.*\n.*\nCard-By: executive chef$/);
    assert.equal(git(k, "rev-parse", "HEAD"), ignored ? base : commit.split("\n")[0]);
    if (ignored) assert.equal(git(plans, "remote"), "");

    const undone = cli("undo", commit.split("\n")[0]!, "--chef", "executive chef");
    assert.equal(undone.code, 0, JSON.stringify(undone.env));
    const card = cli("show", "PS-13").env.data;
    assert.deepEqual([card.status, card.archived], ["ready", null]);
  });
}

describe("verbs", () => {
  test("list shows every card, and --ready only the ready ones", () => {
    const approvedAt = "2026-12-04T08:00:00+11:00";
    fs.writeFileSync(cardPath("PS-13"), serialiseCard({ ...read("PS-13"), kind: "security", approvedAt }));
    let r = cli("list");
    assert.deepEqual([r.code, r.env.data.cards.map((c: Card) => c.id)], [0, ["PS-12", "PS-13"]]);
    assert.deepEqual(r.env.data.cards[0].acceptance, { items: 2, claimed: 1, verified: 0 });
    r = cli("list", "--ready");
    assert.deepEqual(r.env.data.cards.map((c: Card) => c.id), ["PS-13"]);
    assert.deepEqual([r.env.data.cards[0].kind, r.env.data.cards[0].approvedAt], ["security", approvedAt]);
  });

  test("list names a broken card and still lists the rest", () => {
    fs.writeFileSync(cardPath("PS-12"), "---\nid: PS-12\n");
    const r = cli("list");
    assert.deepEqual([...code(r), r.env.data.cards.map((c: Card) => c.id)], [1, "bad-card", ["PS-13"]]);
  });

  test("show gives the whole card with its body", () => {
    let r = cli("show", "PS-13");
    assert.deepEqual([r.code, r.env.data.status, r.env.data.path], [0, "ready", `${CARDS}/PS-13.md`]);
    assert.ok(r.env.data.body.startsWith("When a cook takes a card"));
    r = cli("show", "PS-99");
    assert.deepEqual([...code(r), r.env.data], [2, "no-card", null]);
  });

  test("a ready card goes from take to review, and the human's words never change", () => {
    const before = read("PS-13");
    assert.equal(cli("take", "PS-13", "--agent", "cook-1").code, 0);
    assert.equal(cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "shots/held.png", "--note", "The name shows under the title").code, 0);
    assert.equal(cli("suggest", "PS-13", "Show", "the", "agent's", "face", "too").code, 0);
    assert.equal(cli("log", "PS-13", "Checked in Safari as well").code, 0);
    const r = cli("review", "PS-13");
    assert.deepEqual([r.code, r.env.data.status, r.env.data.did], [0, "review", "moved to review"]);

    const after = read("PS-13");
    assert.deepEqual([after.agent, after.status], ["cook-1", "review"]);
    assert.equal(after.acceptance[0].claim?.by, "cook-1");
    assert.equal(after.acceptance[0].verified, null);
    assert.deepEqual(after.suggestions, [{ ...after.suggestions[0], id: "s1", by: "cook-1", text: "Show the agent's face too", state: "open" }]);
    assert.deepEqual(
      after.log.slice(2).map((l) => l.text),
      ["took the card", "claimed a1: pass", "suggested s1", "Checked in Safari as well", "moved to review"],
    );
    assert.deepEqual([after.body, after.title, after.acceptance[0].text], [before.body, before.title, before.acceptance[0].text]);
    assert.equal(text("PS-13"), serialiseCard(after));
  });

  test("assignment model survives review and is cleared before the next take", () => {
    const id = "PS-13";
    const model = "openai-codex/gpt-6.2-sol";
    const took = cli("take", id, "--agent", "cook-1", "--model", model);
    assert.equal(took.code, 0, JSON.stringify(took.env));
    assert.deepEqual([took.env.data.agent, took.env.data.agentModel], ["cook-1", model]);
    assert.equal(cli("claim", id, "a1", "--result", "pass", "--evidence", "shots/held.png", "--note", "Checked the title").code, 0);
    assert.equal(cli("review", id).code, 0);
    assert.equal(cli("show", id).env.data.agentModel, model);
    const reset = cli("move", id, "ready", "--chef", "executive chef");
    assert.equal(reset.code, 0, JSON.stringify(reset.env));
    assert.ok(!("agentModel" in cli("show", id).env.data));
    assert.equal(cli("take", id, "--agent", "cook-2").code, 0);
    const retaken = cli("show", id).env.data;
    assert.equal(retaken.agent, "cook-2");
    assert.ok(!("agentModel" in retaken));
  });

  test("an agent takes only a ready card, and nothing changes when refused", () => {
    const was = text("PS-12");
    const r = cli("take", "PS-12", "--agent", "cook-1");
    assert.deepEqual(code(r), [3, "not-ready"]);
    assert.ok(r.env.errors[0].fix.includes("card list --ready"));
    assert.equal(text("PS-12"), was);
  });

  test("claims need the card taken by you and an item not yet passed", () => {
    const claim = (...extra: string[]) => cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "y", ...extra);
    assert.deepEqual(code(claim()), [3, "not-taken"]);
    cli("take", "PS-13", "--agent", "cook-1");
    assert.deepEqual(code(claim("--agent", "cook-2")), [3, "not-yours"]);
    assert.deepEqual(code(cli("claim", "PS-13", "a9", "--result", "pass", "--evidence", "x", "--note", "y")), [2, "no-item"]);
    assert.deepEqual(code(cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "two\nlines")), [2, "bad-text"]);
    const card = read("PS-13");
    card.acceptance[0].verified = { result: "pass", by: "Ben", at: stamp(new Date()), note: "Seen" };
    fs.writeFileSync(cardPath("PS-13"), serialiseCard(card));
    assert.deepEqual(code(cli("claim", "PS-13", "a1", "--result", "fail", "--evidence", "x", "--note", "y")), [3, "verified"]);
  });

  test("review needs a claim on every item", () => {
    cli("take", "PS-13", "--agent", "cook-1");
    const r = cli("review", "PS-13");
    assert.deepEqual(code(r), [3, "unclaimed"]);
    assert.ok(r.env.errors[0].fix.includes("card claim PS-13 a1"));
    assert.equal(read("PS-13").status, "doing");
  });

  test("suggesting on an untaken card needs a name", () => {
    assert.deepEqual(code(cli("suggest", "PS-13", "Split it")), [2, "no-agent"]);
    assert.equal(cli("suggest", "PS-13", "Split it", "--agent", "cook-4").code, 0);
    assert.equal(read("PS-13").status, "ready");
  });

  test("propose makes an agent's idea, its words and slices in the body and its priority left to the chef", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    const r = cli("propose", "studio", "--title", "Sort the board by priority", "--body", "The chef asked.", "--slice", "KB1 sort", "--slice", "KB2 badge", "--priority", "P1", "--agent", "exec-chef");
    assert.deepEqual([r.code, r.env.data.id, r.env.data.status, r.env.data.did], [0, "PS-14", "idea", "proposed"]);
    const c = read("PS-14");
    assert.deepEqual([c.owner, c.agent, c.priority, c.acceptance], ["exec-chef", "exec-chef", null, []]);
    assert.equal(c.body, "The chef asked.\n\n## Slices\n\n- KB1 sort\n- KB2 badge\n\nProposed priority: P1. The chef sets it.\n");
    assert.equal(humanOnly(null, c), null);
    assert.deepEqual(code(cli("propose", "nowhere", "--title", "x", "--agent", "exec-chef")), [3, "refused"]);
  });

  /** Five checks as an agent gives them, each with its metric: a command, or --look and why no command can for the last. */
  const five = (tag: string) =>
    [1, 2, 3, 4, 5].flatMap((n) => ["--check", `${tag} check ${n}`, ...(n === 5 ? ["--look", "Only the chef can judge how it reads"] : ["--command", `npm test -- ${tag}-${n}`])]);
  /** A command line the CLI refuses before it reads a card: exit 2 and why, on stderr. */
  const usage = (...args: string[]) => {
    const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, "card", ...args, "--kitchen", k], { encoding: "utf8" });
    return [p.status, p.stderr.split("\n").find((l) => l.startsWith("jstack: error:"))];
  };

  test("propose --check writes five checks, each with its metric, as the agent's open suggested checks, and no acceptance item", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    const r = cli("propose", "studio", "--title", "Sort the board", ...five("sort"), "--agent", "exec-chef");
    assert.equal(r.code, 0);
    const c = read("PS-14");
    assert.deepEqual(c.acceptance, []);
    assert.deepEqual(
      c.suggestions.map((s) => [s.id, s.by, s.kind, s.text, s.how, s.command, s.state]),
      [...[1, 2, 3, 4].map((n) => [`s${n}`, "exec-chef", "check", `sort check ${n}`, "command", `npm test -- sort-${n}`, "open"]), ["s5", "exec-chef", "check", "sort check 5", "look", null, "open"]],
    );
    assert.equal(humanOnly(null, c), null);
    assert.deepEqual(code(cli("propose", "studio", "--title", "x", ...five("x").map((a) => (a === "x check 1" ? "two\nlines" : a)), "--agent", "exec-chef")), [2, "bad-text"]);
    assert.deepEqual(code(cli("propose", "studio", "--title", "x", ...five("x").slice(0, 12), "--agent", "exec-chef")), [2, "bad-checks"]);
  });

  test("approving an idea leaves it in Idea and preserves its open checks", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    assert.equal(cli("propose", "studio", "--title", "Sort the board", ...five("sort"), "--agent", "exec-chef").code, 0);
    const before = read("PS-14");
    const approved = cli("approve", "PS-14", "--chef", "executive chef");
    assert.deepEqual([approved.code, approved.env.data.did], [0, "approved the idea"]);
    const card = read("PS-14");
    assert.ok(card.approvedAt);
    assert.deepEqual([card.status, card.acceptance, card.suggestions], ["idea", before.acceptance, before.suggestions]);
  });

  test("card lint reports an incomplete proposal in the write result without writing it again", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    const made = cli("propose", "studio", "--title", "Keep the editor size", "--body", "Restore the size when reopening a saved editor.",
      "--slice", "Reopen the saved editor", "--priority", "P1", "--agent", "executive-chef");
    assert.equal(made.code, 0);
    assert.deepEqual(made.env.data.lint.map((v: { code: string }) => v.code), ["card-estimate", "card-checks"]);
    const id = made.env.data.id as string;
    assert.deepEqual(code(cli("lint", id)), [1, "card-estimate"]);
    assert.equal(read(id).log.length, 1);

    const proposed = cli("suggest", id, ...five("editor"));
    assert.equal(proposed.code, 0);
    assert.deepEqual(proposed.env.data.lint.map((v: { code: string }) => v.code), ["card-estimate"]);
    const sized = cli("suggest", id, "--estimate", "0.2-0.4", "--confidence", "3", "--why", "Like the last editor preference");
    assert.equal(sized.code, 0);
    assert.equal(sized.env.data.lint, undefined);
    const before = text(id);
    assert.deepEqual(code(cli("lint", id)), [0, undefined]);
    assert.equal(text(id), before);
    assert.equal(read(id).status, "idea");
  });

  test("card lint catches plain-text bug reports and self-passing checks in existing files", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    const made = cli("propose", "studio", "--title", "Restore the editor size", "--body", "Restore the size when reopening a saved editor.",
      "--slice", "Reopen the saved editor", "--priority", "P1", "--estimate", "0.2", "--confidence", "3", "--why", "Like the zoom setting",
      ...five("editor").map((a) => a === "npm test -- editor-1" ? "true" : a), "--agent", "executive-chef");
    const id = made.env.data.id as string;
    const c = read(id);
    fs.writeFileSync(cardPath(id), serialiseCard({ ...c, kind: "bug", body: `## Issue\n\n## Proposed fix\n\n${c.body}` }));
    const before = text(id);
    const result = cli("lint", id);
    assert.equal(result.code, 1);
    assert.deepEqual(result.env.errors.map((v: { code: string }) => v.code),
      ["card-issue", "card-check-metric", "card-checks"]);
    assert.equal(text(id), before);
  });

  test("card lint refuses a duplicate ID rather than diagnosing an unrelated card", () => {
    const other = path.join(k, ".plans/other/cards");
    fs.mkdirSync(other, { recursive: true });
    fs.copyFileSync(cardPath("PS-13"), path.join(other, "PS-13.md"));
    assert.deepEqual(code(cli("lint", "PS-13")), [2, "duplicate-card"]);
  });

  test("moving an idea to Ready requires an accepted check and leaves the other proposals open", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    assert.equal(cli("propose", "studio", "--title", "Sort the board", ...five("sort"), "--agent", "exec-chef").code, 0);
    const chef = ["--chef", "executive chef"];
    const before = text("PS-14");
    const refused = cli("move", "PS-14", "ready", ...chef);
    assert.deepEqual(code(refused), [3, "refused"]);
    assert.match(refused.env.errors[0].message, /needs at least one acceptance item/);
    assert.equal(text("PS-14"), before);

    assert.equal(cli("decide", "PS-14", "s1", "accept", ...chef).code, 0);
    const moved = cli("move", "PS-14", "ready", ...chef);
    assert.deepEqual([moved.code, moved.env.data.did], [0, "moved to ready"]);
    const card = read("PS-14");
    assert.deepEqual(
      [card.status, card.approvedAt, card.acceptance.map((a) => a.text), card.suggestions.map((s) => s.state)],
      ["ready", undefined, ["sort check 1"], ["accepted", "open", "open", "open", "open"]],
    );
  });

  test("a check with no metric, or a metric with no check, is refused before anything is written", () => {
    assert.deepEqual(usage("suggest", "PS-13", "--check", "It shows a name", "--agent", "exec-chef"), [2, 'jstack: error: --check "It shows a name" has no metric: give it --command <the command that proves it>, or --look <why no command can>']);
    assert.deepEqual(usage("suggest", "PS-13", "--command", "npm test", "--check", "It shows a name"), [2, "jstack: error: --command npm test has no --check of its own before it"]);
    assert.deepEqual(usage("suggest", "PS-13", "--check", "x", "--how", "maybe"), [2, "jstack: error: argument --how: invalid choice: 'maybe' (choose from look)"]);
  });

  test("suggest --check adds five checks to an idea card, and to no other; a new set closes the agent's open ones as replaced", () => {
    assert.deepEqual(code(cli("suggest", "PS-13", ...five("name"), "--agent", "exec-chef")), [3, "refused"]);
    fs.writeFileSync(cardPath("PS-13"), text("PS-13").replace("status: ready", "status: idea"));
    const was = read("PS-13");
    let r = cli("suggest", "PS-13", ...five("name"), "--agent", "exec-chef");
    assert.deepEqual([r.code, r.env.data.did], [0, "suggested checks s1, s2, s3, s4, s5"]);
    const first = read("PS-13");
    assert.deepEqual(first.acceptance, was.acceptance);
    assert.equal(humanOnly(was, first), null);

    // The chef accepts one; the agent's next set closes the other four, and leaves the accepted one alone.
    const accepted = apply(first, { do: "decide", suggestion: "s2", state: "accepted" }, { kind: "human", name: "Ben" }, stamp(new Date()));
    fs.writeFileSync(cardPath("PS-13"), serialiseCard(accepted));
    r = cli("suggest", "PS-13", ...five("better"), "--agent", "exec-chef");
    assert.deepEqual([r.code, r.env.data.did], [0, "suggested checks s6, s7, s8, s9, s10; replaced s1, s3, s4, s5"]);
    const c = read("PS-13");
    assert.deepEqual(
      c.suggestions.map((s) => s.state),
      ["replaced", "accepted", "replaced", "replaced", "replaced", "open", "open", "open", "open", "open"],
    );
    assert.equal(humanOnly(accepted, c), null);
    // Only its own agent's newer set closes a suggestion; anything else is the chef's decision.
    const closed = { ...accepted, suggestions: accepted.suggestions.map((s) => (s.state === "open" ? { ...s, state: "replaced" as const } : s)) };
    assert.equal(humanOnly(accepted, closed), "it decides or changes a suggestion");
    assert.equal(humanOnly(accepted, { ...c, suggestions: c.suggestions.map((s, n) => (n >= 5 ? { ...s, by: "cook-9" } : s)) }), "it decides or changes a suggestion");
  });

  test("the executive chef decides a suggestion with accept or accepted, reject or rejected", () => {
    fs.writeFileSync(cardPath("PS-13"), text("PS-13").replace("status: ready", "status: idea"));
    cli("suggest", "PS-13", ...five("name"), "--agent", "cook-1");
    const decide = (s: string, verdict: string) => cli("decide", "PS-13", s, verdict, "--chef", "executive chef");
    assert.deepEqual(code(decide("s1", "maybe")), [2, "bad-text"]);
    for (const [s, verdict] of [["s1", "accept"], ["s2", "accepted"], ["s3", "reject"], ["s4", "rejected"]]) assert.equal(decide(s!, verdict!).code, 0);
    assert.deepEqual(read("PS-13").suggestions.map((s) => s.state), ["accepted", "accepted", "rejected", "rejected", "open"]);
  });

  test("card edit --check changes how a check or a suggested check is proved, and a look check needs its reason", () => {
    fs.writeFileSync(cardPath("PS-13"), text("PS-13").replace("status: ready", "status: idea"));
    cli("suggest", "PS-13", ...five("name"), "--agent", "cook-1");
    const edit = (...args: string[]) => cli("edit", "PS-13", ...args, "--chef", "executive chef");
    assert.equal(edit("--check", "a1", "--how", "test", "--command", "npm test -- names").code, 0);
    assert.deepEqual(code(edit("--check", "s1", "--how", "look")), [2, "look-check"]);
    // s5 is the set's look check: a second open one is refused until s5 is given a command.
    assert.deepEqual(code(edit("--check", "s1", "--how", "look", "--why", "Only Ben can judge it")), [2, "look-check"]);
    assert.equal(edit("--check", "s5", "--how", "command", "--command", "npm test -- s5").code, 0);
    assert.equal(edit("--check", "s1", "--how", "look", "--why", "Only Ben can judge it").code, 0);
    const c = read("PS-13");
    assert.deepEqual(c.acceptance.map((i) => [i.id, i.how, i.command]), [["a1", "command", "npm test -- names"]]);
    // CARD-7: s1 made the look check goes last, taking the next id.
    assert.deepEqual(c.suggestions.map((s) => [s.id, s.how, s.why ?? null]), [...[2, 3, 4, 5].map((n) => [`s${n}`, "command", null]), ["s6", "look", "Only Ben can judge it"]]);
    assert.deepEqual(code(edit("--check", "a1")), [2, "bad-text"]);
  });

  /** PS-13 as an idea with suggested checks s1 to s5, in a kitchen under git: card edit commits each change. */
  const editable = () => {
    fs.writeFileSync(cardPath("PS-13"), text("PS-13").replace("status: ready", "status: idea"));
    cli("suggest", "PS-13", ...five("name"), "--agent", "cook-1");
    const git = (...args: string[]) => spawnSync("git", ["-C", k, ...args], { encoding: "utf8" }).stdout.trim();
    for (const args of [["init", "-q"], ["config", "user.name", "t"], ["config", "user.email", "t@t"], ["config", "core.hooksPath", "no-hooks"], ["add", "-A"], ["commit", "-qm", "the kitchen"]]) git(...args);
    const edit = (...args: string[]) => cli("edit", "PS-13", ...args, "--chef", "executive chef");
    const metrics = () => [read("PS-13").acceptance[0]!.command, read("PS-13").suggestions[0]!.command];
    return { git, edit, metrics, base: git("rev-parse", "HEAD") };
  };

  test("CARD-9 card edit with several --check flags changes every one named, in one commit", () => {
    const { git, edit, metrics, base } = editable();
    const r = edit("--check", "a1", "--how", "command", "--command", "npm test -- a", "--check", "s1", "--how", "test", "--command", "npm test -- b");
    assert.equal(r.code, 0, JSON.stringify(r.env));
    assert.deepEqual(
      [metrics(), git("rev-list", "--count", `${base}..HEAD`), git("log", "-1", "--format=%s")],
      [["npm test -- a", "npm test -- b"], "1", "card: PS-13 changed how a1 is checked from a look to `npm test -- a`; changed how s1 is checked from `npm test -- name-1` to `npm test -- b`"],
    );
  });

  test("CARD-9 card edit changes none of its checks when one named cannot change", () => {
    const { git, edit, metrics, base } = editable();
    const was = metrics();
    assert.deepEqual(code(edit("--check", "a1", "--command", "npm test -- a", "--check", "s9", "--command", "npm test -- b")), [3, "refused"]);
    assert.deepEqual([metrics(), git("rev-parse", "HEAD")], [was, base]);
  });

  test("CARD-9 card edit's metric option with no --check before it, given twice, or a check named twice is a usage error", () => {
    assert.deepEqual(
      [
        usage("edit", "PS-13", "--how", "look", "--check", "a1", "--chef", "c"),
        usage("edit", "PS-13", "--check", "a1", "--command", "x", "--command", "y", "--chef", "c"),
        usage("edit", "PS-13", "--check", "a1", "--command", "x", "--check", "a1", "--command", "y", "--chef", "c"),
      ],
      [
        [2, "jstack: error: --how look has no --check before it"],
        [2, "jstack: error: --check a1 has --command twice"],
        [2, "jstack: error: --check a1 is named twice"],
      ],
    );
  });

  test("suggest --words offers new words, --slice alone new slices; the newest replaces the agent's open ones, and accepting makes them the chef's", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    cli("propose", "studio", "--title", "Sort", "--body", "The chef asked.", "--slice", "KB1 sort", "--priority", "P1", "--agent", "exec-chef");
    const was = read("PS-14");
    let r = cli("suggest", "PS-14", "--slice", "KB1 sort by priority", "--slice", "KB2 badge");
    assert.deepEqual([r.code, r.env.data.did], [0, "suggested new words s1"]);
    assert.equal(read("PS-14").suggestions[0]!.text, "The chef asked.\n\n## Slices\n\n- KB1 sort by priority\n- KB2 badge\n\nProposed priority: P1. The chef sets it.\n");
    r = cli("suggest", "PS-14", "--words", "Sort the board.\n\nP0 first.", "--slice", "KB1 sort");
    assert.deepEqual([r.code, r.env.data.did], [0, "suggested new words s2; replaced s1"]);
    const c = read("PS-14");
    assert.deepEqual([c.body, c.suggestions.map((s) => [s.kind, s.state])], [was.body, [["words", "replaced"], ["words", "open"]]]);
    assert.equal(c.suggestions[1]!.text, "Sort the board.\n\nP0 first.\n\n## Slices\n\n- KB1 sort\n");
    assert.equal(humanOnly(was, c), null);
    assert.deepEqual(usage("suggest", "PS-14", "--words", "x", "--check", "y", "--how", "look"), [2, "jstack: error: give one of --check or --words, not both"]);

    const ben = { kind: "human", name: "Ben" } as const;
    const accepted = apply(c, { do: "decide", suggestion: "s2", state: "accepted" }, ben, stamp(new Date()));
    assert.deepEqual([accepted.body, accepted.log.at(-1)?.text], [c.suggestions[1]!.text, "accepted s2 as the words"]);
    assert.equal(humanOnly(c, accepted), "it changes the body");
    assert.throws(() => apply(c, { do: "decide", suggestion: "s2", state: "accepted" }, { kind: "agent", name: "exec-chef" }, stamp(new Date())), /may not decide/);
  });

  test("the agent sizes a card: propose or suggest --estimate sets its range, confidence and reason, and logs it; the chef's size stays his", () => {
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    const est = ["--estimate", "0.3-0.7", "--confidence", "3", "--why", "Like the last board slice"];
    assert.equal(cli("propose", "studio", "--title", "Sort the board", ...est, "--agent", "exec-chef").code, 0);
    const c = read("PS-14");
    assert.deepEqual(c.estimate, { range: "0.3-0.7", confidence: "3", why: "Like the last board slice", by: "exec-chef", at: c.created });
    assert.equal(c.log.at(-1)?.text, "estimated 0.3–0.7% of the week, confidence 3: Like the last board slice");
    assert.equal(humanOnly(null, c), null);
    assert.deepEqual(code(cli("propose", "studio", "--title", "x", "--estimate", "1-2", "--agent", "exec-chef")), [2, "bad-text"]);
    assert.deepEqual(code(cli("suggest", "PS-14", "--estimate", "2-1", "--confidence", "2", "--why", "w")), [2, "bad-text"]);

    const r = cli("suggest", "PS-14", "--estimate", "1-2%", "--confidence", "2", "--why", "Bigger than it looked");
    assert.deepEqual([r.code, read("PS-14").estimate?.range], [0, "1-2"]);
    assert.equal(humanOnly(c, read("PS-14")), null);
    // Only an idea card is the agent's to size.
    assert.deepEqual(code(cli("suggest", "PS-13", "--estimate", "1", "--confidence", "2", "--why", "w", "--agent", "exec-chef")), [3, "refused"]);

    // The chef changes it: the range is his, with no confidence or reason, and no agent's estimate replaces it.
    const ben = { kind: "human", name: "Ben" } as const;
    const his = apply(read("PS-14"), { do: "estimate", range: "3" }, ben, stamp(new Date()));
    assert.deepEqual([his.estimate?.range, his.estimate?.confidence, his.estimate?.why, his.log.at(-1)?.text], ["3", null, null, "set the size to 3% of the week"]);
    assert.equal(humanOnly(read("PS-14"), his), "it changes the size");
    const back = { ...his, estimate: { ...c.estimate!, at: stamp(new Date()) } };
    assert.equal(humanOnly(his, back), "it changes the size");
    assert.throws(() => apply(his, { do: "estimate", range: "1", confidence: "4", why: "w" }, { kind: "agent", name: "exec-chef" }, stamp(new Date())), /Ben set PS-14's size/);
  });
});

describe("rules", () => {
  const idea = (): Card => ({ ...read("PS-13"), status: "idea", agent: "exec-chef", acceptance: [], suggestions: [] });

  test("a new card needs no owner key only as an agent's idea with no priority", () => {
    assert.equal(humanOnly(null, idea()), null);
    assert.match(humanOnly(null, { ...idea(), status: "ready" }) ?? "", /new card in ready/);
    assert.match(humanOnly(null, { ...idea(), priority: "P1" }) ?? "", /with a priority/);
    assert.match(humanOnly(null, { ...idea(), agent: null }) ?? "", /no agent proposing it/);
    assert.match(humanOnly(null, { ...idea(), acceptance: read("PS-13").acceptance }) ?? "", /acceptance items/);
  });

  test("a new card carries no suggestion but its agent's open checks; accepting a check makes it an item with its metric, or the chef's own words", () => {
    const check = { id: "s1", by: "exec-chef", at: "2026-11-30T12:00:00Z", kind: "check" as const, text: "It sorts by priority", how: "command" as const, command: "npm test -- sort", state: "open" as const };
    assert.equal(humanOnly(null, { ...idea(), suggestions: [check] }), null);
    for (const s of [{ ...check, kind: "change" as const }, { ...check, state: "accepted" as const }, { ...check, by: "cook-1" }])
      assert.match(humanOnly(null, { ...idea(), suggestions: [s] }) ?? "", /suggestions other than its agent's open checks/);
    const ben = { kind: "human", name: "Ben" } as const;
    const c = { ...idea(), suggestions: [check, { ...check, id: "s2", text: "P0 comes first", how: "look" as const, command: null }] };
    const accepted = apply(c, { do: "decide", suggestion: "s1", state: "accepted" }, ben, stamp(new Date()));
    assert.deepEqual(accepted.acceptance, [{ id: "a1", text: "It sorts by priority", how: "command", command: "npm test -- sort", claim: null, verified: null }]);
    assert.equal(accepted.log.at(-1)?.text, "accepted s1 as a1");
    assert.deepEqual(apply(c, { do: "decide", suggestion: "s2", state: "rejected" }, ben, stamp(new Date())).acceptance, []);
    // Edited, then approved: his words and his metric, and he never has to choose how unless he types a command.
    const his = apply(c, { do: "decide", suggestion: "s2", state: "accepted", text: "P0 cards come first in every lane", how: "command", command: "npm test -- p0" }, ben, stamp(new Date()));
    assert.deepEqual(his.acceptance, [{ id: "a1", text: "P0 cards come first in every lane", how: "command", command: "npm test -- p0", claim: null, verified: null }]);
    assert.equal(his.log.at(-1)?.text, "accepted s2 as a1, edited");
    assert.equal(his.suggestions[1]!.text, "P0 comes first");
    assert.throws(() => apply(c, { do: "decide", suggestion: "s1", state: "rejected", text: "x" }, ben, stamp(new Date())), /Only a check is accepted in your own words/);
  });

  test("only a human sets the priority", () => {
    const c = read("PS-13");
    assert.equal(humanOnly(c, { ...c, priority: "P0" }), "it changes the priority");
    assert.throws(() => apply(c, { do: "priority", priority: "P0" }, { kind: "agent", name: "cook-1" }, stamp(new Date())), /may not change acceptance items or priority/);
    assert.equal(apply(c, { do: "priority", priority: "P0" }, { kind: "human", name: "Ben" }, stamp(new Date())).priority, "P0");
  });

  test("only the chef archives a card: it keeps its file and ID, leaves the agents' list, and nothing changes it until he brings it back", () => {
    const ben = { kind: "human", name: "Ben" } as const;
    const cook = { kind: "agent", name: "cook-1" } as const;
    const c = read("PS-13");
    assert.throws(() => apply(c, { do: "archive", archived: true }, cook, stamp(new Date())), /agents may not archive a card/);
    const put = apply(c, { do: "archive", archived: true }, ben, stamp(new Date()));
    assert.deepEqual([put.archived, put.log.at(-1)?.text, humanOnly(c, put)], [put.updated, "archived", "it archives the card"]);
    assert.throws(() => apply(put, { do: "move", to: "doing" }, cook, stamp(new Date())), /PS-13 is archived; bring it back/);
    fs.writeFileSync(cardPath("PS-13"), serialiseCard(put));

    // The list marks it; an agent never sees it as ready, and cannot take it.
    assert.deepEqual(cli("list").env.data.cards.map((x: { id: string; archived: string | null }) => [x.id, !!x.archived]), [["PS-12", false], ["PS-13", true]]);
    assert.deepEqual(cli("list", "--ready").env.data.cards, []);
    assert.deepEqual(code(cli("take", "PS-13", "--agent", "cook-1")), [3, "archived"]);
    // A proposal never takes an archived card's ID.
    fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\n---\n");
    fs.writeFileSync(cardPath("PS-12"), serialiseCard(apply(read("PS-12"), { do: "archive", archived: true }, ben, stamp(new Date()))));
    assert.equal(cli("propose", "studio", "--title", "Next", "--agent", "exec-chef").env.data.id, "PS-14");

    const back = apply(put, { do: "archive", archived: false }, ben, stamp(new Date()));
    assert.deepEqual([back.archived, back.log.at(-1)?.text, humanOnly(put, back)], [null, "brought back from the archive", "it brings the card back from the archive"]);
  });
});

describe("writes", () => {
  const cook3 = { kind: "agent", name: "cook-3" } as const;
  const refusedWith = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

  test("CARD-2 concurrent writes lose nothing", async () => {
    const codes = await Promise.all(
      Array.from({ length: 8 }, async (_, n) => {
        const [exit] = await once(spawn(process.execPath, ["--no-install", "--no-env-file", JSTACK, "card", "log", "PS-12", `line ${n}`, "--kitchen", k, "--json"], { stdio: "ignore" }), "exit");
        return exit;
      }),
    );
    assert.deepEqual(codes, Array(8).fill(0));
    const texts = read("PS-12").log.map((l) => l.text);
    assert.deepEqual(texts.slice(-8).sort(), Array.from({ length: 8 }, (_, n) => `line ${n}`));
    assert.ok(!fs.existsSync(`${cardPath("PS-12")}.lock`));
  });

  test("a change underneath is reapplied once, then refused", async () => {
    let calls = 0;
    // A human's editor saves between the read and the save.
    const humanEdits = () => {
      calls += 1;
      if (calls === 1) fs.writeFileSync(cardPath("PS-12"), text("PS-12").replace("Board: open it fast", "Board: open it faster"));
    };
    const card = await change(k, "PS-12", { do: "log", text: "after the edit" }, cook3, { check: humanEdits });
    assert.deepEqual([calls, card.title, card.log.at(-1)?.text], [2, "Board: open it faster", "after the edit"]);

    const alwaysEdited = () => fs.writeFileSync(cardPath("PS-12"), `${text("PS-12")}more\n`);
    await assert.rejects(change(k, "PS-12", { do: "log", text: "x" }, cook3, { check: alwaysEdited }), refusedWith("card-changed"));
    assert.ok(text("PS-12").endsWith("more\nmore\n"));
    assert.deepEqual(fs.readdirSync(path.join(k, CARDS)).filter((n) => n.endsWith(".tmp")), []);
  });

  test("a held lock refuses, and a left-behind one is cleared", async () => {
    const lock = `${cardPath("PS-12")}.lock`;
    fs.writeFileSync(lock, "4242\n");
    await assert.rejects(change(k, "PS-12", { do: "log", text: "x" }, cook3), refusedWith("card-locked"));
    const stale = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, stale, stale);
    await change(k, "PS-12", { do: "log", text: "x" }, cook3);
    assert.ok(!fs.existsSync(lock));
  });
});

describe("card list in a bound kitchen", () => {
  const scratch = fileURLToPath(new URL("../../.scratch/test/", import.meta.url));
  fs.mkdirSync(scratch, { recursive: true });
  const base = `${fs.mkdtempSync(path.join(scratch, "cards-bound-"))}/`;
  after(() => fs.rmSync(base, { recursive: true, force: true }));
  const keychain = ownerKeychain.read;
  afterEach(() => (ownerKeychain.read = keychain));
  type Listed = { cards: { id: string; version: string }[] };

  test("R-PLANS-21 lists the cards the display shows, all from the plans tip, with the chef's Keychain key", async () => {
    const { code, seed } = livePlans(base, ["PS-3", "PS-4"], ["PS-5"]);
    const asked: string[] = [];
    ownerKeychain.read = (account) => (asked.push(account), seed);
    const listed = await card("list", code, { owner: "plate" });
    assert.equal(listed.exit, 0, JSON.stringify(listed.errors));
    const shown = (await (await cardsGet(code)(new Request("http://127.0.0.1:3333/api/cards", { headers: { "x-dashboard-owner": seed } }))).json()) as Listed;
    const rows = (listed.data as unknown as Listed).cards.map((c) => [c.id, c.version]);
    assert.deepEqual(rows, shown.cards.map((c) => [c.id, c.version]));
    assert.deepEqual(rows.map(([id]) => id), ["PS-3", "PS-4"]);
    assert.deepEqual(asked, ["plate"]);
  });

  test("refuses without --owner, naming the flag, and with a key that is not the chef's", async () => {
    const { code } = livePlans(base, ["PS-3"], ["PS-5"]);
    ownerKeychain.read = () => assert.fail("the Keychain is read only for --owner");
    const bare = await card("list", code, {});
    assert.equal(bare.exit, 3);
    assert.match(bare.errors[0]!.message, /--owner/);
    ownerKeychain.read = () => newSeed();
    const wrong = await card("list", code, { owner: "plate" });
    assert.deepEqual([wrong.exit, wrong.data], [3, null]);
  });
});
