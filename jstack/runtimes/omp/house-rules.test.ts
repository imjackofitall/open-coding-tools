import assert from "node:assert/strict";
import test from "node:test";
import houseRules from "./house-rules.ts";

type Handler = Parameters<Parameters<typeof houseRules>[0]["on"]>[1];
let intercept: Handler;
houseRules({ on: (_, handler) => { intercept = handler; } });

test("HOUSE-1 blocks Python in command position", async () => {
	for (const command of ["python -V", "printf ok && env MODE=test python3 -V", "node -v; pip --version"]) {
		const result = await intercept({ toolName: "bash", input: { command } });
		assert.ok(result?.block && result.reason.includes("TypeScript on Node"), command);
	}
});

test("HOUSE-1 allows a search for the word Python", async () => {
	assert.equal(await intercept({ toolName: "bash", input: { command: "rg -in 'python' docs" } }), undefined);
});

test("HOUSE-1 blocks Python eval cells", async () => {
	const result = await intercept({ toolName: "eval", input: { language: "py", code: "print(1)" } });
	assert.ok(result?.block && result.reason.includes('language "js"'));
});

test("HOUSE-2 blocks Keychain password reads", async () => {
	for (const kind of ["generic", "internet"]) {
		const result = await intercept({ toolName: "bash", input: { command: `/usr/bin/security find-${kind}-password -s fixture -w` } });
		assert.ok(result?.block && result.reason.includes("Keychain"), kind);
	}
});
