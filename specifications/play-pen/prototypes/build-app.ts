// Builds app.html, the Play Pen prototype, from app-source.html: every Chat drawn as the Chipolata display, and every
// cook openable. Chipwarden's Chat, the kitchen's Chat (Chiperus) and each cook's Chat become terminal panes in the
// forms of the locked chat screens (specifications/chipolata/display.md), sized to fill the window's content area as
// Ghostty would. Each cook's Overview and Chat come from cooks.json. Edit app-source.html or cooks.json, never
// app.html. Run: bun specifications/play-pen/prototypes/build-app.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../../..");
const here = import.meta.dirname;
const kit = path.join(repo, "packages/design/kit");
const { terminalFigure } = await import(path.join(kit, "terminal-figure.ts"));
const { terminalChipCss } = await import(path.join(kit, "terminal-chip.ts"));
const { encodeScreen, withChip } = await import(path.join(kit, "terminal-screen.ts"));

type Block =
  | { kind: "read"; path: string } | { kind: "searched"; query: string; in: string } | { kind: "listed"; path: string }
  | { kind: "edited" | "created"; path: string; add: number; del: number; lines: string[] }
  | { kind: "command"; cmd: string; out: string[]; exit: number | null }
  | { kind: "direction" | "reply" | "you"; text: string; link?: [string, string] }
  | { kind: "did"; verb: string; text: string };
type Cook = {
  slice: string; card: string; cardTitle: string; menu: string | null; menuTitle: string | null; cardState: string;
  title: string; description: string; doneWhen: string[]; mayChange: string[]; mustNotChange: string[];
  activity: [string, string][]; changes: [string, number, number][]; otherSlice: string | null;
  dependsOn: [string, string, string][]; model: string; modelName: string; effort: string;
  status: { kind: "working" | "parked"; step: string; age: string }; heartbeat: string;
  station: string; branch: string; disk: string; git: string; gitNote: string; pane: Block[];
};
const cooks: Cook[] = JSON.parse(fs.readFileSync(path.join(here, "cooks.json"), "utf8"));
const slug = (slice: string) => slice.toLowerCase();

// Panes fill the content area at 1440×900, in cells of 6.9 by 14.66 px: beside the sidebar, below the title bar and
// pane bar. A per-screen page has no sidebar or title bar, so its panes are drawn again wider (see subsets below).
let COLS = 172, ROWS = 56;

// Chipolata's colours, as the locked screens use them.
const C = {
  head: "#1c2430", canvas: "#0a0e14", quiet: "#c4cfd3", bright: "#fbf9f1", mint: "#b4e2c5", lilac: "#cbbee8",
  sky: "#a6d3ef", ink: "#26313d", rule: "#5a6672", add: "#09f7a0", del: "#fe4450", bubble: "#323e41",
};
type Cell = { text: string; width: number; fg: string; bg: string; bold: boolean; italic: boolean; underline: boolean; link: string };
type Seg = [string, string?, string?, { bold?: boolean; underline?: boolean; link?: string }?];
const cell = (text: string, fg = C.quiet, bg = C.canvas, o: Seg[3] = {}): Cell =>
  ({ text, width: 1, fg, bg, bold: !!o.bold, italic: false, underline: !!o.underline, link: o.link ?? "" });
// A row from segments [text, fg, bg, style], padded to the width with the given fill, or with a right part.
function row(left: Seg[], fill = C.canvas, right: Seg[] = [], rightPad = 0): Cell[] {
  const cells = (segs: Seg[]) => segs.flatMap(([t, fg, bg, o]) => [...t].map((ch) => cell(ch, fg ?? C.quiet, bg ?? fill, o)));
  const l = cells(left), r = cells(right);
  const gap = COLS - l.length - r.length - rightPad;
  if (gap < 0) throw new Error(`row too wide: ${left.map((s) => s[0]).join("")}`);
  return [...l, ...Array.from({ length: gap }, () => cell(" ", C.quiet, fill)), ...r, ...Array.from({ length: rightPad }, () => cell(" ", C.quiet, fill))];
}
const blank = (bg = C.canvas) => row([], bg);
const wrap = (text: string, width: number) => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) lines.push(line), line = word;
    else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
};
const split = (p: string) => { const i = p.lastIndexOf("/"); return [p.slice(0, i + 1), p.slice(i + 1)]; };

function block(b: Block, me: string): Cell[][] {
  const bubbleWidth = Math.floor(COLS * 0.6);
  switch (b.kind) {
    case "read": { const [dir, base] = split(b.path); return [row([[" "], [" Read ", C.lilac, , { bold: true }], [dir], [base, C.lilac, , { bold: true }]])]; }
    case "listed": return [row([[" "], [" Listed ", , , { bold: true }], [b.path, C.bright, , { bold: true }]])];
    case "searched": return [row([[" "], [" Searched ", , , { bold: true }], [`"${b.query}" in ${b.in}`, C.bright, , { bold: true }]])];
    case "did": return [row([[" "], [` ${b.verb} `, C.mint, , { bold: true }], [b.text]])];
    case "edited": case "created": {
      const [dir, base] = split(b.path);
      const gutter: Seg[] = [[" "], ["▏", C.rule, C.head], [" ", , C.head]];
      const head = row([...gutter, [b.kind === "edited" ? " Edited " : " Created ", C.ink, C.mint, { bold: true }], [dir, , C.head], [base, C.mint, C.head, { bold: true }], [" [", , C.head], [`+${b.add}`, C.add, C.head], ["/", , C.head], [`−${b.del}`, C.del, C.head], ["]", , C.head]], C.head, [["  ", , C.canvas]]);
      const lines = b.lines.map((l) => row([...gutter, [l, l.startsWith("+") ? C.add : l.startsWith("-") ? C.del : C.quiet, C.head]], C.head, [["  ", , C.canvas]]));
      return [head, ...lines];
    }
    case "command": return [
      row([[` $ ${b.cmd}`]]), ...b.out.map((o) => row([[` ${o}`]])),
      ...(b.exit === null ? [] : [blank(), row([[` Exit status: ${b.exit}`]])]),
    ];
    case "reply": {
      const lines = wrap(b.text, bubbleWidth - 2);
      const w = Math.max(...lines.map((l) => l.length)) + 2;
      return [row([[" "], [me, C.bright, , { bold: true }]]), ...lines.map((l) => row([[" "], [` ${l.padEnd(w - 2)} `, C.bright, C.bubble]])),
        ...(b.link ? [row([[" "], [b.link[0], C.sky, , { underline: true, link: b.link[1] }]])] : [])];
    }
    case "you": case "direction": {
      const label = b.kind === "you" ? "You" : "Chiperus";
      const lines = wrap(b.text, bubbleWidth - 2);
      const w = Math.max(...lines.map((l) => l.length)) + 2;
      return [row([], C.canvas, [[label, C.sky, , { bold: true }]], 3), ...lines.map((l) => row([], C.canvas, [[` ${l.padEnd(w - 2)} `, C.ink, C.sky]], 3))];
    }
  }
}

type Pane = { who: string; header: Seg[][]; signIn: string; blocks: Block[]; composer: boolean; status: Seg[]; meters: string; model: string; extra?: string; chip: "working" | "idle" };
function pane(p: Pane): string {
  const top = [
    row([[` ${p.who}`, C.bright, C.head, { bold: true }]], C.head, [[p.signIn, C.mint, C.head]], 1),
    ...p.header.map((segs) => row(segs, C.head)),
  ];
  const body: Cell[][] = [blank()];
  for (const b of p.blocks) body.push(...block(b, p.who), blank());
  const rule = row([["─".repeat(COLS), C.rule, C.head]], C.head);
  const chipCol = COLS - 15, divider = COLS - 21;
  const stripRow = (left: Seg[], right: Seg[]) => {
    const l = row(left, C.head).slice(0, divider - 1 - right.reduce((n, s) => n + [...s[0]].length, 0));
    const r = row(right, C.head).slice(0, right.reduce((n, s) => n + [...s[0]].length, 0));
    return [...l, ...r, cell(" ", C.quiet, C.head), cell("│", C.rule, C.head), ...Array.from({ length: COLS - divider - 1 }, () => cell(" ", C.quiet, C.head))];
  };
  const strip = [
    stripRow([[" "], ...p.status], [[p.meters, C.quiet, C.head]]),
    stripRow([[" Context 4%  ▎", C.quiet, C.head], ["───────", C.rule, C.head], [` · ${p.model}`, C.quiet, C.head]], []),
    ...(p.extra ? [row([[` ${p.extra}`, C.bright, C.head]], C.head)] : []),
  ];
  const bottom = [rule, ...(p.composer ? [row([[" ", , C.head], ["▎ ", C.lilac, C.head, { bold: true }]], C.head), rule] : []), ...strip];
  const room = ROWS - top.length - bottom.length;
  if (body.length > room) throw new Error(`${p.who}: chat needs ${body.length} rows, has ${room}`);
  while (body.length < room) body.push(blank());
  const cells = [...top, ...body, ...bottom];
  const chipRow = top.length + body.length + (p.composer ? 3 : 1) + 1;
  return withChip(encodeScreen(cells), { state: p.chip, row: chipRow, column: chipCol, cols: 12, rows: 2 });
}

const screens = fs.mkdtempSync(path.join(os.tmpdir(), "play-pen-panes-"));
// The figure only links web addresses, so a link to another Play Pen screen is made an app link after drawing.
const figure = (name: string, src: string, links: [string, string][] = []) => {
  fs.writeFileSync(path.join(screens, `${name}-${COLS}.ansi`), src);
  let html = terminalFigure({ title: name, sizes: [{ name: "Wide", cols: COLS, rows: ROWS, src: `${name}-${COLS}.ansi` }] }, screens);
  for (const [text, href] of links) {
    const before = html;
    html = html.replace(new RegExp(`<span( style="[^"]*text-decoration:underline">${text}</)span>`), `<a href="${href}"$1a>`);
    if (html === before) die(`link ${text}`);
  }
  return html;
};
const signIn = (model: string) => (model.startsWith("anthropic/") ? "Claude: signed in" : "ChatGPT: signed in");
const shortModel = (model: string) => model.split("/")[1];

const cookPane = (c: Cook) => figure(slug(c.slice), pane({
  who: "Chipolata", signIn: signIn(c.model), composer: false, chip: c.status.kind === "working" ? "working" : "idle",
  header: [[[` ${c.title}`, C.quiet, C.head]], [[" ~/plugin-studio", C.quiet, C.head]]],
  blocks: c.pane,
  status: c.status.kind === "working" ? [[`⠹ ${c.status.step}`, C.lilac, C.head, { bold: true }], [" · Scoped", C.bright, C.head]] : [["‖ Parked by Chiperus", C.quiet, C.head, { bold: true }], [" · Scoped", C.bright, C.head]],
  meters: "18.4k tokens · $0.21", model: shortModel(c.model),
}));

const working = cooks.filter((c) => c.status.kind === "working").length, parked = cooks.length - working;
const chiperusLinks: [string, string][] = [["See the dependency map", "#screen-06"], ["Open STU-20-S1", "#screen-c-stu-20-s1-o"]];
const chiperusPane = () => figure("chiperus", pane({
  who: "Chiperus", signIn: "ChatGPT: signed in", composer: true, chip: "idle",
  header: [[[" ", , C.head], ["Kitchen on", C.mint, C.head, { bold: true }], [" · Plugin Studio · ~/plugin-studio", C.quiet, C.head]]],
  blocks: [
    { kind: "you", text: "What's holding up the exports menu?" },
    { kind: "reply", text: "REL-3 waits on STU-23, and STU-23 waits on STU-21. STU-21 is in review now. When it passes, I'll start STU-23.", link: ["See the dependency map", "#screen-06"] },
    { kind: "you", text: "Who's on STU-20?" },
    { kind: "reply", text: "Two cooks. STU-20-S1 runs on Sonnet 5.5 and STU-20-S2 on Opus 5.5. Both checked in within the last few minutes.", link: ["Open STU-20-S1", "#screen-c-stu-20-s1-o"] },
  ],
  status: [["Ready", C.quiet, C.head, { bold: true }], [" · Executive chef", C.bright, C.head]],
  meters: "42.1k tokens · $0.38", model: "gpt-6.2-sol", extra: `${working} working · 0 needs you · ${parked} parked`,
}), chiperusLinks);
const chipwardenPane = () => figure("chipwarden", pane({
  who: "Chipwarden", signIn: "ChatGPT: signed in", composer: true, chip: "idle",
  header: [[[" 1 kitchen on · 1 off · 0 unreadable", C.quiet, C.head]]],
  blocks: [
    { kind: "you", text: "How's Plugin Studio going?" },
    { kind: "reply", text: "Well. Seven cooks are working across the value, sound and button menus. STU-12 and STU-21 are waiting for review. One cook is on REL-7, which isn't on any menu.", link: ["See the plan", "#screen-01"] },
    { kind: "did", verb: "Directed", text: "Plugin Studio: put REL-7 on a menu or stop it" },
    { kind: "you", text: "I've paused Open Coding Tools. Put everything into Plugin Studio." },
    { kind: "did", verb: "Limits", text: "Plugin Studio 8 cooks · Open Coding Tools 0" },
    { kind: "reply", text: "Will do. Plugin Studio gets every cook until you switch Open Coding Tools back on." },
  ],
  status: [["Ready", C.quiet, C.head, { bold: true }], [" · Outer-loop supervisor", C.bright, C.head], [` · ${working} of 8 cooks`, C.quiet, C.head]],
  meters: "9.8k tokens · $0.09", model: "gpt-6.2-sol",
}), [["See the plan", "#screen-01"]]);

// --- The app ------------------------------------------------------------------------------------------------------
let app = fs.readFileSync(path.join(here, "app-source.html"), "utf8");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mascot = new Map<string, string>();
for (const m of app.matchAll(/title="([a-z-]+\/[a-z0-9.-]+), (?:medium|high) effort"><span class="agent-seg">(<svg[\s\S]*?<\/svg>)<\/span>/g)) mascot.set(m[1], m[2]);
const badge = (c: Cook) => `<span class="agent" title="${c.model}, ${c.effort} effort"><span class="agent-seg">${mascot.get(c.model) ?? die(c.model)}</span><span class="agent-seg agent-model">${c.modelName}</span><span class="agent-seg agent-effort">${c.effort[0].toUpperCase()}${c.effort.slice(1)}</span></span>`;
function die(what: string): never { throw new Error(`missing ${what}`); }
const status = (c: Cook, age = true) => `<span class="status ${c.status.kind}"><i aria-hidden="true"></i>${esc(c.status.kind === "parked" ? "Parked by Chiperus" : c.status.step)}${age ? ` · ${c.status.age}` : ""}</span>`;

const overview = (c: Cook) => {
  const other = c.otherSlice ? cooks.find((o) => o.slice === c.otherSlice) : null;
  return `<section class="play-pen-window dp-shot" id="screen-c-${slug(c.slice)}-o" data-shot="${slug(c.slice)}-overview" data-cook="${slug(c.slice)}" aria-label="${c.slice} Overview full-window sketch">
  <div class="dp-shot-main">
    <p class="scope">Plugin Studio · Cooks · ${c.slice}</p>
    <div class="deep">
      <div class="deep-main">
        <p class="deep-head"><span class="bcard-id">${c.slice}</span><span class="bcard-state">${status(c, false)} ▾</span></p>
        <h4 class="deep-title">${esc(c.title)}</h4>
        <section><p class="deep-label">Description</p><p>${esc(c.description)}</p></section>
        <section><p class="deep-label">Done when</p><ul class="deep-checks">${c.doneWhen.map((d) => `<li><i aria-hidden="true"></i>${esc(d)}</li>`).join("")}</ul><small>Checks run after the cook hands in.</small></section>
        <section><p class="deep-label">May change</p><ul class="deep-files">${c.mayChange.map((f) => `<li><code>${esc(f)}</code></li>`).join("")}</ul></section>
        <section><p class="deep-label">Must not change</p><ul class="deep-plain">${c.mustNotChange.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></section>
        <section><p class="deep-label">Activity</p><ol class="deep-activity">${c.activity.map(([t, a]) => `<li><small>${t}</small><span>${esc(a)}</span></li>`).join("")}</ol></section>
        <section><p class="deep-label">Changes so far</p><ul class="deep-files">${c.changes.map(([f, a, d]) => `<li><code>${esc(f)}</code><span class="add">+${a}</span><span class="del">−${d}</span></li>`).join("")}</ul></section>
      </div>
      <aside class="deep-side">
        <dl>
          <div><dt>Card</dt><dd><span class="bcard-id">${c.card}</span><span>${esc(c.cardTitle)}</span><small>${c.menu ? `Menu ${c.menu} · ${c.cardState}` : `On no menu · ${c.cardState}`}</small></dd></div>
          ${other ? `<div><dt>Other slice</dt><dd><span class="bcard-cook"><span class="bcard-mascot" title="${other.modelName}, ${other.effort}">${mascot.get(other.model)}</span><a href="#screen-c-${slug(other.slice)}-o">${other.slice}</a></span><small>${status(other)}</small></dd></div>` : ""}
          ${c.dependsOn.length ? `<div><dt>Depends on</dt><dd>${c.dependsOn.map(([id, t, s]) => `<span class="bcard-id">${id}</span><small>${esc(t)} · ${s}</small>`).join("")}</dd></div>` : ""}
          <div><dt>Cook</dt><dd>Chipolata${badge(c)}</dd></div>
          <div><dt>State</dt><dd>${status(c, false)}<small>${esc(c.heartbeat)}</small></dd></div>
          <div><dt>Station</dt><dd><code>${c.station}</code><small>Branch <code>${c.branch}</code></small></dd></div>
          <div><dt>Disk</dt><dd>${c.disk}</dd></div>
          <div><dt>Git</dt><dd>${esc(c.git)}<small>${esc(c.gitNote)}</small></dd></div>
        </dl>
      </aside>
    </div>
  </div>
</section>`;
};
const termScreen = (id: string, shot: string, title: string, fig: string, cook?: Cook) => `<section class="play-pen-window dp-shot" id="${id}" data-shot="${shot}"${cook ? ` data-cook="${slug(cook.slice)}"` : ""} aria-label="${title} full-window sketch">
  <div class="dp-shot-main term-pane">
    <div class="pane-bar"><span>${title}</span>${cook ? `<small>${status(cook)}</small>` : ""}</div>
    <div class="ghostty">${fig}</div>
  </div>
</section>`;

const section = (id: string) => new RegExp(`<section class="play-pen-window dp-shot" id="${id}"[\\s\\S]*?\\n</section>`);
for (const id of ["screen-02", "screen-07", "screen-08", "screen-09"]) if (!section(id).test(app)) die(id);
const paneCss = `/* Play Pen panes */
@font-face { font-family: "JetBrains Mono"; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(repo, "packages/design/fonts/jetbrains-mono.woff2")).toString("base64")}) format("woff2"); }
${fs.readFileSync(path.join(kit, "terminal.css"), "utf8")}
${terminalChipCss()}
  .dp-shot .play-pen-sidebar .nest.cook-sub { display: block; }
  .dp-shot-main.term-pane { padding: 0; gap: 0; grid-template-rows: auto minmax(0, 1fr); background: #0a0e14; overflow: hidden; }
  .term-pane .pane-bar { display: flex; align-items: center; justify-content: space-between; height: 38px; padding: 0 14px; background: var(--paper); border-bottom: 1px solid var(--ink-faint); font: 700 .9rem var(--body); }
  .term-pane .pane-bar small { font-weight: 400; color: var(--ink-soft); }
  .term-pane .ghostty .terminal-sizes { margin: 0; padding: 0; display: block; }
  .term-pane .ghostty .terminal-stage { border: 0; border-radius: 0; margin: 0; padding: 0; overflow: hidden; }
  .term-pane .ghostty .terminal-preview { margin: 0; }
  .term-pane .ghostty .terminal-preview > figcaption, .term-pane .ghostty .terminal-size { display: none; }
/* end panes */
`;
app = app
  .replace(section("screen-02"), termScreen("screen-02", "chat", "Chipwarden · Chat", chipwardenPane()))
  .replace(section("screen-07"), termScreen("screen-07", "ps-chat", "Plugin Studio · Chat", chiperusPane()))
  .replace(section("screen-09"), "")
  .replace(section("screen-08"), cooks.map((c) => `${overview(c)}\n${termScreen(`screen-c-${slug(c.slice)}-c`, `${slug(c.slice)}-chat`, `Plugin Studio · ${c.slice} · Chat`, cookPane(c), c)}`).join("\n"))
  .replace(/\s*<div class="nest cook-sub">[\s\S]*?<\/div>\s*<\/div>/, "")
  .replace(/<span class="cook-label"><span>([A-Z]+-\d+-S\d+)<\/span>/g, (_, s) => `<span class="cook-label"><a href="#screen-c-${slug(s)}-o">${s}</a>`)
  .replace(/href="#screen-08"/g, 'href="#screen-c-stu-20-s1-o"').replace(/href="#screen-09"/g, 'href="#screen-c-stu-20-s1-c"')
  // The open cook's Overview and Chat sit under its row, as the one hand-built cook's did.
  .replace("shot.prepend(rail);", `shot.prepend(rail);
      if (shot.dataset.cook) {
        const sub = document.createElement('div');
        sub.className = 'nest cook-sub';
        sub.innerHTML = \`<div class="row" data-entry="\${shot.dataset.cook}-overview"><a href="#screen-c-\${shot.dataset.cook}-o">Overview</a></div><div class="row" data-entry="\${shot.dataset.cook}-chat"><a href="#screen-c-\${shot.dataset.cook}-c">Chat</a></div>\`;
        rail.querySelector(\`[data-entry="\${shot.dataset.cook}"]\`).after(sub);
        rail.querySelector(\`[data-entry="\${shot.dataset.shot}"]\`).classList.add('selected');
      }`)
  .replace("rail.querySelector('.selected').classList.remove('selected');\n      rail.querySelector(`[data-entry=\"${shot.dataset.shot}\"]`).classList.add('selected');",
    "rail.querySelector('.selected').classList.remove('selected');\n      rail.querySelector(`[data-entry=\"${shot.dataset.shot}\"]`)?.classList.add('selected');")
  .replace("</style>", `${paneCss}</style>`);
if (/screen-0[89]"/.test(app)) die("a link to the old cook screens");
fs.writeFileSync(path.join(here, "app.html"), app);

// The spec's per-screen prototypes show one screen each. The chat screens and the cook Overview come from here too,
// so they match the app: Chipwarden's Chat, the kitchen's Chat, and STU-20-S1's Overview and Chat.
COLS = 208;
ROWS = 58;
const stu20 = cooks.find((c) => c.slice === "STU-20-S1") ?? die("STU-20-S1");
const subsets: [string, string][] = [
  ["chipwarden-chat.html", termScreen("screen-02", "chat", "Chipwarden · Chat", chipwardenPane())],
  ["kitchen-chat.html", termScreen("screen-07", "ps-chat", "Plugin Studio · Chat", chiperusPane())],
  ["cook-overview.html", overview(stu20)],
  ["cook-chat.html", termScreen("screen-c-stu-20-s1-c", "stu-20-s1-chat", "Plugin Studio · STU-20-S1 · Chat", cookPane(stu20), stu20)],
];
for (const [name, html] of subsets) {
  const file = path.join(here, name);
  const page = fs.readFileSync(file, "utf8");
  const at = /<section class="subset"[\s\S]*?\n<\/section>/;
  if (!at.test(page)) die(`${name}: its screen`);
  const body = html.replace('<section class="play-pen-window dp-shot"', '<section class="subset"');
  fs.writeFileSync(file, page.replace(at, () => body).replace(/\/\* Play Pen panes \*\/[\s\S]*?\/\* end panes \*\/\n|(?=<\/style>)/, () => paneCss));
}
// The opened card draws in Sketchbook's own type, which a prototype's frame cannot fetch: its fonts go inline.
const font = (family: string, file: string) =>
  `@font-face { font-family: "${family}"; font-weight: 200 800; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(repo, "packages/design/fonts", file)).toString("base64")}) format("woff2"); }`;
const fonts = `/* Sketchbook fonts */\n${[["Bricolage Grotesque", "bricolage-grotesque.woff2"], ["Karla", "karla.woff2"], ["JetBrains Mono", "jetbrains-mono.woff2"]].map(([family, file]) => font(family!, file!)).join("\n")}\n/* end fonts */`;
const card = path.join(here, "card.html");
const cardPage = fs.readFileSync(card, "utf8");
if (!cardPage.includes("/* Sketchbook fonts */")) die("card.html: its fonts");
fs.writeFileSync(card, cardPage.replace(/\/\* Sketchbook fonts \*\/[\s\S]*?\/\* end fonts \*\//, () => fonts));
fs.rmSync(screens, { recursive: true });
