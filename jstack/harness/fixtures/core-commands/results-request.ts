import { createHash } from "node:crypto";

// The real route is loaded from the disposable copy with its own dash.config.ts.
const { GET } = await import(new URL("./jstack/dashboard/app/results/[[...path]]/route.ts", import.meta.url).href);

const url = new URL(process.argv[2]!, "http://localhost");
const parts = url.pathname.split("/").slice(2);
const response = await GET(new Request(url), { params: Promise.resolve({ path: parts }) });
const body = Buffer.from(await response.arrayBuffer());
console.log(JSON.stringify({
  status: response.status,
  contentType: response.headers.get("content-type"),
  cacheControl: response.headers.get("cache-control"),
  body: response.headers.get("content-type")?.startsWith("image/") ? createHash("sha256").update(body).digest("hex") : body.toString(),
}));
