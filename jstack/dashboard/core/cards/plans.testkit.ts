// A bound kitchen for tests: a code checkout whose binding is live, bound to a plans checkout holding the studio area
// at .plans/demo/studio on refs/heads/plans, with the cards `ids` from fixtures/kitchen. The code checkout's own
// .plans/, the retired board, holds `retired`, which the namespace does not.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, writeOwnerPublic } from "./proof.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/kitchen/.plans/studio/", import.meta.url));
export const fixtureCard = (id: string) => fs.readFileSync(`${FIXTURE}cards/${id}.md`, "utf8");
export const git = (dir: string, ...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });

/** Builds the kitchen under `base` (a folder ending in /) afresh. Answers its folders, each ending in /, and the
 *  owner seed whose public half is the code checkout's owner.pub. */
export function livePlans(base: string, ids = ["PS-3"], retired: string[] = []): { code: string; plans: string; seed: string } {
  const code = `${base}code/`;
  const plans = `${base}plans/`;
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(`${plans}.plans/demo/studio/cards`, { recursive: true });
  fs.writeFileSync(`${plans}.plans/demo/studio/README.md`, "---\ntitle: Studio\nprefix: PS\n---\n");
  for (const id of ids) fs.writeFileSync(`${plans}.plans/demo/studio/cards/${id}.md`, fixtureCard(id));
  if (retired.length) fs.mkdirSync(`${code}.plans/studio/cards`, { recursive: true });
  for (const id of retired) fs.writeFileSync(`${code}.plans/studio/cards/${id}.md`, fixtureCard(id));
  for (const dir of [code, plans]) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", dir === plans ? "plans" : "main");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first");
  }
  const seed = newSeed();
  writeOwnerPublic(code, publicOf(seed)!);
  const binding = { kitchen: "demo.0123456789abcdef", namespace: "demo", plans_root: plans.slice(0, -1), plans_branch: "refs/heads/plans" };
  fs.writeFileSync(`${code}.git/jstack/binding.json`, JSON.stringify({ state: "live", binding }));
  return { code, plans, seed };
}
