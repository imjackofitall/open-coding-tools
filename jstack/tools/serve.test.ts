// Tests for the static file server. Run from the repo root: node --test jstack/tools/
// They write only under the system temp folder and listen on a free port on 127.0.0.1.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.ts";

const SCRIPT = fileURLToPath(new URL("serve.ts", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-serve-"));
const root = path.join(tmp, "root");
let server: http.Server;
let addr: AddressInfo;
let port: number;

// get: a raw request, so a path like /../x reaches the server as written (fetch would normalise it away).
function get(p: string, method = "GET", to = port): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; headers: http.IncomingHttpHeaders; body: string }>();
  request({ host: "127.0.0.1", port: to, path: p, method }, (res) => {
    let body = "";
    res.setEncoding("utf8").on("data", (c) => (body += c));
    res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
  })
    .on("error", reject)
    .end();
  return promise;
}

before(async () => {
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.mkdirSync(path.join(root, "empty"));
  fs.writeFileSync(path.join(root, "index.html"), "<h1>Results</h1>");
  fs.writeFileSync(path.join(root, "sub", "index.html"), "<p>sub</p>");
  fs.writeFileSync(path.join(root, "style.css"), "body{}");
  fs.writeFileSync(path.join(root, "app.js"), "1");
  fs.writeFileSync(path.join(root, "data.json"), "{}");
  fs.writeFileSync(path.join(root, "shot.PNG"), "png");
  fs.writeFileSync(path.join(root, "a b.txt"), "spaced");
  fs.writeFileSync(path.join(root, "blob.bin"), "bin");
  fs.writeFileSync(path.join(tmp, "secret.txt"), "SECRET");
  fs.mkdirSync(path.join(tmp, "rootless"));
  fs.writeFileSync(path.join(tmp, "rootless", "x.txt"), "SECRET");
  fs.symlinkSync(path.join(tmp, "secret.txt"), path.join(root, "leak.txt"));
  server = await serve(root, 0);
  // Listening on TCP, so the address is an AddressInfo.
  addr = server.address() as AddressInfo;
  port = addr.port;
});

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("binds 127.0.0.1 by default", () => {
  assert.equal(addr.address, "127.0.0.1");
});

test("serves files with their content types", async () => {
  const want: Record<string, [string, string]> = {
    "/style.css": ["text/css; charset=utf-8", "body{}"],
    "/app.js": ["text/javascript; charset=utf-8", "1"],
    "/data.json": ["application/json; charset=utf-8", "{}"],
    "/shot.PNG": ["image/png", "png"],
    "/a%20b.txt": ["text/plain; charset=utf-8", "spaced"],
    "/blob.bin": ["application/octet-stream", "bin"],
  };
  for (const [p, [type, body]] of Object.entries(want)) {
    const res = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers["content-type"], type, p);
    assert.equal(res.body, body, p);
  }
});

test("a folder serves its index.html, and is redirected to its trailing slash first", async () => {
  const top = await get("/");
  assert.equal(top.status, 200);
  assert.equal(top.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(top.body, "<h1>Results</h1>");
  assert.equal((await get("/sub/")).body, "<p>sub</p>");
  const bare = await get("/sub?x=1");
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.location, "/sub/?x=1");
});

test("missing files, and a folder with no index.html, are 404", async () => {
  assert.equal((await get("/nope.html")).status, 404);
  assert.equal((await get("/empty/")).status, 404);
  assert.equal((await get("/style.css/")).status, 404);
});

test("nothing outside --dir is served", async () => {
  for (const p of ["/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/sub/..%2f..%2fsecret.txt", "/..%5csecret.txt", "/../rootless/", "/leak.txt", "/%00"]) {
    const res = await get(p);
    assert.ok(res.status === 404 || res.status === 400, `${p}: ${res.status}`);
    assert.doesNotMatch(res.body, /SECRET/, p);
  }
});

test("HEAD answers headers only; other methods are refused", async () => {
  const head = await get("/style.css", "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers["content-length"], "6");
  assert.equal(head.body, "");
  assert.equal((await get("/style.css", "POST")).status, 405);
});

test("the CLI serves --dir on --port and says where; a bad call exits 2", async () => {
  const child = spawn(process.execPath, [SCRIPT, "--dir", root, "--port", "0"]);
  try {
    let out = "";
    for await (const chunk of child.stdout) {
      out += chunk;
      if (out.includes("\n")) break;
    }
    const m = out.match(/^serving (.+) at http:\/\/127\.0\.0\.1:(\d+)\/$/m);
    assert.ok(m, out);
    assert.equal((await get("/", "GET", Number(m[2]))).body, "<h1>Results</h1>");
  } finally {
    child.kill();
  }
  const bad = spawn(process.execPath, [SCRIPT, "--dir", path.join(tmp, "missing"), "--port", "0"]);
  const [code] = await once(bad, "exit");
  assert.equal(code, 2);
});
