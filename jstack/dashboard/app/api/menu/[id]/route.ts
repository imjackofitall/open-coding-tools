import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { MENU_COMMAND, MENU_ID, menuDirectory, menuFileId, parseMenu } from "../../../../modules/board/work-items";
import { commands, config } from "../../../kitchen";

export const dynamic = "force-dynamic";

const security = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

async function readRegular(file: string): Promise<string | null> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return (await handle.stat()).isFile() ? await handle.readFile("utf8") : null;
  } finally {
    await handle.close();
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const missing = () => new Response("Not found", { status: 404 });
  const { id } = await params;
  const dir = menuDirectory(commands[MENU_COMMAND]);
  if (!MENU_ID.test(id) || !dir || !config.modules.includes("board")) return missing();
  try {
    const root = await realpath(config.repo.root);
    const folder = path.resolve(/*turbopackIgnore: true*/ root, dir);
    if (!folder.startsWith(root + path.sep) || (await realpath(folder)) !== folder) return missing();
    const files = await readdir(folder, { withFileTypes: true });
    const matches = files.filter((entry) => menuFileId(entry.name) === id);
    const source = matches.length === 1 ? matches[0] : undefined;
    if (!source?.isFile()) return missing();
    const text = await readRegular(path.join(/*turbopackIgnore: true*/ folder, source.name));
    if (!text || "why" in parseMenu(text, source.name)) return missing();
    const html = await readRegular(path.join(/*turbopackIgnore: true*/ folder, `${source.name.slice(0, -3)}.html`));
    return html ? new Response(html, { headers: security }) : missing();
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) return missing();
    throw error;
  }
}
