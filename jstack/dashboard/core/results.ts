// The kitchen's Results page: what the cooks and the executive chef finished, newest first, each a title, a few words
// and a screenshot, refreshing itself. `jstack results add` (cli/results.ts) appends each entry to
// <kitchen>/.scratch/results/results.jsonl and copies its screenshot beside it. The display serves the page at
// /results and each screenshot at /results/<file> (app/results/[[...path]]/route.ts); RESULTS-1 holds both ends.
import { readFile } from "node:fs/promises";
import path from "node:path";

export type Result = { at: string; title: string; text: string; image: string | null };

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Words as the page shows them: `code` in backticks as code. */
const words = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

// The look of the hand-built page the chef liked on his canvas.
const HEAD = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="20"><title>Results</title><style>
body{font:15px/1.55 -apple-system,system-ui,sans-serif;margin:0;padding:1.25rem 1.5rem;color:#e8e6df;background:#1b2130}
h1{font-size:1.4rem;margin:0 0 1rem}article{border:1px solid #3a4152;border-radius:10px;padding:1rem 1.1rem;margin:0 0 1rem;background:#212838}
h2{font-size:1.05rem;margin:0 0 .4rem}p{margin:.2rem 0 .7rem;color:#c9c6bd}img{max-width:100%;border-radius:6px;border:1px solid #3a4152}
code{font:13px ui-monospace,Menlo,monospace;background:#2c3447;padding:.05em .35em;border-radius:4px}</style><h1>Results, newest first</h1>`;

/** The page for `entries`, given oldest first as they were added. */
export function resultsPage(entries: readonly Result[]): string {
  const shown = [...entries].reverse().map((e) => `<article><h2>${words(e.title)}</h2><p>${words(e.text)}</p>${e.image ? `<img src="/results/${esc(e.image)}" alt="${esc(e.title)}">` : ""}</article>`);
  return `${HEAD}\n${shown.join("\n") || "<p>Nothing yet: <code>jstack results add</code> puts a result here.</p>"}\n`;
}

/** GET /results (`parts` empty) and /results/<file>: the page of the kitchen at `root`, or one of its screenshots. */
export async function serveResults(root: string, parts: readonly string[]): Promise<Response> {
  const dir = path.join(/*turbopackIgnore: true*/ root, ".scratch", "results");
  if (!parts.length) {
    const log = await readFile(path.join(/*turbopackIgnore: true*/ dir, "results.jsonl"), "utf8").catch((e) => (e.code === "ENOENT" ? "" : Promise.reject(e)));
    const page = resultsPage(log.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Result));
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
  }
  // One name in the folder, never a path out of it.
  const [file] = parts;
  const type = parts.length === 1 && file && /^[\w.-]+$/.test(file) ? TYPES[file.slice(file.lastIndexOf(".") + 1).toLowerCase()] : undefined;
  const body = type && (await readFile(path.join(/*turbopackIgnore: true*/ dir, file!)).catch(() => null));
  if (!body) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(body), { headers: { "Content-Type": type, "Cache-Control": "no-cache" } });
}
