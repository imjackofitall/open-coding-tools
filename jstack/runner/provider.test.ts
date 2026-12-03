import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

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
    expect(await next()).toEqual({ ready: true });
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
    const discovery = await next();
    expect(discovery).toEqual({ id: expect.any(Number), method: "GET", path: models });
    const body = { modelId: "openrouter/anthropic/example", context: { messages: [] }, stream: true };
    const completion = request(stream, { method: "POST", body: JSON.stringify(body) });
    const inference = await next();
    expect(inference).toEqual({ id: expect.any(Number), method: "POST", path: stream, body });
    const sse = 'data: {"type":"error","reason":"error","errorMessage":"inert"}\n\ndata: [DONE]\n\n';
    send(JSON.stringify({ id: inference.id, status: 200, body: sse }));
    send("\n" + JSON.stringify({ id: discovery.id, status: 200, body: { models: [] } }) + "\n");
    const [json, events] = await Promise.all([catalog, completion]);
    expect(json.headers.get("content-type")).toContain("application/json");
    expect(await json.json()).toEqual({ models: [] });
    expect(events.headers.get("content-type")).toBe("text/event-stream");
    expect(await events.text()).toBe(sse);
  });
});

test("non-native routes, bad requests and overload do not cross the pipe", async () => {
  await withRelay(async ({ next, send }) => {
    expect((await request("/v1/chat/completions", { method: "POST" })).status).toBe(404);
    expect((await request(stream)).status).toBe(405);
    expect((await request(stream, { method: "POST", body: "{" })).status).toBe(400);
    expect((await request(stream, { method: "POST", body: " ".repeat(8 * 1024 * 1024 + 1) })).status).toBe(413);
    const pending = [];
    const ids = [];
    for (let i = 0; i < 8; i++) {
      pending.push(request(models));
      ids.push((await next()).id);
    }
    expect((await request(models)).status).toBe(503);
    send(ids.map(id => JSON.stringify({ id, status: 429, body: { error: { message: "inert" } } }) + "\n").join(""));
    expect((await Promise.all(pending)).map(response => response.status)).toEqual(Array(8).fill(429));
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
      expect((await response).status).toBe(502);
    });
  });
}
