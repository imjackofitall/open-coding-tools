import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

assert.ok(process.platform === "darwin" && process.arch === "arm64", "The Chipolata PTY fixtures need Apple Silicon macOS");
const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, ".scratch/test/chipolata-visual");
mkdirSync(out, { recursive: true });
const archive = join(out, "xterm-6.0.0.tgz");
const digest = "TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==";
function checkXterm(bytes: Uint8Array) {
  assert.equal(createHash("sha512").update(bytes).digest("base64"), digest, "The xterm archive does not match its pinned checksum");
}
if (!existsSync(archive)) {
  const response = await fetch("https://registry.npmjs.org/@xterm/xterm/-/xterm-6.0.0.tgz", { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Could not fetch pinned xterm (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  checkXterm(bytes);
  writeFileSync(archive, bytes);
} else {
  checkXterm(readFileSync(archive));
}
function asset(path: string) {
  const entry = spawnSync("/usr/bin/tar", ["-xOf", archive, `package/${path}`], { encoding: "utf8", timeout: 2_000 });
  if (entry.status !== 0) throw entry.error ?? new Error(entry.stderr);
  return entry.stdout;
}

const test = spawnSync(process.execPath, ["--config=/dev/null", "--no-env-file", "--no-install", "test", "chipolata/cli.test.ts"], {
  cwd: root, env: { ...process.env, CHIPOLATA_VISUAL_DIR: out }, stdio: "inherit", timeout: 15_000,
});
if (test.status !== 0) throw test.error ?? new Error("The terminal scenarios did not pass");

const frames = {
  startup: ["Chipolata", "Ponytail · Full", "Connect ChatGPT", "Ready"],
  "signed-in": ["Codex connected", "Type a task for this workspace.", "Ready", "Context: pending"],
  "saved-sign-in": ["ChatGPT sign-in saved", "Ponytail · Full", "Ready"],
  rules: ["Loaded AGENTS.md for this workspace.", "Chipolata is here.", "Ready"],
  "rule-guard": ["◆ Rule guard", "AGENTS.md · Edit blocked", "↻ Retrying once", "No files changed.", "Ready"],
  ponytail: ["◆ Ponytail · Full", "No passing check", "↻ Retrying once", "Verification: not run.", "Ready"],
  "typescript-lint": ["Saved count.ts.", "◆ TypeScript", "count.ts:1:21 · syntax", "Ready"],
  working: ["You", "Create an HTML page", "Herding semicolons…", "Working", "Ctrl+C to cancel"],
  reply: ["Create an HTML page", "Saved index.html.", "Chipolata", "Page saved.", '<html lang="en">', "Context: 33"],
  diff: ["- <h1>Chipolata says hello</h1>", "+ <h1>Hello from Chipolata</h1>"],
  scrollback: ["early-line", "wrapped-end", "▎"],
  "check-card": ["◆ Verification", "Check preview exited 2.", "First diagnostic", "/log to open", "Ready"],
  "resized-prompt": ["NIMBUS", "obsidian chimney", "Ready"],
  "manual-sign-in": ["Browser didn’t open", "https://auth.openai.com/authorize", "Needs you", "Ctrl+C to cancel"],
};
const js = asset("lib/xterm.js"), css = asset("css/xterm.css");
const browser = await chromium.launch();
function luminance(rgb: number) {
  const channel = (shift: number) => {
    const value = ((rgb >> shift) & 255) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 720 }, reducedMotion: "reduce" });
  for (const [name, labels] of Object.entries(frames)) {
    const frame = JSON.parse(readFileSync(join(out, `${name}.json`), "utf8"));
    await page.setContent('<!doctype html><meta charset="utf-8"><title>Chipolata visual check</title><div id="terminal"></div>');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: js });
    const { grid, prompt, codePaint, guard, mascotRows }: {
      grid: string; prompt?: { column: number; ink: number; fill: number; shadow: number }; codePaint: number[]; mascotRows: number[];
      guard?: { column: number; ink: number; fill: number; bold: boolean; shadow: boolean };
    } = await page.evaluate(String.raw`(async ({ columns, rows, ansi, resize }) => {
      const term = new Terminal({ cols: columns, rows, fontFamily: 'Menlo, monospace', fontSize: 18, lineHeight: 1.1,
        cursorBlink: false, theme: { background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc' } });
      term.open(document.querySelector('#terminal'));
      if (resize) {
        await new Promise(resolve => term.write(ansi.slice(0, resize.offset), resolve));
        term.resize(resize.columns, resize.rows);
      }
      await new Promise(resolve => term.write(ansi.slice(resize?.offset ?? 0), resolve));
      const buffer = term.buffer.active;
      const visible = Array.from({ length: rows }, (_, row) => buffer.getLine(buffer.viewportY + row));
      const text = visible.map(line => line.translateToString(true));
      const mascotRows = visible.flatMap((line, row) => {
        for (let col = columns - 13; col < columns; col++) {
          const cell = line.getCell(col);
          if (cell?.isFgRGB() && [0xa6b0ba, 0xfbd1a2].includes(cell.getFgColor()) ||
              cell?.isBgRGB() && [0xa6b0ba, 0xfbd1a2].includes(cell.getBgColor())) return [row];
        }
        return [];
      });
      const row = text.findIndex(line => line.includes('Create an HTML page'));
      let prompt;
      if (row >= 0) {
        const column = text[row].indexOf('Create an HTML page');
        const cell = visible[row].getCell(column);
        const shade = visible[row + 1]?.getCell(column);
        if (cell.isFgRGB() && cell.isBgRGB() && shade?.getChars() === '▀' && shade.isFgRGB())
          prompt = { column, ink: cell.getFgColor(), fill: cell.getBgColor(), shadow: shade.getFgColor() };
      }
      const codePaint = ['│ <html lang=', '- <h1>Chipolata says hello', '+ <h1>Hello from Chipolata'].flatMap((marker, i) => {
        const row = text.findIndex(line => line.includes(marker));
        if (row < 0) return [];
        const column = text[row].indexOf(marker);
        return (i === 0 ? [2, 3, 8, 13] : [0, 3]).map(offset => visible[row].getCell(column + offset).getFgColor());
      });
      const guardTitle = /AGENTS\.md · Edit blocked|No passing check|count\.ts:1:21 · syntax/;
      const guardRow = text.findIndex(line => guardTitle.test(line));
      let guard;
      if (guardRow >= 0) {
        const column = text[guardRow].search(guardTitle);
        const cell = visible[guardRow].getCell(column);
        if (cell.isFgRGB() && cell.isBgRGB()) guard = {
          column, ink: cell.getFgColor(), fill: cell.getBgColor(), bold: Boolean(cell.isBold()),
          shadow: visible[guardRow + 2]?.getCell(column).getChars() === '▀',
        };
      }
      return { grid: text.join('\n'), prompt, guard, codePaint, mascotRows };
    })(${JSON.stringify(frame)})`);
    for (const label of labels) assert.ok(grid.includes(label), `${name}: not visible: ${label}\n${grid}`);
    if (name === "working" || name === "reply") {
      const status = grid.split("\n").findIndex(line => /[▸●] (Working|Ready)/.test(line));
      assert.deepEqual(mascotRows, [status, status + 1], "Chipolata starts on the status line and stays out of the transcript");
    }
    if (name === "rule-guard" || name === "ponytail" || name === "typescript-lint") {
      assert.ok(guard?.bold && guard.column < frame.columns / 2 && guard.shadow, "Rule notices must read as a left-aligned card");
      assert.ok((luminance(guard.fill) + 0.05) / (luminance(guard.ink) + 0.05) >= 4.5, "Rule card text must meet AA contrast");
      assert.doesNotMatch(grid, /rule-protected-policy/);
    }
    if (name === "ponytail") assert.doesNotMatch(grid, /Verification: passed/i);
    if (name === "signed-in" || name === "working") {
      assert.doesNotMatch(grid, /Opening your browser|Open ChatGPT sign-in|Continue in your browser|auth\.openai\.com/,
        `${name}: the browser handoff should no longer be visible`);
    }
    if (name === "working") assert.doesNotMatch(grid, /Codex connected/, "The task should replace the welcome card");
    if (name === "working") {
      const lines = grid.split("\n");
      const task = lines.findIndex(line => line.includes("Create an HTML page"));
      const rail = lines.findLastIndex(line => line.trimStart().startsWith("───"));
      const status = lines.findIndex(line => line.includes("▸ Working"));
      const progress = lines.findIndex(line => line.includes("Herding semicolons…"));
      assert.ok(rail > task && rail - task <= 5, "A new task should sit above the composer, not at the top");
      assert.ok(status > rail && progress > rail, "Activity and progress belong beneath the composer");
      assert.equal(lines[rail - 1]?.trim(), "", "The busy composer stays empty");
      assert.ok(prompt && prompt.column > frame.columns / 2, "The prompt should be a right-aligned bubble with a shadow");
      assert.ok((luminance(prompt.fill) + 0.05) / (luminance(prompt.ink) + 0.05) >= 4.5, "Prompt text must meet AA contrast");
      assert.ok(luminance(prompt.shadow) < luminance(0x1e1e2e), "The offset must be darker than the terminal canvas");
      assert.doesNotMatch(grid, /(?:^|\n)\s*>/u);
    }
    if (name === "manual-sign-in") {
      const lines = grid.split("\n");
      const rail = lines.findLastIndex(line => line.trimStart().startsWith("───"));
      assert.ok(lines.findIndex(line => line.includes("Needs you")) > rail, "The browser handoff state belongs in the footer");
      assert.doesNotMatch(grid, /↗ Signing in/);
    }
    if (name === "reply") {
      assert.match(grid, /\n Chipolata\n/);
      assert.doesNotMatch(grid, /```|## Page saved|`index\.html`/);
      assert.deepEqual(codePaint, [0x36f9f6, 0x72f1b8, 0xfede5d, 0xff8b39]);
    }
    if (name === "diff") assert.deepEqual(codePaint, [0xfe4450, 0xfe4450, 0x09f7a0, 0x09f7a0]);
    if (name === "scrollback") assert.doesNotMatch(grid, /final-line/, "Page Up must show older rows without leaving the latest output behind");
    if (name === "resized-prompt") {
      const visible = grid.replace(/[▌▀]/g, " ").replace(/\s+/g, " ");
      assert.ok(visible.includes("NIMBUS saffron quokka acacia basalt driftwood plum indigo river valley paper kangaroo obsidian chimney"),
        `The resized prompt lost text:\n${grid}`);
    }
    await page.locator(".xterm-screen").screenshot({ path: join(out, `${name}.png`), animations: "disabled", timeout: 3_000 });
    console.log(`Captured .scratch/test/chipolata-visual/${name}.png`);
    await page.goto("about:blank");
  }
} finally {
  await browser.close();
}
