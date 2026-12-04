// Run: bun test ./packages/design/kit/kit.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { crossings, layers } from "./layers.ts";
import { problems as sequenceProblems, sequence } from "./sequence.ts";
import { frontMatter } from "./header.ts";
import { body, handDrawn, renderPage, unswiped } from "./page.ts";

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

test("DOC-META-1 front matter becomes the title, one quiet line, and a details list: status as a lifecycle, times, and what changed each revision", () => {
  const md = "---\nkey: MBT001\ntitle: A plan\nsummary: What it does.\nstatus: Approved\nenforced: false\nwritten: \"2026-12-02 12:09\"\nrevised:\n  - { at: \"2026-12-02 16:00\", what: First change. }\n  - { at: \"2026-12-03 09:05\", what: Second change. }\nreviewer: Someone else\nticket: 42\n---\n\n## Body\n";
  assert.equal(frontMatter(md).rest.trimStart().startsWith("## Body"), true);
  const html = renderPage(md, { base: root });
  assert.match(html, /<title>A plan<\/title>/);
  assert.match(html, /<h1[^>]*>.*A plan<\/h1>\s*<p class="lede">What it does\.<\/p>/s);
  const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const line = /<span class="doc-meta-line">([\s\S]*?)<\/span><details>/.exec(html)?.[1] ?? "";
  assert.equal(text(line), "Approved · MBT001 Not enforced yet · Revised 3 Dec, 9:05 am");
  assert.match(line, /<button[^>]+aria-label="Copy menu ID MBT001"><span translate="no">MBT001<\/span>/);
  const fields = [...html.matchAll(/<dt>([^<]+)<\/dt><dd>(.*?)<\/dd>/g)].map(([, k, v]) => `${k}=${text(v)}`);
  assert.deepEqual(fields, ["Status=Draft Approved In progress Done", "Written=2 December 2026, 12:09 pm", "Revised=3 Dec, 9:05 am Second change. 2 Dec, 4:00 pm First change.", "Reviewed by=Someone else", "ticket=42"]);
  assert.match(html, /<li class="now" aria-current="step"><span><i aria-hidden="true"><\/i>Approved<\/span><\/li>/);
  assert.match(body("```doc-meta\nstatus: Rejected\n```", root), /<dd><span class="badge">Rejected<\/span><\/dd>/, "a status outside the lifecycle is a plain badge");
  assert.doesNotMatch(html, /title: A plan/);
});

test("DOC-AGENT-1 an agent shows as its provider's mascot, its model in words and its effort", async () => {
  const { agentBadge, modelName, provider } = await import("./agents.ts");
  assert.equal(modelName("anthropic/claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName("openai-codex/gpt-5.6-sol"), "5.6 Sol");
  assert.deepEqual(["anthropic/claude-fable-5-2", "openai-codex/gpt-6.2-sol", "google/gemini-3-pro"].map(provider), ["anthropic", "openai", "other"]);
  assert.match(agentBadge({ model: "anthropic/claude-opus-5-5", effort: "xhigh" }), /aria-label="Claude"[\s\S]*>Opus 5\.5<[\s\S]*Extra high/);
  const html = renderPage("---\ntitle: T\nauthor: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }\nreviewer: { by: Reviewer, model: openai-codex/gpt-5.6-sol, effort: xhigh }\n---\n", { base: root });
  assert.match(/<span class="doc-meta-line">([\s\S]*?)<\/span><details>/.exec(html)?.[1] ?? "", /aria-label="Claude"[\s\S]*>Opus 5\.5<[\s\S]*High/);
  assert.match(html, /<dt>Written by<\/dt><dd><span class="agent-role">Executive chef<\/span><span class="agent"/);
  assert.match(html, /<dt>Reviewed by<\/dt><dd><span class="agent-role">Reviewer<\/span>[\s\S]*?aria-label="Codex"[\s\S]*?>5\.6 Sol<[\s\S]*?Extra high/);
});

test("DOC-AGENT-2 any page can show an agent or a header from a fenced block", () => {
  const html = body(["```agent", "{ by: Reviewer, model: openai/o3, effort: medium }", "```", "", "```doc-meta", "status: Plan", "author: { model: anthropic/claude-opus-5-5 }", "```"].join("\n"), root);
  assert.match(html, /<span class="agent-role">Reviewer<\/span><span class="agent"[\s\S]*?aria-label="Codex"[\s\S]*?>o3<[\s\S]*?>Medium</);
  assert.match(html, /class="doc-meta-line">[\s\S]*?Plan[\s\S]*?>Opus 5\.5</);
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
