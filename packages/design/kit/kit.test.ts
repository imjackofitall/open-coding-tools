// Run: bun test ./packages/design/kit/kit.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { crossings, layers } from "./layers.ts";
import { problems as sequenceProblems, sequence } from "./sequence.ts";
import { frontMatter, publishableMarkdown } from "./header.ts";
import { body, handDrawn, renderPage, unswiped } from "./page.ts";
import { renderSidebar } from "./sidebar.ts";
import { components } from "../eleventy/index.js";
import { MAX_SCREEN_BYTES, readTerminalScreen, withChip } from "./terminal-screen.ts";
import { terminalRoles } from "./terminal.ts";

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

const planDraft = "---\nkey: MBT001\ntitle: Menu\n";
const planDescription = "\nThe reader's goal.\n";
const planImplementation = "\n## ==Implementation==\n\nBuild a preview.\n\n### Work ==items==\n\n1. Verify the preview.\n";

test("DOC-PLAN-1 writing Implementation does not unlock it without Description approval", () => {
  const html = renderPage(planDraft + "---\n" + planDescription + planImplementation, { base: root });
  assert.match(html, /<button[^>]+id="tab-description"[^>]+aria-selected="true"[^>]+aria-label="Description, not approved"[^>]*><span[^>]*><\/span>Description<\/button>/);
  assert.match(html, /<button[^>]+id="tab-implementation"[^>]+aria-label="Implementation, locked"[^>]+disabled[^>]*><span[^>]*><\/span>Implementation<\/button>/);
  assert.doesNotMatch(html, /Build a preview|Verify the preview/);
});

test("DOC-PLAN-1 approving Description unlocks Implementation without approving it", () => {
  const html = renderPage(planDraft + "approvals: { description: true }\n---\n" + planDescription + planImplementation, { base: root });
  assert.match(html, /aria-label="Description, approved"[^>]*><span[^>]*>✓<\/span>Description<\/button>/);
  assert.match(html, /aria-label="Implementation, not approved"><span[^>]*><\/span>Implementation<\/button>/);
  assert.match(html, /<section id="plan-implementation"[^>]* hidden>[\s\S]*?Build a preview\.[\s\S]*?Work <span class="swipe">items<\/span>[\s\S]*?Verify the preview\.[\s\S]*?<\/section>/);
});

test("DOC-PLAN-1 an example in a code fence is not a written implementation", () => {
  const html = renderPage(planDraft + "approvals: { description: true }\n---\n" + planDescription + "\n```\n## Implementation\n```\n", { base: root });
  assert.match(html, /<section id="plan-description"[^>]*>[\s\S]*?## Implementation[\s\S]*?<\/section>/);
  assert.match(html, /<section id="plan-implementation"[^>]* hidden>\s*<p>Implementation has not been written yet\.<\/p>/);
});

test("DOC-PLAN-1 green checks mean explicit approval and cannot skip stages", () => {
  const approved = planDraft + "approvals: { description: true, implementation: true }\n---\n";
  const html = renderPage(approved + planDescription + planImplementation, { base: root });
  assert.match(html, /aria-label="Implementation, approved"><span[^>]*>✓<\/span>Implementation<\/button>/);
  assert.throws(() => renderPage(planDraft + "approvals: { implementation: true }\n---\n" + planDescription + planImplementation, { base: root }),
    /Approve Description before approving Implementation/);
  assert.throws(() => renderPage(approved + planDescription, { base: root }), /Write Implementation before approving it/);
  assert.throws(() => renderPage(approved + "## The goal\n" + planImplementation, { base: root }), /Write the plan description before approving it/);
});

test("DOC-NO-RAW-SVG a page drawing with raw <svg> is refused, naming the file; code about svg is not", () => {
  const dir = tmp();
  const raw = path.join(dir, "raw.md"), quoted = path.join(dir, "quoted.md");
  fs.writeFileSync(raw, "# Raw\n\n<svg viewBox=\"0 0 10 10\"><title>t</title></svg>\n");
  fs.writeFileSync(quoted, "# Quoted\n\nA drawing file starts with `<svg viewBox>`.\n\n```html\n<svg viewBox=\"0 0 1 1\"></svg>\n```\n");
  assert.deepEqual(handDrawn([raw, quoted]), [raw]);
  const cli = (f: string) => spawnSync(process.execPath, ["--no-install", "--no-env-file", path.join(root, "jstack/cli/jstack.ts"), "doc", "check", f], { encoding: "utf8", timeout: 30_000 });
  const refused = cli(raw);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /raw\.md draws a picture by hand/);
  assert.equal(cli(quoted).status, 0);
});

test("DOC-META-1 front matter becomes the title, only the latest date above the fold, and a details list: status as a lifecycle, author, times, and what changed each revision", () => {
  const md = "---\nkey: MBT001\ntitle: A plan\nsummary: What it does.\nstatus: Approved\nenforced: false\nwritten: \"2026-12-02 12:09\"\nrevised:\n  - { at: \"2026-12-02 16:00\", what: First change. }\n  - { at: \"2026-12-03 09:05\", what: Second change. }\nreviewer: Someone else\nticket: 42\n---\n\n## Body\n";
  assert.equal(frontMatter(md).rest.trimStart().startsWith("## Body"), true);
  const html = renderPage(md, { base: root });
  assert.match(html, /<title>A plan<\/title>/);
  assert.match(html, /<h1[^>]*>.*A plan<\/h1>\s*<p class="lede">What it does\.<\/p>/s);
  const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const line = /<span class="doc-meta-line">([\s\S]*?)<\/span><details>/.exec(html)?.[1] ?? "";
  assert.equal(text(line), "MBT001", "only the menu ID copy button sits beside the date");
  assert.equal(text(/<summary class="more[^"]*">([\s\S]*?)<\/summary>/.exec(html)?.[1] ?? ""), "Revised 3 Dec, 9:05 am Details");
  assert.match(line, /<button[^>]+aria-label="Copy menu ID MBT001"><span translate="no">MBT001<\/span>/);
  const fields = [...html.matchAll(/<dt>([^<]+)<\/dt><dd>(.*?)<\/dd>/g)].map(([, k, v]) => `${k}=${text(v)}`);
  assert.deepEqual(fields, ["Status=Draft Approved In progress Done", "Written=2 December 2026, 12:09 pm", "Revised=3 Dec, 9:05 am Second change. 2 Dec, 4:00 pm First change.", "Reviewed by=Someone else", "Enforced=Not yet", "ticket=42"]);
  assert.match(html, /<li class="now" aria-current="step"><span><i aria-hidden="true"><\/i>Approved<\/span><\/li>/);
  assert.match(body("```doc-meta\nstatus: Rejected\n```", root), /<dd><span class="badge">Rejected<\/span><\/dd>/, "a status outside the lifecycle is a plain badge");
  assert.doesNotMatch(html, /title: A plan/);
});

test("DOC-META-2 a page shows only its date above the fold, whatever its front matter says", () => {
  const html = renderPage("---\ntitle: T\nupdated: \"2026-12-07\"\nstatus: specified\nprovenance: authored\nauthor: { model: anthropic/claude-opus-5-5, effort: high }\n---\n\n## Body\n", { base: root });
  const above = html.slice(html.indexOf("<div class=\"doc-meta\">"), html.indexOf("<dl"));
  assert.equal(above.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), "Updated 7 Dec 2026 Details");
  assert.match(html, /<dt>Written by<\/dt>[\s\S]*?>Opus 5\.5</);
});

test("REQS-1 a requirements block shows a user story and folds its requirements behind short IDs with status", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "reqs-"));
  fs.mkdirSync(path.join(repo, ".git"));
  fs.mkdirSync(path.join(repo, "docs"));
  fs.writeFileSync(path.join(repo, "a.test.ts"), `test("reports the gaps in a spec change", () => {});\n`);
  const html = body(["```requirements", "story: As the owner, I want cards made for me, so that I never write them by hand.",
    "items:", "  - { id: R-T-1, when: a spec change is committed, then: the gaps are reported, test: reports the gaps in a spec change }",
    "  - { id: R-T-2, when: a card is written, then: it is written once, test: a test nobody wrote }",
    "  - { id: R-T-3, when: a change arrives twice, then: one card is written, test: reports the gaps in a spec change, status: planned }",
    "  - { id: R-T-4, when: a spec describes a check, then: it cannot authorise a command, status: stated }", "```"].join("\n"), path.join(repo, "docs"));
  const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text(html), /^As the owner, I want cards made for me, so that I never write them by hand\./);
  const summary = text(/<summary[^>]*>([\s\S]*?)<\/summary>/.exec(html)?.[1] ?? "");
  assert.equal(summary, "Requirements R-T-1 R-T-2 R-T-3 R-T-4 1 held · 1 missing · 1 planned · 1 stated");
  assert.match(html, /<details class="reqs">/, "folded by default");
  const rows = [...html.matchAll(/<tr id="[^"]+" data-status="([a-z]+)">/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["held", "missing", "planned", "stated"]);
  assert.match(html, /id="r-t-3" data-status="planned".*Test: reports the gaps in a spec change/);
  assert.match(text(html), /When a spec change is committed, the gaps are reported\./);
  assert.throws(() => body("```requirements\nitems:\n  - { id: STC-1, when: x, then: y, status: planned }\n```", repo), /R-/, "an ID that could be a card ID is refused");
});

test("REQS-3 each requirement row is a link target named by its ID", () => {
  const html = body(["```requirements", "story: As the chef, I want links to land on a requirement, so that I can read it at once.", "items:",
    "  - { id: R-T-12, when: a link names it, then: the row is its target, status: planned }", "```"].join("\n"), root);
  assert.match(html, /<tr id="r-t-12" data-status="planned">/);
});

test("a named requirements disclosure puts its subject before its identifiers", () => {
  const html = body(["```requirements", 'title: "Launch & layout rules"', "items:",
    "  - { id: R-T-12, when: the chat scrolls, then: the header stays put, status: stated }", "```"].join("\n"), root);
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(html)?.[1].replace(/<[^>]+>/g, "");
  assert.equal(summary, "Launch &amp; layout rules");
  assert.match(html, /<tr id="r-t-12" data-status="stated">/);
});

test("REQS-2 a Rust test function holds a requirement by its name", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "reqs-rs-"));
  fs.mkdirSync(path.join(repo, ".git"));
  fs.mkdirSync(path.join(repo, "docs"));
  fs.writeFileSync(path.join(repo, "sprite.rs"), "#[test]\n#[ignore]\nfn chip_keeps_her_slot() {}\n\nfn only_a_helper() {}\n");
  const html = body(["```requirements", "story: As the owner, I want Chip to stay put, so that I can find her.", "items:",
    "  - { id: R-T-1, when: the footer repaints, then: Chip stays, test: chip_keeps_her_slot }",
    "  - { id: R-T-2, when: a helper is named, then: it proves nothing, test: only_a_helper }", "```"].join("\n"), path.join(repo, "docs"));
  assert.deepEqual([...html.matchAll(/<tr id="[^"]+" data-status="([a-z]+)">/g)].map((m) => m[1]), ["held", "missing"]);
});

test("source trace remains private in rendered documentation", () => {
  const md = "---\ntitle: Hand-in\n'sourceTrace':\n  - spec: specifications/hand-in.md#REQ-HAND-IN\n    files: [native/private-check.rs]\n---\n\n## Read the receipt\n";
  const html = renderPage(md, { base: root });
  assert.match(html, /Read the receipt/);
  assert.doesNotMatch(html, /sourceTrace|REQ-HAND-IN|native\/private-check\.rs/);
  const twin = publishableMarkdown(md);
  assert.doesNotMatch(twin, /sourceTrace|REQ-HAND-IN|native\/private-check\.rs/);
  assert.equal(frontMatter(twin).data.title, "Hand-in");
  assert.equal(frontMatter(twin).rest, "\n## Read the receipt\n");
});

test("DOC-AGENT-1 an agent shows as its provider's mascot, its model in words and its effort", async () => {
  const { agentBadge, modelName, provider } = await import("./agents.ts");
  assert.equal(modelName("anthropic/claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName("openai-codex/gpt-5.6-sol"), "5.6 Sol");
  assert.deepEqual(["anthropic/claude-fable-5-2", "openai-codex/gpt-6.2-sol", "google/gemini-3-pro"].map(provider), ["anthropic", "openai", "other"]);
  assert.match(agentBadge({ model: "anthropic/claude-opus-5-5", effort: "xhigh" }), /aria-label="Claude"[\s\S]*>Opus 5\.5<[\s\S]*Extra high/);
  const html = renderPage("---\ntitle: T\nauthor: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }\nreviewer: { by: Reviewer, model: openai-codex/gpt-5.6-sol, effort: xhigh }\n---\n", { base: root });
  assert.doesNotMatch(html.split("<details>")[0], /class="agent"/, "the author never shows above the fold");
  assert.match(html, /<dt>Written by<\/dt><dd><span class="agent-role">Executive chef<\/span><span class="agent"/);
  assert.match(html, /<dt>Reviewed by<\/dt><dd><span class="agent-role">Reviewer<\/span>[\s\S]*?aria-label="Codex"[\s\S]*?>5\.6 Sol<[\s\S]*?Extra high/);
});

test("DOC-AGENT-2 any page can show an agent or a header from a fenced block", () => {
  const html = body(["```agent", "{ by: Reviewer, model: openai/o3, effort: medium }", "```", "", "```doc-meta", "status: Plan", "author: { model: anthropic/claude-opus-5-5 }", "```"].join("\n"), root);
  assert.match(html, /<span class="agent-role">Reviewer<\/span><span class="agent"[\s\S]*?aria-label="Codex"[\s\S]*?>o3<[\s\S]*?>Medium</);
  assert.match(html, /<details>[\s\S]*?<dt>Status<\/dt><dd>[\s\S]*?Plan[\s\S]*?<dt>Written by<\/dt><dd>[\s\S]*?>Opus 5\.5</);
  assert.doesNotMatch(html, /<pre/);
});

test("DOC-SWIPE-1 a heading's swiped word gets the highlighter, and a plan heading without one is refused", () => {
  const html = renderPage("---\ntitle: Chefs can't write scripts\nswipe: scripts\n---\n## The ==problem==\n\na == b stays text\n", { base: root });
  assert.match(html, /<h1>Chefs can&#39;t write <span class="swipe">scripts<\/span><\/h1>|<h1>Chefs can't write <span class="swipe">scripts<\/span><\/h1>/);
  assert.match(html, /<h2 id="the-problem">[\s\S]*?The <span class="swipe">problem<\/span><\/h2>/);
  assert.match(html, /a == b stays text/);
  assert.match(body("### Layer 2: the ==sky:audit==", root), /<span class="swipe swipe--sky">audit<\/span>/);
  assert.match(body("## Who ==teal:wins==", root), /<span class="swipe">teal:wins<\/span>/);
  const dir = tmp();
  const plan = path.join(dir, "plan.md"), note = path.join(dir, "note.md");
  fs.writeFileSync(plan, "---\ntitle: A plan\nauthor: { model: anthropic/claude-opus-5-5 }\n---\n## The ==design==\n\n```text\n## not a heading\n```\n\n### Plain\n");
  fs.writeFileSync(note, "---\ntitle: A card\nstatus: Ready\n---\n# No author, so no header and no rule\n");
  assert.deepEqual(unswiped([plan, note]), [`${plan}:2 title: A plan`, `${plan}:11 ### Plain`]);
});

test("SEQ-CAST-1 a sequence draws each participant as its own look, numbers its steps and keeps every label clear of every line", () => {
  const spec = {
    title: "Tries",
    cast: [{ id: "C", name: "Executive chef", look: "executive-chef" }, { id: "S", name: "Sealed session", look: "session" }, { id: "U", name: "Scratch audit", look: "audit" }],
    bands: [
      { title: "Try 1: the chef writes a script", layer: 1, steps: [{ from: "C", to: "S", say: "write x.ts", refused: true }, { from: "S", to: "C", say: "no such tool", reply: true }] },
      { title: "Try 2: a chef started another way", layer: 2, steps: [{ from: "C", to: "U", say: "leaves .scratch/x.sh" }, { from: "U", to: "U", say: "found on the next heartbeat" }] },
    ],
  };
  const d = sequence(spec);
  assert.deepEqual(crossings(d), []);
  assert.match(d.svg, /f-coord[\s\S]*f-metal[\s\S]*f-layer2/, "the executive chef's jacket, the session's padlock, the audit's lens");
  assert.equal(d.svg.match(/class="no"/g)?.length, 1, "one refused step, one red cross");
  assert.equal(d.svg.match(/class="edge refused"/g)?.length, 1, "the refused step's line is red");
  assert.equal(d.svg.match(/class="edge back reply"/g)?.length, 1, "one answer, grey and dotted");
  assert.match(d.svg, /class="band f-layer1"[\s\S]*class="band f-layer2"/);
  assert.deepEqual([...d.svg.matchAll(/<g class="step">[\s\S]*?>(\d+)<\/text>/g)].map((m) => m[1]), ["1", "2", "3", "4"]);
  assert.deepEqual(sequenceProblems({ ...spec, cast: [{ id: "C", name: "Chef", look: "robot" }] }).slice(0, 1), ["Chef's look must be one of executive-chef, chef, cook, session, audit, screen, board, mac"]);
});

test("PROTOTYPE-1 a prototype block runs its own file in a sandboxed frame, at each window size, with that file's code in the tabs", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "menu.html"), "<!doctype html><title>Menu</title><style>\n  /* The <body> uses the page background. */\n  nav { color: red; }\n</style><body><header>Top</header><nav>Menu</nav><script>\n  document.title = 'ready';\n</script></body>");
  const html = body(["```prototype", "src: menu.html", "title: The menu", "sizes:", "  - { name: Wide, width: 1440, height: 900, note: \"Sidebar, page.\" }", "  - { name: Phone, width: 390, height: 844 }", "```"].join("\n"), dir);
  assert.deepEqual({
    sizes: [...html.matchAll(/role="radio"[^>]*><span>([^<]+)<\/span> <span class="proto-dimensions">([^<]+)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`),
    sandbox: /<iframe[^>]*sandbox="([^"]*)"/.exec(html)?.[1],
    code: [...html.matchAll(/<pre class="proto-code"[^>]*>([^<]*)</g)].map((m) => m[1]),
  }, {
    sizes: ["Wide 1440×900", "Phone 390×844"],
    sandbox: "allow-scripts",
    code: ["&lt;header&gt;Top&lt;/header&gt;&lt;nav&gt;Menu&lt;/nav&gt;", "/* The &lt;body&gt; uses the page background. */\nnav { color: red; }", "document.title = 'ready';"],
  });
});

test("DOC-PROTO-2 only a page with a prototype carries the prototype's controls", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "p.html"), "<p>hi</p>");
  const withOne = renderPage("# A\n\n```prototype\nsrc: p.html\ntitle: P\n```\n", { base: dir });
  const without = renderPage("# B\n\nNo prototype here.\n", { base: dir });
  assert.deepEqual([withOne.includes('querySelectorAll("figure[data-prototype]")'), without.includes('querySelectorAll("figure[data-prototype]")')], [true, false]);
});

test("terminal blocks draw named sizes as selectable ANSI cells and safe links", (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "wide.ansi"),
    "\x1b[1;3;4;38;2;255;126;219;48;2;50;62;65mA界\x1b[22;23;24m " +
    "\x1b]8;id=one;https://example.com/?a=1&b=2\x1b\\<&\x1b]8;;\x07\n" +
    "\x1b[0m\x1b]8;;javascript:bad()\x07X\x1b]8;;\x07\n");
  fs.writeFileSync(path.join(dir, "narrow.ansi"), "ok\n");
  const source = `title: A pane\nsizes:
  - { name: Wide, cols: 6, rows: 2, src: wide.ansi }
  - { name: Narrow, cols: 2, rows: 1, src: narrow.ansi }`;
  const html = body(`\`\`\`terminal\n${source}\n\`\`\``, dir);
  assert.equal(components.terminal(source, { page: { inputPath: path.join(dir, "page.md") } }), html.trim());
  assert.match(html, /Wide <small>6×2<\/small>/);
  assert.match(html, /Narrow <small>2×1<\/small>/);
  assert.match(html, /<svg class="terminal-background"[^>]+viewBox="0 0 6 2"[^>]+><path fill="#323e41" d="M0 0H6v1H0Z"\/>/);
  assert.match(html, /<span class="terminal-row"><span style="--cells:1;color:#ff7edb;font-weight:700;font-style:italic;text-decoration:underline">A<\/span><span style="--cells:2;[^"]+">界<\/span><span style="--cells:1;color:#ff7edb"> <\/span><a href="https:\/\/example\.com\/\?a=1&amp;b=2" style="--cells:2;[^"]+">&lt;&amp;<\/a><\/span>\n/);
  const lastWideRow = html.slice(html.indexOf("\n<span class=\"terminal-row\">") + 1, html.indexOf("</pre>"));
  assert.equal(lastWideRow.replace(/<[^>]+>/g, ""), "X     ");
  assert.doesNotMatch(html, /javascript:|<iframe|<img/);
});

test("terminal backgrounds meet without seams at fractional cell sizes", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "fills.ansi"),
    "\x1b[48;2;255;0;0m \x1b[48;2;0;255;0m  \n\x1b[48;2;0;0;255m   \n");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ deviceScaleFactor: 1.25 });
  await page.setContent(renderPage("```terminal\ntitle: Fills\nsizes:\n  - { name: Pane, cols: 3, rows: 2, src: fills.ansi }\n```", { base: dir }));
  const paint = await page.evaluate(async () => {
    const svg = document.querySelector(".terminal-background")!;
    const img = new Image();
    img.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 25;
    canvas.height = 39;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const colours = new Set();
    for (let i = 0; i < bytes.length; i += 4) colours.add([...bytes.subarray(i, i + 4)].join(","));
    return [...colours].sort();
  });
  assert.deepEqual(paint, ["0,0,255,255", "0,255,0,255", "255,0,0,255"]);
});

test("terminal rules reach the boundaries of their cells without replacing selectable text", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "rules.ansi"), " │▏\n─┼─\n │▏\n");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderPage("```terminal\ntitle: Rules\nsizes:\n  - { name: Pane, cols: 3, rows: 3, src: rules.ansi }\n```", { base: dir }));
  const bounds = await page.evaluate(async () => {
    await document.fonts.ready;
    const [upright, rule] = document.querySelectorAll(".terminal-row");
    const vertical = upright.getBoundingClientRect();
    const edges = [...rule.querySelectorAll("svg path")].map((path) => path.getBoundingClientRect());
    const row = rule.getBoundingClientRect();
    const starts = [row.left, ...edges.map((ink) => ink.right)];
    const ends = [...edges.map((ink) => ink.left), row.right];
    const range = document.createRange();
    range.selectNodeContents(rule);
    const selection = window.getSelection()!;
    selection.addRange(range);
    return {
      vertical: [...upright.querySelectorAll(".terminal-glyph")].map((cell) => {
        const ink = cell.querySelector("svg path")?.getBoundingClientRect();
        return { text: cell.textContent, top: ink ? ink.top - vertical.top : null, bottom: ink ? ink.bottom - vertical.bottom : null };
      }),
      gaps: ends.map((end, i) => Math.abs(end - starts[i]) <= 1 / 64),
      copied: selection.toString().trim(),
    };
  });
  assert.deepEqual(bounds, {
    vertical: [
      { text: "│", top: 0, bottom: 0 },
      { text: "▏", top: 0, bottom: 0 },
    ],
    gaps: [true, true, true, true],
    copied: "─┼─",
  });
});

test("terminal rows match the proportions of the Ghostty reference grid", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "grid.ansi"), "Ready\n");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderPage("```terminal\ntitle: Grid\nsizes:\n  - { name: Pane, cols: 100, rows: 32, src: grid.ansi }\n```", { base: dir }));
  const ratio = await page.evaluate(async () => {
    await document.fonts.ready;
    const pane = document.querySelector(".terminal-grid")!.getBoundingClientRect();
    const row = document.querySelector(".terminal-row")!.getBoundingClientRect();
    return row.height / (pane.width / 100);
  });
  // Ghostty's JetBrains Mono grid in the 2× reference: 16 px wide and 34 px tall.
  assert.ok(Math.abs(ratio - 34 / 16) < 0.005, `row height / cell width: ${ratio}`);
});

test("terminal screen files record Chip without changing the text cells", () => {
  const slot = { state: "working", row: 2, column: 3, cols: 12, rows: 2 } as const;
  const source = "\x1b]777;chip;working;2;3;12;2\x07Ready\n";
  assert.equal(withChip("Ready\n", slot), source);
  assert.deepEqual(readTerminalScreen(source, 20, 4), {
    cells: readTerminalScreen("Ready\n", 20, 4).cells, chip: slot,
  });
  assert.throws(() => readTerminalScreen(source, 13, 4), /Chip placement exceeds the screen/);
});

test("terminal previews replay Chip’s native pixels, slot and timing", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const state of ["working", "idle"] as const) {
    fs.writeFileSync(path.join(dir, `${state}.ansi`), withChip("", { state, row: 2, column: 3, cols: 12, rows: 2 }));
  }
  const markdown = ["working", "idle"].map((state) =>
    `\`\`\`terminal\ntitle: Chip ${state}\nsizes:\n  - { name: Pane, cols: 20, rows: 4, src: ${state}.ansi }\n\`\`\``).join("\n\n");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setContent(renderPage(markdown, { base: dir }));
  const motion = await page.evaluate(async () => {
    await document.fonts.ready;
    const working = document.querySelector('.terminal-chip[data-state="working"]')!;
    const idle = document.querySelector('.terminal-chip[data-state="idle"]')!;
    const frame = (node: Element, time: number) => {
      const animation = node.getAnimations()[0];
      animation.pause();
      animation.currentTime = time;
      return Math.round(parseFloat(getComputedStyle(node).backgroundPositionY) * 14 / 100);
    };
    const pane = working.parentElement!.getBoundingClientRect();
    const slot = working.getBoundingClientRect();
    return {
      slot: [20 * (slot.left - pane.left) / pane.width, 4 * (slot.top - pane.top) / pane.height,
        20 * slot.width / pane.width, 4 * slot.height / pane.height].map(Math.round),
      aspect: slot.width / slot.height,
      walking: [0, 124, 125, 250, 375, 500, 625, 750, 875, 1000].map((time) => frame(working, time)),
      idle: [0, 29999, 30001, 30849, 30851, 31699, 31701, 32549, 32551, 33401].map((time) => frame(idle, time)),
      sheet: getComputedStyle(working).backgroundImage,
    };
  });
  assert.deepEqual(motion.slot, [2, 1, 12, 2]);
  assert.ok(Math.abs(motion.aspect - 192 / 68) < 0.01, `12×2-cell Chip aspect: ${motion.aspect}`);
  assert.deepEqual(motion.walking, [1, 1, 2, 3, 4, 5, 6, 7, 8, 1]);
  assert.deepEqual(motion.idle, [0, 0, 12, 12, 13, 13, 9, 9, 14, 12]);

  const png = Buffer.from(/data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(motion.sheet)?.[1] ?? "", "base64");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const frames = fs.readFileSync(path.join(root, "jstack/mascot/term/status-pixels.kitty"), "utf8").trimEnd().split("\n")
    .map((packet) => inflateSync(Buffer.from(packet, "base64")));
  assert.deepEqual([width, height], [256, 144 * frames.length]);
  const imageData: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") imageData.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const rows = inflateSync(Buffer.concat(imageData));
  const pixels = Buffer.alloc(width * height * 4);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    assert.equal(rows[start], 0);
    rows.copy(pixels, y * stride, start + 1, start + 1 + stride);
  }
  assert.deepEqual(pixels, Buffer.concat(frames));

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const working = document.querySelector('.terminal-chip[data-state="working"]')!;
    const idle = document.querySelector('.terminal-chip[data-state="idle"]')!;
    const sleep = idle.getAnimations()[0];
    sleep.pause();
    sleep.currentTime = 29999;
    const before = getComputedStyle(idle).backgroundPositionY;
    sleep.currentTime = 30000;
    return { working: working.getAnimations().length, before, after: getComputedStyle(idle).backgroundPositionY,
      delay: sleep.effect!.getTiming().delay, duration: sleep.effect!.getTiming().duration };
  });
  assert.deepEqual({ ...reduced, after: Math.round(parseFloat(reduced.after) * 14 / 100) },
    { working: 0, before: "0%", after: 9, delay: 30000, duration: 0 });
});

test("terminal blocks refuse unreadable files, byte overflow and cell overflow", (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "screen.ansi");
  const fence = "\`\`\`terminal\ntitle: A pane\nsizes:\n  - { name: Wide, cols: 2, rows: 1, src: screen.ansi }\n\`\`\`";
  assert.throws(() => body(fence, dir), /Terminal screen screen\.ansi .*ENOENT/);
  fs.writeFileSync(file, "abc\n");
  assert.throws(() => body(fence, dir), /Terminal screen screen\.ansi .*2 columns/);
  fs.truncateSync(file, MAX_SCREEN_BYTES + 1);
  assert.throws(() => body(fence, dir), /Terminal screen screen\.ansi .*exceeds .* bytes/);
});

test("terminal screen rejects cursor movement and non-link OSC commands", () => {
  for (const input of ["A\x1b[2;1HB", "A\x1b]0;Title\x07B"])
    assert.throws(() => readTerminalScreen(input, 20, 2), /Unsupported control sequence in screen row 1/);
});

test("terminal screen rejects transcript rows beyond its declared height", () => {
  assert.throws(() => readTerminalScreen("A\nB\n", 1, 1), /Screen exceeds 1 rows/);
});

test("terminal screen rejects both dimension caps", () => {
  for (const [cols, rows] of [[321, 1], [1, 121]])
    assert.throws(() => readTerminalScreen("A", cols, rows), /Screen dimensions must be 1–320 columns by 1–120 rows/);
});

test("terminal figure rejects absolute screen paths", (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "screen.ansi");
  fs.writeFileSync(file, "A\n");
  const fence = `\`\`\`terminal\ntitle: Pane\nsizes:\n  - { name: Wide, cols: 2, rows: 1, src: ${JSON.stringify(file)} }\n\`\`\``;
  assert.throws(() => body(fence, dir), /screen file beside the page \(src\)/);
});

test("terminal figure rejects parent paths and symlinks outside its page directory", (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const page = path.join(dir, "page");
  const outside = path.join(dir, "private.ansi");
  fs.mkdirSync(page);
  fs.writeFileSync(outside, "A\n");
  fs.symlinkSync(outside, path.join(page, "linked.ansi"));
  for (const src of ["../private.ansi", "linked.ansi"]) {
    const fence = `\`\`\`terminal\ntitle: Pane\nsizes:\n  - { name: Wide, cols: 2, rows: 1, src: ${src} }\n\`\`\``;
    assert.throws(() => body(fence, page), /screen file must be beside the page/);
  }
});

test("Chipolata's native and prototype colour roles agree", () => {
  const style = fs.readFileSync(path.join(root, "chipolata/native/src/ui/style.rs"), "utf8");
  const roles = Object.fromEntries([...style.matchAll(/const ([A-Z_]+): &str = "(\d+;\d+;\d+)";/g)].map(([, name, rgb]) => [name, rgb]));
  const { CODE_INK: _prototypeInk, ...shared } = terminalRoles();
  assert.deepEqual(shared, roles);
});

test("DOC-RENDER-2 a page's Sketchbook styles sit in a block the appearance switch turns off in the other schemes", () => {
  const sketchbook = fs.readFileSync(path.join(root, "packages/design/css/sketchbook.css"), "utf8").slice(0, 300);
  const page = renderPage("# A\n", { base: root });
  const holders = [...page.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)].filter((m) => m[2].includes(sketchbook)).map((m) => m[1].trim());
  assert.deepEqual(holders, ['class="sketchbook-only"']);
});

test("DOC-LEGEND-1 a paragraph after a diagram that explains its colours, arrows or bands is refused; other prose after it is not", () => {
  const seq = ["```mermaid", "flowchart TB", "  A --> B", "```", ""];
  for (const legend of ["Each band is a lane. A grey dotted arrow is an answer.", "Blue is yours. Tan is a cook's work.", "Solid arrows are requests."])
    assert.throws(() => body([...seq, legend].join("\n"), root), /followed by a legend[\s\S]*diagram's own labels/, legend);
  assert.doesNotThrow(() => body([...seq, "A plate is a slice's finished work. A taster checks it before it lands."].join("\n"), root));
  assert.doesNotThrow(() => body("Blue is yours, in prose with no diagram before it.", root));
});

test("book pages with nav: false render as sheets without cluttering the sidebar, and skills markup loads skills.js", () => {
  const html = renderPage("# Skills\n", {
    base: root,
    book: {
      start: "spec-skills",
      pages: [
        { id: "spec-skills", title: "Skills", html: '<article id="spec-skills"><div data-skills-catalogue></div></article>' },
        { id: "spec-skills-changes", title: "Changes", html: '<article id="spec-skills-changes" data-nav-owner="spec-skills"></article>', subpage: true, nav: false },
      ],
    },
  });
  const side = /<nav class="side"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
  assert.ok(side.includes('href="#spec-skills"'));
  assert.ok(!side.includes('href="#spec-skills-changes"'));
  assert.ok(html.includes('id="spec-skills-changes"'));
  assert.ok(html.includes('data-skill-filter'));
  assert.match(html, /<button class="menu" type="button" aria-label="Specifications" aria-expanded="false" aria-controls="sections"><span><svg[^>]*>.*class="menu-open".*class="menu-close"/);
});

test("renderSidebar emits grouped Skills sub-view, opens on active skill, and tags duplicates", () => {
  const html = renderSidebar([
    {
      heading: "Specifications",
      items: [
        { href: "#spec-architecture", title: "Architecture" },
        {
          href: "#spec-skills",
          title: "Skills",
          subView: {
            id: "skills",
            label: "Skills",
            overviewHref: "#spec-skills",
            overviewTitle: "Skills catalogue",
            active: true,
            groups: [
              { name: "Repo skills", items: [{ href: "#spec-skills-fast-checks", title: "Fast checks", slug: "fast-checks", tag: ".agents", current: true }] },
              { name: "Shipped jstack skills", items: [{ href: "#spec-skills-jstack-fast-checks", title: "Fast checks", slug: "fast-checks", tag: "jstack" }] },
            ],
          },
        },
      ],
    },
  ], { label: "Specifications" });
  assert.match(html, /<nav class="side has-views"[^>]*tabindex="-1">/);
  assert.match(html, /<div class="view" data-view="sections" hidden>/);
  assert.match(html, /<button type="button" class="opener" data-open-view="skills" aria-current="true">Skills<span class="meta"><span class="badge">2<\/span>/);
  assert.match(html, /<div class="view" data-view="skills" data-overview-href="#spec-skills">/);
  assert.match(html, /<h3>Repo skills<\/h3>.*<span class="tag">\.agents<\/span>.*<h3>Shipped jstack skills<\/h3>.*<span class="tag">jstack<\/span>/);
  const sectionsView = /<div class="view" data-view="sections"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.ok(!sectionsView.includes("spec-skills-fast-checks"));
});
