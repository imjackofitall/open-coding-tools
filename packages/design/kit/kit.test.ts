// Run: node --test packages/design/kit/kit.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { crossings, layers } from "./layers.ts";
import { body, handDrawn, renderPage } from "./page.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kit-"));

test("DOC-SEQ-1 a mermaid sequence block draws every actor, message and alt frame", () => {
  const html = body(["```mermaid", "sequenceDiagram", "  participant C as Chef", "  participant L as Sealed launcher",
    "  C->>L: write x.ts", "  L-->>C: no such tool", "  alt chef started another way", "    C->>L: try again", "  end", "```"].join("\n"), root);
  assert.match(html, /<figure class="diagram sk/);
  for (const text of ["Chef", "Sealed launcher", "write x.ts", "no such tool", "chef started another way"]) assert.ok(html.includes(text), `missing ${text}`);
  assert.doesNotMatch(html, /<code class="language-mermaid"/);
});

test("DOC-LAYOUT-1 a layers block lays every label clear of every line, however long the words", () => {
  const spec = {
    title: "Three layers",
    layers: ["Sealed launcher with a long name", "House rules", "Scratch audit"],
    tries: [
      { label: "chef writes a script", stop: 1, note: "no tool to do it" },
      { label: "a much longer label for a try that runs on and on", stop: 2, note: "refused, and told to file a card instead" },
      { label: "x", stop: 3, caught: true, note: "caught: a fault, red on the health tab" },
    ],
  };
  const drawn = layers(spec);
  assert.deepEqual(crossings(drawn), []);
  // Every try's arrow ends at the layer that stops it, with holes in the layers before it.
  assert.equal(drawn.lines.length, 3);
  assert.equal((drawn.svg.match(/class="ln hole"/g) ?? []).length, 0 + 1 + 2);
  // The check bites: a label laid across a line is reported.
  assert.equal(crossings({ labels: [{ x: 0, y: 0, w: 100, h: 20, text: "over" }], lines: [{ x1: 10, y1: 10, x2: 200, y2: 10 }] }).length, 1);
  const html = body(["```layers", "title: Two", "layers: [A, B]", "tries:", "  - { label: one, stop: 1 }", "  - { label: two, stop: 2, caught: true }", "```"].join("\n"), root);
  assert.match(html, /<figure class="diagram sk[^"]*"[^>]*><div class="drawing"[^>]*><svg role="img"/);
});

test("DOC-LAYOUT-1 a layers block with a mistake names it", () => {
  assert.throws(() => layers({ title: "t", layers: ["A"], tries: [{ label: "x", stop: 2 }] }), /stop must be a layer number from 1 to 1/);
});

test("DOC-RENDER-1 a page is self-contained: fonts, styles and the appearance switch inside, tables as cards", () => {
  const html = renderPage("# Title\n\n| A | B |\n|---|---|\n| 1 | 2 |\n", { base: root });
  assert.match(html, /@font-face[\s\S]*url\("data:font\/woff2;base64,/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet|<script[^>]+src=|url\("\.\.\/fonts/);
  assert.match(html, /<details class="look">[\s\S]*name="look-mode" value="light"/);
  assert.match(html, /<div class="sk table"><table>/);
  assert.match(html, /<title>Title<\/title>/);
});

test("DOC-NO-RAW-SVG a page drawing with raw <svg> is refused, naming the file; code about svg is not", () => {
  const dir = tmp();
  const raw = path.join(dir, "raw.md"), quoted = path.join(dir, "quoted.md");
  fs.writeFileSync(raw, "# Raw\n\n<svg viewBox=\"0 0 10 10\"><title>t</title></svg>\n");
  fs.writeFileSync(quoted, "# Quoted\n\nA drawing file starts with `<svg viewBox>`.\n\n```html\n<svg viewBox=\"0 0 1 1\"></svg>\n```\n");
  assert.deepEqual(handDrawn([raw, quoted]), [raw]);
  const cli = (f: string) => spawnSync("node", [path.join(root, "jstack/cli/jstack.ts"), "doc", "check", f], { encoding: "utf8" });
  const refused = cli(raw);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /raw\.md draws a picture by hand/);
  assert.equal(cli(quoted).status, 0);
});
