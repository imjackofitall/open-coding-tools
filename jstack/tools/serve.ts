#!/usr/bin/env node
// A static file server on Node's http module, no deps. It serves the canvas's Results page, which ran on
// `python -m http.server` until the house rule (TypeScript on Node, no Python) caught up with it.
//
//   node jstack/tools/serve.ts --dir <folder> --port <n> [--host 127.0.0.1]
//
// A folder serves its index.html (a folder asked for without its trailing slash is redirected to it, so relative
// links resolve), a missing file is 404, and nothing outside --dir is ever served: the resolved path, symlinks
// followed, must sit inside the real --dir. Binds 127.0.0.1 unless --host says otherwise.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wasm": "application/wasm",
};

export const contentType = (file: string): string => TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";

function send(res: http.ServerResponse, code: number, text: string, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(code, { "content-type": "text/plain; charset=utf-8", ...headers }).end(`${text}\n`);
}

// serve: listen on host:port (0 picks a free port) and resolve once listening.
export function serve(dir: string, port: number, host = "127.0.0.1"): Promise<http.Server> {
  const root = fs.realpathSync(dir);
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed", { allow: "GET, HEAD" });
    const url = new URL(req.url ?? "/", "http://x");
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, "bad path");
    }
    if (rel.includes("\0")) return send(res, 400, "bad path");
    let file: string;
    let stat: fs.Stats;
    try {
      file = fs.realpathSync(path.join(root, rel, rel.endsWith("/") ? "index.html" : ""));
      // The real path, symlinks followed, must be the root or below it.
      if (file !== root && !file.startsWith(root + path.sep)) return send(res, 404, "not found");
      stat = fs.statSync(file);
    } catch {
      return send(res, 404, "not found");
    }
    if (stat.isDirectory() && !rel.endsWith("/")) return send(res, 301, "moved", { location: `${url.pathname}/${url.search}` });
    if (!stat.isFile()) return send(res, 404, "not found");
    res.writeHead(200, { "content-type": contentType(file), "content-length": stat.size, "cache-control": "no-cache" });
    if (req.method === "HEAD") return void res.end();
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
  const { promise, resolve, reject } = Promise.withResolvers<http.Server>();
  server.once("error", reject);
  server.listen(port, host, () => {
    server.off("error", reject);
    resolve(server);
  });
  return promise;
}

const USAGE = "usage: node jstack/tools/serve.ts --dir <folder> --port <n> [--host 127.0.0.1]";

async function main(argv: string[]): Promise<number> {
  let values: { dir?: string; port?: string; host?: string };
  try {
    ({ values } = parseArgs({ args: argv, options: { dir: { type: "string" }, port: { type: "string" }, host: { type: "string" } } }));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const port = Number(values.port);
  if (!values.dir || values.port === undefined || !Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(USAGE);
    return 2;
  }
  if (!fs.statSync(values.dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`--dir ${values.dir} is not a folder`);
    return 2;
  }
  try {
    const server = await serve(values.dir, port, values.host);
    // A server listening on a TCP host:port reports an AddressInfo, never a pipe name or null.
    const addr = server.address() as AddressInfo;
    const host = addr.address.includes(":") ? `[${addr.address}]` : addr.address;
    console.log(`serving ${path.resolve(values.dir)} at http://${host}:${addr.port}/`);
  } catch (e) {
    console.error(`could not listen: ${(e as Error).message}`);
    return 2;
  }
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await main(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
