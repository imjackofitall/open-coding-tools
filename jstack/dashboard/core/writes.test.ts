import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { newSeed, publicOf, writeOwnerPublic } from "./cards/proof";
import type { ModuleDef, WriteSpec } from "./contract";
import { Conflict, handleWrite, OWNER_HEADER } from "./writes";

// Its own git repo, so its owner.pub is this test's and never the checkout's.
const root = fileURLToPath(new URL("../../../.scratch/test/d4/", import.meta.url));
const config = { repo: { root, remote: "origin" } };
const SEED = newSeed();

const Edit = z.object({ was: z.string(), text: z.string() });
let seen: { root: string; owner: string } | undefined;
// A module's write as DASH-11 asks: it saves plan.md only while the file still holds `was`.
const edit: WriteSpec<typeof Edit> = {
  input: Edit,
  run: (i, ctx) => {
    seen = ctx;
    if (fs.readFileSync(`${ctx.root}plan.md`, "utf8") !== i.was) return { ok: false, why: "plan.md changed since the page showed it" };
    fs.writeFileSync(`${ctx.root}plan.md`, i.text);
    return { ok: true };
  },
};
let flaky: ReturnType<typeof vi.fn>;
const mod = () => ({ id: "board", writes: { edit, flaky: { input: z.object({}), run: flaky } } }) as unknown as ModuleDef;

const post = (body: unknown, headers: Record<string, string> = { [OWNER_HEADER]: SEED }) =>
  handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers, body: JSON.stringify(body) }), [mod()], config);
const plan = () => fs.readFileSync(`${root}plan.md`, "utf8");

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  spawnSync("git", ["init", "-q", root]);
  writeOwnerPublic(root, publicOf(SEED)!);
  fs.writeFileSync(`${root}plan.md`, "v1");
  seen = undefined;
  flaky = vi.fn(() => {
    throw new Conflict("the plan changed while saving");
  });
});

describe("writes", () => {
  it("DASH-27 runs a write with the owner key and hands it the seed", async () => {
    const res = await post({ module: "board", action: "edit", input: { was: "v1", text: "v2" } });
    expect(res.status).toBe(200);
    expect(plan()).toBe("v2");
    expect(seen).toEqual({ root, owner: SEED });
  });

  it("DASH-27 refuses a write with no owner key, a wrong one, or only same-origin", async () => {
    const input = { module: "board", action: "edit", input: { was: "v1", text: "v2" } };
    const tries: Record<string, string>[] = [{}, { [OWNER_HEADER]: newSeed() }, { [OWNER_HEADER]: "x".repeat(64) }, { "sec-fetch-site": "same-origin" }];
    for (const headers of tries) {
      const res = await post(input, headers);
      expect(res.status).toBe(403);
      expect((await res.json()).why).toMatch(/needs the owner key: run dash open/);
    }
    expect(plan()).toBe("v1");
  });

  it("refuses every write in a repo with no owner key, and an undeclared action", async () => {
    expect((await post({ module: "board", action: "constructor", input: {} })).status).toBe(404);
    fs.rmSync(`${root}.git/jstack/owner.pub`);
    expect((await post({ module: "board", action: "edit", input: { was: "v1", text: "v2" } })).status).toBe(403);
    expect(plan()).toBe("v1");
  });

  it("DASH-11 answers 409 and keeps the newer text when the file is not what the write saw", async () => {
    fs.writeFileSync(`${root}plan.md`, "agent's edit");
    const res = await post({ module: "board", action: "edit", input: { was: "v1", text: "v2" } });
    expect(res.status).toBe(409);
    expect(plan()).toBe("agent's edit");
  });

  it("DASH-11 retries a conflict twice, then gives up with 409", async () => {
    const res = await post({ module: "board", action: "flaky", input: {} });
    expect(res.status).toBe(409);
    expect(flaky).toHaveBeenCalledTimes(3);
  });
});
