// Serves @open-coding-tools/design's stylesheets, fonts and early script from this origin, so the
// display asks no other server for anything. The app mounts it at app/design/[...path]/route.ts:
//   export { GET } from "../../../core/shell/design-route";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Names only: no dot-dot, no slash inside a name, nothing outside these three kinds.
const ALLOWED = /^(?:css\/[a-z-]+\.css|fonts\/[a-z0-9-]+\.woff2|js\/appearance-early\.js)$/;
const TYPES: Record<string, string> = { css: "text/css; charset=utf-8", woff2: "font/woff2", js: "text/javascript; charset=utf-8" };

/** The design package's folder, found the way Node finds a package: up from `from`. */
export function designRoot(from = process.cwd()): string | null {
  // turbopackIgnore: the build need not trace these paths; the design package is read at run time.
  for (let dir = path.resolve(/*turbopackIgnore: true*/ from); ; dir = path.dirname(dir)) {
    const found = path.join(dir, "node_modules", "@open-coding-tools", "design");
    if (existsSync(found)) return found;
    if (dir === path.dirname(dir)) return null;
  }
}

export async function serveDesign(file: string, root = designRoot()): Promise<Response> {
  if (!root || !ALLOWED.test(file)) return new Response("Not found", { status: 404 });
  try {
    const body = await readFile(path.join(/*turbopackIgnore: true*/ root, file));
    const ext = file.slice(file.lastIndexOf(".") + 1);
    // Fonts never change under one name; stylesheets follow the package as it is now.
    const cache = ext === "woff2" ? "public, max-age=86400" : "no-cache";
    return new Response(new Uint8Array(body), { headers: { "Content-Type": TYPES[ext]!, "Cache-Control": cache } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return serveDesign((await params).path.join("/"));
}
