import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { MENU_COMMAND, MENU_ID, menuDirectory, menuFileId, parseMenu } from "../../../../modules/board/work-items";
import { commands, config } from "../../../kitchen";

export const dynamic = "force-dynamic";

const security = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

// Keep the standalone document intact; the opaque reading frame reports its position and Escape.
const embedControls = `<style>
body > header.top,
body > main > .doc-meta > .doc-meta-line > :is(.menu-id, .sep:has(+ .menu-id), .menu-id:first-child + .sep) { display: none; }
@media (max-width: 40rem) {
  body > main { margin: 1rem auto 2rem; padding-inline: .85rem; }
  :root[data-scheme] body > main > h1 { font-size: clamp(1.45rem, 6vw, 2rem); line-height: 1.12; }
  :root[data-scheme] body > main > .lede { font-size: 1rem; line-height: 1.4; margin-bottom: 1rem; }
}
[data-menu-position] { position: fixed; inset: auto .25rem 0; width: calc(100% - .5rem); height: 4px; border: 0; z-index: 5; accent-color: var(--accent, currentColor); pointer-events: none; }
</style><script>
addEventListener("DOMContentLoaded", () => {
  const position = document.createElement("progress");
  position.dataset.menuPosition = "";
  position.setAttribute("aria-label", "Scroll position");
  document.body.append(position);
  const doc = document.scrollingElement;
  const update = () => {
    position.hidden = doc.scrollHeight - doc.clientHeight < 2;
    if (!position.hidden) position.value = Math.min(1, (Math.max(0, doc.scrollTop) + doc.clientHeight) / doc.scrollHeight);
  };
  new ResizeObserver(update).observe(document.body);
  addEventListener("resize", update);
  addEventListener("scroll", update, { passive: true });
  update();
});
addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], details.look[open]")) return;
  event.preventDefault();
  if (!event.repeat) parent.postMessage("menu-document:escape", "*");
});
</script>`;

async function readRegular(file: string): Promise<string | null> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return (await handle.stat()).isFile() ? await handle.readFile("utf8") : null;
  } finally {
    await handle.close();
  }
}

async function readMenu(id: string): Promise<string | null> {
  const dir = menuDirectory(commands[MENU_COMMAND]);
  if (!MENU_ID.test(id) || !dir || !config.modules.includes("board")) return null;
  try {
    const root = await realpath(config.repo.root);
    const folder = path.resolve(/*turbopackIgnore: true*/ root, dir);
    if (!folder.startsWith(root + path.sep) || (await realpath(folder)) !== folder) return null;
    const files = await readdir(folder, { withFileTypes: true });
    const matches = files.filter((entry) => menuFileId(entry.name) === id);
    const source = matches.length === 1 ? matches[0] : undefined;
    if (!source?.isFile()) return null;
    const text = await readRegular(path.join(/*turbopackIgnore: true*/ folder, source.name));
    if (!text || "why" in parseMenu(text, source.name)) return null;
    return await readRegular(path.join(/*turbopackIgnore: true*/ folder, `${source.name.slice(0, -3)}.html`));
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EMLINK", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const embed = new URL(request.url).searchParams.get("embed") === "1";
  const html = await readMenu(id);
  if (!html && !embed) return new Response("Not found", { status: 404 });
  const headers = {
    ...security,
    "Content-Security-Policy": `${security["Content-Security-Policy"]}; frame-ancestors ${embed ? "'self'" : "'none'"}`,
  };
  if (!html) {
    const menu = MENU_ID.test(id) ? `Menu ${id}` : "This Menu";
    return new Response(
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>:root{color-scheme:light dark}body{font:1rem system-ui;margin:1.5rem}</style><title>Menu document unavailable</title><h1>Menu document unavailable</h1><p>${menu} could not open. Its rendered document is missing or unreadable.</p>${embedControls}</html>`,
      { status: 404, headers },
    );
  }
  return new Response(embed ? html.replace(/<\/head>|$/i, (tag) => `${embedControls}${tag}`) : html, { headers });
}
