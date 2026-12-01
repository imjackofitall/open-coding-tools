import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { newSeed, publicOf, writeOwnerPublic } from "./cards/proof";
import { CODE_MS, type Codes, handleOwner } from "./owner-code";

test("DASH-55 a code trades for the key once, within 60 s, and only the owner key registers one", async () => {
  const root = fileURLToPath(new URL("../../../.scratch/test/owner-code/", import.meta.url));
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  spawnSync("git", ["init", "-q", root]);
  const seed = newSeed();
  writeOwnerPublic(root, publicOf(seed)!);
  const codes: Codes = new Map();
  const post = async (body: unknown, now: number) => {
    const r = await handleOwner(new Request("http://127.0.0.1:3333/api/owner", { method: "POST", body: JSON.stringify(body) }), codes, root, now);
    return { status: r.status, text: await r.text() };
  };

  // Only the owner key gets a code, and registering never echoes the key.
  expect((await post({ seed: newSeed() }, 0)).status).toBe(403);
  const made = await post({ seed }, 1_000);
  expect(made.status).toBe(200);
  expect(made.text).not.toContain(seed);
  const code: string = JSON.parse(made.text).code;
  expect(code).toMatch(/^[0-9a-f]{32}$/);

  // Traded once for the key; a second trade gets nothing.
  expect(JSON.parse((await post({ code }, 2_000)).text)).toEqual({ ok: true, key: seed });
  const again = await post({ code }, 2_001);
  expect(again.status).toBe(410);
  expect(again.text).not.toContain(seed);

  // One not traded in time is gone.
  const late: string = JSON.parse((await post({ seed }, 10_000)).text).code;
  expect((await post({ code: late }, 10_000 + CODE_MS)).status).toBe(410);
  expect((await post({ code: "0".repeat(32) }, 0)).status).toBe(410);
  fs.rmSync(root, { recursive: true, force: true });
});
