import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";

const base = "http://127.0.0.1:39147";
const models = "/v1/pi/models";
const stream = "/v1/pi/stream";

interface HostPipe {
  next: () => Promise<{ id: number; method: string; path: string; body?: unknown }>;
  send: (line: string) => void;
  disconnect: () => void;
}

async function withRelay(check: (relay: HostPipe) => Promise<void>) {
  const child = spawn(process.execPath, ["--no-env-file", new URL("provider.ts", import.meta.url).pathname], {
    env: {}, stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("provider relay closed its stdout");
    return JSON.parse(line.value);
  };
  try {
    assert.deepEqual(await next(), { ready: true });
    await check({ next, send: line => child.stdin.write(line), disconnect: () => child.stdin.end() });
  } finally {
    child.kill();
    await exited;
  }
}

const request = (path: string, options?: RequestInit) => fetch(base + path, {
  signal: AbortSignal.timeout(2000), ...options,
});

test("native discovery and streaming return JSON and buffered SSE to the right caller", async () => {
  await withRelay(async ({ next, send }) => {
    const catalog = request(models);
    const { id: discoveryID, ...discovery } = await next();
    assert.ok(Number.isSafeInteger(discoveryID));
    assert.deepEqual(discovery, { method: "GET", path: models });
    const body = { modelId: "openrouter/anthropic/example", context: { messages: [] }, stream: true };
    const completion = request(stream, { method: "POST", body: JSON.stringify(body) });
    const { id: inferenceID, ...inference } = await next();
    assert.ok(Number.isSafeInteger(inferenceID));
    assert.deepEqual(inference, { method: "POST", path: stream, body });
    const sse = 'data: {"type":"error","reason":"error","errorMessage":"inert"}\n\ndata: [DONE]\n\n';
    send(JSON.stringify({ id: inferenceID, status: 200, body: sse }));
    send("\n" + JSON.stringify({ id: discoveryID, status: 200, body: { models: [] } }) + "\n");
    const [json, events] = await Promise.all([catalog, completion]);
    assert.match(json.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await json.json(), { models: [] });
    assert.equal(events.headers.get("content-type"), "text/event-stream");
    assert.equal(await events.text(), sse);
  });
});

test("non-native routes, bad requests and overload do not cross the pipe", async () => {
  await withRelay(async ({ next, send }) => {
    assert.equal((await request("/api/elsewhere")).status, 404);
    assert.equal((await request(stream)).status, 405);
    assert.equal((await request(stream, { method: "POST", body: "{" })).status, 400);
    assert.equal((await request(stream, { method: "POST", body: " ".repeat(8 * 1024 * 1024 + 1) })).status, 413);
    const pending = [];
    const ids = [];
    for (let i = 0; i < 8; i++) {
      pending.push(request(models));
      ids.push((await next()).id);
    }
    assert.equal((await request(models)).status, 503);
    for (const id of ids) send(JSON.stringify({ id, status: 200, body: { models: [] } }) + "\n");
    assert.deepEqual((await Promise.all(pending)).map(response => response.status), Array(8).fill(200));
  });
});

const brokenReplies: [string, (relay: HostPipe) => void][] = [
  ["a malformed frame", ({ send }) => send('{"id":1,"status":200}\n')],
  ["a missing frame", ({ disconnect }) => disconnect()],
  ["an oversized unterminated frame", ({ send }) => send(" ".repeat(16 * 1024 * 1024 + 1))],
];

for (const [name, breakPipe] of brokenReplies) {
  test(`the relay fails an in-flight request on ${name}`, async () => {
    await withRelay(async relay => {
      const response = request(models);
      await relay.next();
      breakPipe(relay);
      assert.equal((await response).status, 502);
    });
  });
}
