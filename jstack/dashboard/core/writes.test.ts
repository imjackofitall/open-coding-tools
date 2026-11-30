import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ModuleDef, WriteSpec } from "./contract";
import { Conflict, handleWrite, OWNER_HEADER, replaceText } from "./writes";

const root = fileURLToPath(new URL("../../../.scratch/test/d4/", import.meta.url));
const TOKEN = "t".repeat(32);
const config = { repo: { root, remote: "origin" }, ownerTokenEnv: "DASH_OWNER_TOKEN" };
const env = { DASH_OWNER_TOKEN: TOKEN };

const Edit = z.object({ was: z.string(), text: z.string() });
const edit = (destructive: boolean): WriteSpec<typeof Edit> => ({ input: Edit, destructive, run: (i, ctx) => replaceText(ctx.root, "plan.md", i.was, i.text) });
let flaky: ReturnType<typeof vi.fn>;
const mod = () => ({ id: "orders", writes: { edit: edit(false), remove: edit(true), flaky: { input: z.object({}), destructive: false, run: flaky } } }) as unknown as ModuleDef;

const post = (body: unknown, headers: Record<string, string> = {}) =>
  handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify(body) }), [mod()], config, env);
const plan = () => fs.readFileSync(`${root}plan.md`, "utf8");

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(`${root}plan.md`, "v1");
  flaky = vi.fn(() => {
    throw new Conflict("the plan changed while saving");
  });
});

describe("writes", () => {
  it("runs a destructive write with same-origin and the owner token", async () => {
    const res = await post({ module: "orders", action: "remove", input: { was: "v1", text: "v2" } }, { [OWNER_HEADER]: TOKEN });
    expect(res.status).toBe(200);
    expect(plan()).toBe("v2");
  });

  it("refuses a destructive write without the token, with a wrong one, or cross-origin", async () => {
    const input = { module: "orders", action: "remove", input: { was: "v1", text: "v2" } };
    expect((await post(input)).status).toBe(403);
    expect((await post(input, { [OWNER_HEADER]: "x".repeat(32) })).status).toBe(403);
    expect((await post(input, { [OWNER_HEADER]: TOKEN, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(plan()).toBe("v1");
  });

  it("refuses every destructive write when the configured token is under 32 bytes", async () => {
    const short = "s".repeat(31);
    const req = new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { "sec-fetch-site": "same-origin", [OWNER_HEADER]: short }, body: JSON.stringify({ module: "orders", action: "remove", input: { was: "v1", text: "v2" } }) });
    expect((await handleWrite(req, [mod()], config, { DASH_OWNER_TOKEN: short })).status).toBe(403);
    expect(plan()).toBe("v1");
  });

  it("refuses an ordinary write that is not same-origin, and an undeclared action", async () => {
    expect((await post({ module: "orders", action: "edit", input: { was: "v1", text: "v2" } }, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post({ module: "orders", action: "constructor", input: {} })).status).toBe(404);
    expect(plan()).toBe("v1");
  });

  it("DASH-11 answers 409 and keeps the newer text when the file is not what the write saw", async () => {
    fs.writeFileSync(`${root}plan.md`, "agent's edit");
    const res = await post({ module: "orders", action: "edit", input: { was: "v1", text: "v2" } });
    expect(res.status).toBe(409);
    expect(plan()).toBe("agent's edit");
  });

  it("DASH-11 retries a conflict twice, then gives up with 409", async () => {
    const res = await post({ module: "orders", action: "flaky", input: {} });
    expect(res.status).toBe(409);
    expect(flaky).toHaveBeenCalledTimes(3);
  });

  it("never writes outside the repo", () => {
    expect(replaceText(root, "../escape.md", "", "x").ok).toBe(false);
  });
});
