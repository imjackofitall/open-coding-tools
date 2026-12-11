// Run: bun test ./packages/design/kit/highlight.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { escapeHtml } from "./header.ts";
import { highlightCode } from "./highlight.ts";
import { renderPage } from "./page.ts";
import { synthwave84 } from "./terminal.ts";

const designRoot = path.resolve(import.meta.dirname, "..");

function rgbToHex(rgb: string): string {
  const [r, g, b] = rgb.split(";").map(Number);
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

test("code block CSS tokens match non-glow synthwave84 from kit/terminal.ts", () => {
  const css = fs.readFileSync(path.join(designRoot, "css/components.css"), "utf8");
  const expected: Record<string, string> = {
    "code-paper": synthwave84.paper,
    "code-ink": synthwave84.text,
    "code-pink": synthwave84.pink,
    "code-bracket": synthwave84.bracket,
    "code-tag": synthwave84.tag,
    "code-keyword": synthwave84.keyword,
    "code-string": synthwave84.string,
    "code-comment": synthwave84.comment,
    "code-add": synthwave84.add,
    "code-remove": synthwave84.remove,
  };
  for (const [token, rgb] of Object.entries(expected)) {
    const hex = new RegExp(`--${token}:\\s*(#[\\da-f]{6})\\b`, "i").exec(css)?.[1]?.toLowerCase();
    assert.equal(hex, rgbToHex(rgb), `--${token}`);
  }
  const codeSection = css.slice(0, css.indexOf("blockquote"));
  assert.doesNotMatch(codeSection, /text-shadow/i);
});

test("highlightCode preserves every character verbatim and tags tokens across languages", () => {
  const samples: [string, string, RegExp][] = [
    ["ts", 'export type Item = { name: string }; // note\nconst n = count("a<b");\n', /tok-kw.*tok-type.*tok-cmt.*tok-fn.*tok-str/s],
    ["sh", "# build\nbun test --filter 'foo'\n", /tok-cmt.*tok-tag.*tok-type.*tok-str/s],
    ["toml", '[tests]\ncommand = "bun test"\n', /tok-type.*tok-fn.*tok-str/s],
    ["json", '{"ok": true, "n": 3}\n', /tok-fn.*tok-kw.*tok-str/s],
    ["html", '<!-- hi --><a href="/x">ok</a>\n', /tok-cmt.*tok-tag.*tok-fn.*tok-str/s],
    ["css", "/* c */\n.side { color: var(--ink); }\n", /tok-cmt.*tok-type.*tok-fn/s],
    ["diff", "@@ -1 +1 @@\n-old\n+new\n", /tok-fn.*tok-del.*tok-add/s],
    ["", "plain <text> & 1\n", /^plain &lt;text&gt; &amp; 1\n$/],
  ];
  for (const [lang, src, expected] of samples) {
    const html = highlightCode(src, lang);
    assert.match(html, expected, `lang=${lang}`);
    assert.equal(html.replace(/<[^>]+>/g, ""), escapeHtml(src), `round-trip lang=${lang}`);
  }
});

test("renderPage highlights fenced code blocks inside sketched pre cards", () => {
  const html = renderPage("# Demo\n\n```ts\nexport type Foo = { id: string };\n```\n", { base: designRoot });
  assert.match(html, /<pre class="sk"><code tabindex="0" class="language-ts"><span class="tok-kw">export<\/span>/);
});
