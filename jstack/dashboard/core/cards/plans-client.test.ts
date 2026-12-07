import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModuleDef } from "../contract.ts";
import { handleWrite, OWNER_HEADER } from "../writes.ts";
import { boundDeck, canonical, cardsGet, type BrokerAnswer } from "./plans-client.ts";
import { fixtureCard, git, livePlans } from "./plans.testkit.ts";
import { newSeed, publicOf } from "./proof.ts";
import { cardWrites } from "./writes.ts";

const base = fileURLToPath(new URL("../../../../.scratch/test/plans-client/", import.meta.url));
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
let code = "";
let plans = "";
let seed = "";

/** A code checkout bound live to a plans checkout holding PS-3 and PS-4; the retired in-repo board holds PS-5. */
beforeEach(() => {
  ({ code, plans, seed } = livePlans(base, ["PS-3", "PS-4"], ["PS-5"]));
});
const commit = (message: string) => {
  git(plans, "add", "-A");
  git(plans, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
};
const blob = (id: string) => git(plans, "rev-parse", `plans:.plans/demo/studio/cards/${id}.md`).stdout.trim();

describe("the display's reads in a bound kitchen", () => {
  const get = (headers: Record<string, string> = { [OWNER_HEADER]: seed }) => cardsGet(code)(new Request("http://127.0.0.1:3333/api/cards", { headers }));

  it("R-PLANS-25 shows the namespace's cards at the plans tip, each with its blob, never the retired board or an unsaved edit", async () => {
    const file = `${plans}.plans/demo/studio/cards/PS-3.md`;
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("title: Export a patch as a file", "title: Unsaved words"));
    const res = await get();
    expect(res.status).toBe(200);
    const { cards } = (await res.json()) as { cards: { id: string; title: string; version: string }[] };
    expect(cards.map((c) => [c.id, c.version])).toEqual([["PS-3", blob("PS-3")], ["PS-4", blob("PS-4")]]);
    expect(cards[0]!.title).toBe("Export a patch as a file");
  });

  it("R-PLANS-15 answers nothing without the chef's owner proof", async () => {
    for (const headers of [{}, { [OWNER_HEADER]: newSeed() }] as Record<string, string>[]) {
      const res = await get(headers);
      expect(res.status).toBe(403);
      expect(await res.json()).not.toHaveProperty("cards");
    }
    expect(() => boundDeck(code, newSeed())).toThrow(/owner/);
  });

  it("leaves an unbound kitchen to its in-repo board", async () => {
    fs.rmSync(`${code}.git/jstack/binding.json`);
    expect(boundDeck(code, seed)).toBeNull();
    expect((await get()).status).toBe(404);
  });
});

/** The display's write route, with a broker that checks each envelope against the chef's key and keeps it. */
function display(answer: BrokerAnswer | ((wire: Sent) => BrokerAnswer) = { exit: 0, data: { events: [] }, errors: [] }) {
  const sent: Sent[] = [];
  const broker = async (root: string, signed: string) => {
    const wire = JSON.parse(signed);
    const key = createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(publicOf(seed)!, "hex")]), format: "der", type: "spki" });
    const payload = Buffer.concat([Buffer.from("jstack-chef-request-v1\0"), Buffer.from(canonical(wire.envelope))]);
    expect(root).toBe(code);
    expect(verify(null, payload, key, Buffer.from(wire.signature, "hex"))).toBe(true);
    sent.push(wire);
    return typeof answer === "function" ? answer(wire) : answer;
  };
  const mod = { id: "board", writes: cardWrites({ chef: "Ben", broker }) } as unknown as ModuleDef;
  const post = (action: string, input: unknown) =>
    handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { [OWNER_HEADER]: seed }, body: JSON.stringify({ module: "board", action, input }) }), [mod], { repo: { root: code, remote: "origin" } });
  return { sent, post };
}
type Sent = { envelope: { operation: string; destination: string; verb: string; request: { mutations: { kind: string; version?: string }[] }; time: number }; signature: string };

/** A broker that applies each operation once, to the plans branch, and answers a repeat with its first receipt. */
function replaying() {
  const receipts = new Map<string, BrokerAnswer>();
  let applied = 0;
  const answer = (wire: Sent): BrokerAnswer => {
    const first = receipts.get(wire.envelope.operation);
    if (first) return first;
    const [m] = wire.envelope.request.mutations;
    let receipt: BrokerAnswer;
    if (m!.kind === "create") {
      fs.writeFileSync(`${plans}.plans/demo/studio/cards/PS-7.md`, fixtureCard("PS-7"));
      receipt = { exit: 0, data: { events: [{ subject: "PS-7", outcome: "created" }] }, errors: [] };
    } else if (m!.version !== blob("PS-3")) {
      receipt = { exit: 3, data: {}, errors: [{ code: "conflict", message: "PS-3 changed since it was read" }] };
    } else {
      const file = `${plans}.plans/demo/studio/cards/PS-3.md`;
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('updated: "2026-11-30T09:00:00Z"', 'updated: "2026-12-07T09:00:00Z"'));
      receipt = { exit: 0, data: { events: [] }, errors: [] };
    }
    applied++;
    commit(`op ${wire.envelope.operation}`);
    receipts.set(wire.envelope.operation, receipt);
    return receipt;
  };
  return { answer, applied: () => applied };
}

describe("a press the display sends again", () => {
  // The page lost the first reply, so it sends the same payload again: same operation, same blob.
  it("sends an edit's identical request, and the broker's first receipt answers it", async () => {
    const broker = replaying();
    const { sent, post } = display(broker.answer);
    const press = { id: "PS-3", seen: "2026-11-30T09:00:00Z", version: blob("PS-3"), priority: "P1", operation: "page-op-edit" };
    expect((await post("priority", press)).status).toBe(200);
    const again = await post("priority", press);
    expect([again.status, broker.applied()]).toEqual([200, 1]);
    expect(sent.map((w) => [w.envelope.operation, canonical(w.envelope.request)])).toEqual([
      ["page-op-edit", canonical(sent[0]!.envelope.request)],
      ["page-op-edit", canonical(sent[0]!.envelope.request)],
    ]);
    expect(sent[0]!.envelope.request.mutations[0]!.version).toBe(press.version);
  });

  it("sends a create's identical request, and makes one card", async () => {
    const broker = replaying();
    const { sent, post } = display(broker.answer);
    const press = { area: "studio", title: "Glass panel", operation: "page-op-create" };
    expect((await post("create", press)).status).toBe(200);
    const again = await post("create", press);
    expect([again.status, broker.applied()]).toEqual([200, 1]);
    expect(sent.map((w) => [w.envelope.operation, canonical(w.envelope.request)])).toEqual([
      ["page-op-create", canonical(sent[0]!.envelope.request)],
      ["page-op-create", canonical(sent[0]!.envelope.request)],
    ]);
  });
});

describe("the display in a bound kitchen", () => {
  it("sends each board action as one signed plans write, versioned by the blob at the plans tip", async () => {
    const { sent, post } = display();
    const version = git(plans, "rev-parse", "plans:.plans/demo/studio/cards/PS-3.md").stdout.trim();
    const res = await post("priority", { id: "PS-3", seen: "2026-11-30T09:00:00Z", priority: "P1", operation: "page-op-1" });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.envelope).toMatchObject({ operation: "page-op-1", destination: "demo.0123456789abcdef", verb: "plans write" });
    expect(sent[0]!.envelope.request.mutations).toEqual([{ kind: "card", card: "PS-3", version, by: "Ben", actions: [{ do: "priority", priority: "P1" }] }]);
    // Nothing was written to the retired in-repo board.
    expect(fs.readdirSync(`${code}.plans/studio/cards`)).toEqual(["PS-5.md"]);
    expect(git(code, "status", "--porcelain").stdout).toBe("");
  });

  it("refuses a stale page before sending anything, and split and undo until level 4", async () => {
    const { sent, post } = display();
    expect((await post("priority", { id: "PS-3", seen: "2020-01-01T00:00:00Z", priority: "P1" })).status).toBe(409);
    expect(await (await post("split", { id: "PS-3", title: "Half" })).json()).toMatchObject({ ok: false, why: expect.stringMatching(/level 4/) });
    expect(await (await post("undo", { sha: "abcdef1" })).json()).toMatchObject({ ok: false, why: expect.stringMatching(/level 4/) });
    expect(sent).toHaveLength(0);
  });

  it("answers the broker's refusal as the write's reason", async () => {
    const { post } = display({ exit: 3, data: {}, errors: [{ code: "conflict", message: "PS-3 changed: you read version a and it is now b" }] });
    const res = await post("priority", { id: "PS-3", priority: "P1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, why: expect.stringMatching(/PS-3 changed/) });
  });
});

describe("the display's broker", () => {
  // The login account is a stand-in (../account.testkit.ts), so the test runs neither the real launcher nor HOME's.
  it("DEST-1 the display's broker is the login account's installed launcher, whatever HOME says", () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plans-client-broker-")));
    try {
      const launcher = (home: string, name: string) => {
        const bin = path.join(home, "Library/Application Support/jstack/bin");
        fs.mkdirSync(bin, { recursive: true });
        fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh\ntouch "${tmp}/${name}"\necho '{"exit":0,"data":null,"errors":[]}'\n`, { mode: 0o755 });
      };
      launcher(path.join(tmp, "home"), "home-ran");
      launcher(path.join(tmp, "account"), "account-ran");
      const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "--preload", fileURLToPath(new URL("../account.testkit.ts", import.meta.url)), "-e",
        "const m = await import(process.argv[1]); console.log(JSON.stringify(await m.installedBroker(process.argv[2], '{}')))",
        fileURLToPath(new URL("plans-client.ts", import.meta.url)), tmp],
        { env: { HOME: path.join(tmp, "home"), JSTACK_ACCOUNT_STAND_IN: path.join(tmp, "account"), PATH: "/usr/bin:/bin", NODE_ENV: "test" }, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ exit: 0, data: null, errors: [] });
      expect([fs.existsSync(path.join(tmp, "account-ran")), fs.existsSync(path.join(tmp, "home-ran"))]).toEqual([true, false]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
