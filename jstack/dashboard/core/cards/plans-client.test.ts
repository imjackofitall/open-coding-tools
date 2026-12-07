import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModuleDef } from "../contract.ts";
import { handleWrite, OWNER_HEADER } from "../writes.ts";
import { canonical, type BrokerAnswer } from "./plans-client.ts";
import { newSeed, publicOf, writeOwnerPublic } from "./proof.ts";
import { cardWrites } from "./writes.ts";

const base = fileURLToPath(new URL("../../../../.scratch/test/plans-client/", import.meta.url));
const code = `${base}code/`;
const plans = `${base}plans/`;
const git = (dir: string, ...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const card = fs.readFileSync(fileURLToPath(new URL("../../fixtures/kitchen/.plans/studio/cards/PS-3.md", import.meta.url)), "utf8");
let seed = "";

/** A code checkout bound live to a plans checkout that holds the studio area at .plans/demo/studio. */
beforeEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(`${plans}.plans/demo/studio/cards`, { recursive: true });
  fs.writeFileSync(`${plans}.plans/demo/studio/README.md`, "---\ntitle: Studio\nprefix: PS\n---\n");
  fs.writeFileSync(`${plans}.plans/demo/studio/cards/PS-3.md`, card);
  for (const dir of [code, plans]) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", dir === plans ? "plans" : "main");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first");
  }
  git(plans, "add", "-A");
  git(plans, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "board");
  seed = newSeed();
  writeOwnerPublic(code, publicOf(seed)!);
  const binding = { kitchen: "demo.0123456789abcdef", namespace: "demo", plans_root: plans.slice(0, -1), plans_branch: "refs/heads/plans" };
  fs.writeFileSync(`${code}.git/jstack/binding.json`, JSON.stringify({ state: "live", binding }));
});

/** The display's write route, with a broker that checks each envelope against the chef's key and keeps it. */
function display(answer: BrokerAnswer = { exit: 0, data: { events: [] }, errors: [] }) {
  const sent: { envelope: { operation: string; destination: string; verb: string; request: { mutations: unknown[] }; time: number }; signature: string }[] = [];
  const broker = async (root: string, signed: string) => {
    const wire = JSON.parse(signed);
    const key = createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(publicOf(seed)!, "hex")]), format: "der", type: "spki" });
    const payload = Buffer.concat([Buffer.from("jstack-chef-request-v1\0"), Buffer.from(canonical(wire.envelope))]);
    expect(root).toBe(code);
    expect(verify(null, payload, key, Buffer.from(wire.signature, "hex"))).toBe(true);
    sent.push(wire);
    return answer;
  };
  const mod = { id: "board", writes: cardWrites({ chef: "Ben", broker }) } as unknown as ModuleDef;
  const post = (action: string, input: unknown) =>
    handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { [OWNER_HEADER]: seed }, body: JSON.stringify({ module: "board", action, input }) }), [mod], { repo: { root: code, remote: "origin" } });
  return { sent, post };
}

describe("the display in a bound kitchen", () => {
  it("sends each board action as one signed plans write, versioned by the blob at the plans tip", async () => {
    const { sent, post } = display();
    const version = git(plans, "rev-parse", "plans:.plans/demo/studio/cards/PS-3.md").stdout.trim();
    const res = await post("priority", { id: "PS-3", seen: "2026-11-30T09:00:00Z", priority: "P1", operation: "page-op-1" });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.envelope).toMatchObject({ operation: "page-op-1", destination: "demo.0123456789abcdef", verb: "plans write" });
    expect(sent[0]!.envelope.request.mutations).toEqual([{ kind: "card", card: "PS-3", version, by: "Ben", actions: [{ do: "priority", priority: "P1" }] }]);
    // Nothing was written to an in-repo board.
    expect(fs.existsSync(`${code}.plans`)).toBe(false);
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
