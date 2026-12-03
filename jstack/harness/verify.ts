import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { cards, checks, verifyCard } from "./verify-cards.ts";

const [, , scope, check, ...extra] = process.argv;
const card = cards.find(x => x === scope);
const operation = checks.find(x => x === check);
if (!card || !operation || extra.length) {
  console.error(`usage: bun jstack/harness/verify.ts ${cards.join("|")} ${checks.join("|")}`);
  process.exitCode = 1;
} else {
  try {
    assert.equal(process.versions.bun, "1.4.5", "run the verifier with Bun 1.4.5");
    await verifyCard(fileURLToPath(new URL("../../", import.meta.url)), card, operation);
  } catch (error) {
    console.error(`${card} ${operation}: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
