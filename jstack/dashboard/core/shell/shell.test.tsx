// The shell's behaviour that can hurt: a key opening the wrong module or stealing typing, stale or
// half data passing for live, a badge read as a bare number, a page that asks another server for
// something, a file path that escapes the design package, wobble filters that drift from the
// design's. Ported from makersketch's DASH-13 and TABAUDIT-1 checks; the visual checks stay in Playwright.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge } from "../ui/ui";
import { designRoot, serveDesign } from "./design-route";
import { FILTERS } from "./head";
import { fromHash, keyAction } from "./keys";
import { merge, reading } from "./live";
import { badgeLabel, Shell } from "./shell";

const ids = ["overview", "board", "ci", "cooks", "git", "invariants", "pool", "relay", "quality", "glossary", "spikes"];
const navigation = { overview: "1", board: "2", ci: "5", git: "7" };

describe("keys", () => {
  it("opens modules 1 to 9 and the tenth on 0, and nothing past the list", () => {
    expect(keyAction({ key: "1" }, ids)).toEqual({ go: "overview" });
    expect(keyAction({ key: "9" }, ids)).toEqual({ go: "quality" });
    expect(keyAction({ key: "0" }, ids)).toEqual({ go: "glossary" });
    expect(keyAction({ key: "4" }, ["overview", "ci"])).toBeNull();
    expect(keyAction({ key: "0" }, ["overview", "ci"])).toBeNull();
  });

  it("uses configured shortcuts without filling gaps or deriving keys from rail order", () => {
    expect(keyAction({ key: "5" }, ids, navigation)).toEqual({ go: "ci" });
    expect(keyAction({ key: "7" }, ids, navigation)).toEqual({ go: "git" });
    expect(keyAction({ key: "3" }, ids, navigation)).toBeNull();
    expect(keyAction({ key: "0" }, ids, navigation)).toBeNull();
  });

  it("reserves 0 for Stack tools and switches to their keys only while the group is open", () => {
    const tools = ["films", "audio"];
    expect(keyAction({ key: "0" }, ids, navigation, tools)).toEqual({ stack: true });
    expect(keyAction({ key: "1" }, ids, navigation, tools)).toEqual({ go: "overview" });
    expect(keyAction({ key: "1" }, ids, navigation, tools, true)).toEqual({ go: "films" });
    expect(keyAction({ key: "2" }, ids, navigation, tools, true)).toEqual({ go: "audio" });
    expect(keyAction({ key: "5" }, ids, navigation, tools, true)).toBeNull();
  });

  it("leaves typing, shortcuts and other keys alone", () => {
    expect(keyAction({ key: "2", inField: true }, ids)).toBeNull();
    expect(keyAction({ key: "/", inField: true }, ids)).toBeNull();
    expect(keyAction({ key: "2", metaKey: true }, ids)).toBeNull();
    expect(keyAction({ key: "2", ctrlKey: true }, ids)).toBeNull();
    expect(keyAction({ key: "2", altKey: true }, ids)).toBeNull();
    expect(keyAction({ key: "2", shiftKey: true }, ids)).toBeNull();
    expect(keyAction({ key: "0", inField: true }, ids, navigation, ["films"])).toBeNull();
    expect(keyAction({ key: "a" }, ids)).toBeNull();
    expect(keyAction({ key: "/" }, ids)).toEqual({ search: true });
  });

  it("routes only to an enabled module", () => {
    expect(fromHash("#ci", ids)).toBe("ci");
    expect(fromHash("#board/KIT-1", ids)).toBe("board");
    expect(fromHash("#states", ids)).toBeNull();
    expect(fromHash("", ids)).toBeNull();
  });

  it("routes legacy Health links to Overview without requiring a Health rail item", () => {
    expect(fromHash("#health", ids)).toBe("overview");
    expect(fromHash("#health", ["health", "board"])).toBe("health");
  });
});

describe("stream frames", () => {
  const full = { event: "message", data: { badges: { ci: 2, board: 1 }, sections: { ci: { failed: ["a", "b"] } } } } as const;

  it("drops a patch that arrives before any full frame", () => {
    expect(merge(null, { event: "patch", data: { badges: { ci: 1 } } })).toBeNull();
  });

  it("changes only the keys a patch carries, and a null badge clears it", () => {
    const seen = merge(merge(null, full), { event: "patch", data: { badges: { board: null } } });
    expect(seen).toEqual({ badges: { ci: 2, board: null }, sections: { ci: { failed: ["a", "b"] } } });
  });

  it("replaces everything on a full frame, so an old module's section never lingers", () => {
    const seen = merge(merge(null, full), { event: "message", data: { badges: { ci: 0 }, sections: { git: {} } } });
    expect(seen).toEqual({ badges: { ci: 0 }, sections: { git: {} } });
  });
});

describe("badges", () => {
  it("reads its meaning, with the chef from config, and draws nothing for zero", () => {
    const html = renderToStaticMarkup(<Badge value={3} label={badgeLabel("Board", 3, "Sam")} />);
    expect(html).toContain('aria-label="Board: 3 waiting on Sam"');
    expect(html).toContain(">3<");
    expect(renderToStaticMarkup(<Badge value={0} label="x" />)).toBe("");
    expect(renderToStaticMarkup(<Badge value={null} label="x" />)).toBe("");
  });
});

describe("shell", () => {
  const View = (() => null) as never;
  const icon = () => null;
  const html = renderToStaticMarkup(
    <Shell config={{ kitchen: "testkitchen", chef: "Sam", modules: ["ci", "pool"], navigation: { ci: "5", pool: "7" } }}
      modules={{ ci: { id: "ci", title: "Tests and builds", icon, View } }} />,
  );

  it("puts Skip to content first and the module's h1 first in main", () => {
    expect(html.indexOf('class="skip')).toBeLessThan(html.indexOf("<header"));
    expect(html).toMatch(/<main id="main" tabindex="-1"[^>]*><h1>Tests and builds<\/h1>/);
  });

  it("shows a module the config lists but nobody wrote as Missing, naming its folder", () => {
    const missing = renderToStaticMarkup(<Shell config={{ kitchen: "testkitchen", chef: "Sam", modules: ["pool", "ci"] }} modules={{}} />);
    expect(missing).toMatch(/<div class="sheet sk" aria-busy="false"><div class="missing[^"]*" role="status"><p><strong>Missing<\/strong>.*<span>modules\/pool\/<\/span>/);
  });

  it("displays the configured ordinals in the same rows controlled by the phone disclosure", () => {
    expect(html).toContain('aria-controls="module-nav" aria-expanded="false"');
    expect(html).toMatch(/href="#ci" aria-current="page" aria-keyshortcuts="5"[^>]*><span[^>]*>5<\/span>/);
    expect(html).toMatch(/href="#pool" aria-keyshortcuts="7"[^>]*><span[^>]*>7<\/span>/);
  });

  it("R-PPUI-11 shows one module alone for Play Pen: no top bar, sidebar or other module, and stale data never as live", () => {
    const only = renderToStaticMarkup(<Shell config={{ kitchen: "testkitchen", chef: "Sam", modules: ["ci", "pool"], navigation: { ci: "5", pool: "7" } }}
      modules={{ ci: { id: "ci", title: "Tests and builds", icon, View } }} only="pool" />);
    expect(only).not.toMatch(/<header|<nav|class="skip/);
    expect(only).not.toContain('href="#ci"');
    expect(only).toMatch(/<main id="main" tabindex="-1" data-module="pool"><h1>Pool<\/h1>/);
    expect(only).toContain("Connecting…");
  });

  it("keeps Stack tools behind their own opener instead of making them top-level rows", () => {
    const stack = renderToStaticMarkup(<Shell config={{
      kitchen: "testkitchen", chef: "Sam", modules: ["ci", "films", "audio"], stackTools: ["films", "audio"],
    }} modules={{}} />);
    expect(stack).toMatch(/aria-keyshortcuts="0"[^>]*>.*<span>Stack tools<\/span>.*<\/button>/);
    expect(stack).not.toMatch(/href="#(?:films|audio)"/);
  });

  it("says Connecting before any frame, never Live", () => {
    expect(html).toContain("Connecting…");
    expect(html).not.toContain(">Live<");
  });
});

describe("design files", () => {
  it("serves the design's files from this origin and nothing outside them", async () => {
    const css = await serveDesign("css/themes.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toMatch(/^text\/css/);
    expect((await serveDesign("fonts/karla.woff2")).headers.get("content-type")).toBe("font/woff2");
    for (const bad of ["css/../package.json", "css/../../../package.json", "js/appearance.js", "/etc/passwd", "css/themes.css/..", "fonts/x.woff2"]) {
      expect((await serveDesign(bad)).status, bad).toBe(404);
    }
  });

  it("asks no other server for a font or stylesheet", async () => {
    for (const file of ["themes", "docs", "fonts", "sketchbook", "sketchbook-docs", "components"]) {
      const text = await (await serveDesign(`css/${file}.css`)).text();
      expect(text, file).not.toMatch(/url\(\s*["']?(https?:)?\/\/|@import/);
    }
  });

  // A kitchen's copy of the design holds only the served files; this repo's has the layout.
  const layout = path.join(designRoot() ?? "", "eleventy", "layout.njk");
  it.skipIf(!existsSync(layout))("wobbles with the design's own filters, the markup its page layout writes", () => {
    expect(readFileSync(layout, "utf8")).toContain(`<svg class="filters" aria-hidden="true">\n  ${FILTERS}\n</svg>`);
  });
});

describe("loading", () => {
  // first-look waits on aria-busy: a page shot while a part still reads is scored as if it were the page.
  it("calls a section busy while any part is still reading, and a to-do's pending status is not that", () => {
    expect(reading({ keys: { ok: false, pending: true, why: "Reading git…" }, rows: [] })).toBe(true);
    expect(reading({ line: { cooks: { ok: true, value: [{ name: "a" }] }, plates: [{ ok: false, pending: true }] } })).toBe(true);
    expect(reading({ ok: false, pending: false, why: "missing" })).toBe(false);
    expect(reading({ todos: [{ status: "pending" }], pending: false })).toBe(false);
  });
});
