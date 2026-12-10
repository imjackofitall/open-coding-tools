// Start at /opt/jstack/provider.ts with a dedicated docker exec -i pipe (no TTY).
// An optional port argument replaces 39147; 0 takes a free port, which the ready line reports.
declare const Bun: {
  serve(options: {
    hostname: string;
    port: number;
    idleTimeout: number;
    maxRequestBodySize: number;
    fetch(request: Request): Promise<Response>;
  }): { port: number; stop(): Promise<void> };
};

const maxBodyBytes = 8 * 1024 * 1024;
const maxFrameBytes = 16 * 1024 * 1024;
const maxPending = 8;
const replyTimeoutMs = 180_000;
const portArg = process.argv[2] ?? "39147";
const port = Number(portArg);
if (!/^[0-9]{1,5}$/.test(portArg) || port > 65535) {
  console.error(`jstack provider: port must be a whole number from 0 to 65535, not ${portArg}`);
  process.exit(2);
}

interface Pending {
  stream: boolean;
  resolve: (response: Response) => void;
  timer: NodeJS.Timeout;
}

const pending = new Map<number, Pending>();
let nextId = 0;
let active = 0;
let closed = false;

function error(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function close(message: string) {
  if (closed) return;
  closed = true;
  console.error(`jstack provider: ${message}`);
  process.exitCode = 1;
  for (const { resolve, timer } of pending.values()) {
    clearTimeout(timer);
    resolve(error(502, "provider pipe unavailable"));
  }
  pending.clear();
  process.stdin.destroy();
  void server.stop();
}

function accept(line: string) {
  const frame = JSON.parse(line);
  if (!frame || !Number.isSafeInteger(frame.id) || !Number.isInteger(frame.status) ||
    (frame.status !== 200 && (frame.status < 400 || frame.status > 599)) || !Object.hasOwn(frame, "body")) {
    throw new Error("invalid response frame");
  }
  const request = pending.get(frame.id);
  if (!request) throw new Error("unexpected response id");
  const sse = frame.status === 200 && request.stream;
  if (sse ? typeof frame.body !== "string" : !frame.body || typeof frame.body !== "object") {
    throw new Error("invalid response body");
  }
  const headers = { "Cache-Control": "no-store" };
  const response = sse
    ? new Response(frame.body, { status: frame.status, headers: { ...headers, "Content-Type": "text/event-stream" } })
    : Response.json(frame.body, { status: frame.status, headers });
  pending.delete(frame.id);
  clearTimeout(request.timer);
  request.resolve(response);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 185,
  maxRequestBodySize: maxBodyBytes,
  async fetch(req) {
    const { pathname, search } = new URL(req.url);
    const method = req.method;
    const isStream = pathname === "/v1/pi/stream";
    if (search || (!isStream && pathname !== "/v1/pi/models")) return error(404, "unknown provider route");
    if (method !== (isStream ? "POST" : "GET")) return error(405, "method not allowed");
    if (closed) return error(502, "provider pipe unavailable");
    if (active >= maxPending) return error(503, "provider relay is busy");
    active++;
    try {
      let body;
      if (isStream) {
        try {
          body = await req.json();
        } catch {
          return error(400, "expected JSON request body");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) return error(400, "expected JSON object");
      }
      if (closed) return error(502, "provider pipe unavailable");
      const id = ++nextId;
      const line = JSON.stringify({ id, method, path: pathname, body });
      if (Buffer.byteLength(line) > maxFrameBytes) return error(413, "provider request exceeds frame size limit");
      const { promise, resolve } = Promise.withResolvers<Response>();
      const timer = setTimeout(() => close("response deadline exceeded"), replyTimeoutMs);
      pending.set(id, { stream: isStream && body.stream !== false, resolve, timer });
      process.stdout.write(line + "\n");
      return await promise;
    } finally {
      active--;
    }
  },
});

process.stdout.on("error", () => close("could not write to host pipe"));
process.stdout.write(`${JSON.stringify({ ready: true, port: server.port })}\n`);
const decoder = new TextDecoder("utf-8", { fatal: true });
let parts: Buffer[] = [];
let size = 0;
try {
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      size += part.length;
      if (size > maxFrameBytes) throw new Error("response exceeds frame size limit");
      if (newline === -1) {
        parts.push(part);
        break;
      }
      accept(decoder.decode(parts.length ? Buffer.concat([...parts, part], size) : part));
      parts = [];
      size = 0;
      start = end + 1;
    }
  }
  close(size ? "truncated response frame" : "host pipe closed");
} catch {
  close("invalid or unreadable response from host pipe");
}
