// From the repository root, build the native binary then run `bun specifications/chipolata/prototypes/build-replies.ts`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { captureScreens, replyFixture, replyScenes } from "../../../chipolata/capture-screen.ts";
import { createScreen, readTerminalScreen, type Cell, type ScreenStyle as Style } from "../../../packages/design/kit/terminal-screen.ts";
import { terminalRoles, type TerminalRole } from "../../../packages/design/kit/terminal.ts";
import { designScreen } from "./header.ts";

type Span = { text: string } & Style;
type Line = Span[];

const span = (text: string, style?: Style): Span => ({ text, ...style });
const length = (line: Line) => line.reduce((n, bit) => n + bit.text.length, 0);
const space = span(" ");
const edge = (text: string) => span(text, { fg: "EDGE" });
const quiet = (text: string) => span(text, { fg: "QUIET" });

function wrap(words: Line[], width: number, lead: Line = [], next: Line = []): Line[] {
  const lines: Line[] = [];
  let line = lead.slice();
  let used = length(line);
  let empty = true;
  const newline = () => {
    lines.push(line);
    line = next.slice();
    used = length(line);
    empty = true;
  };
  for (const word of words) {
    const size = length(word);
    if (!empty && used + 1 + size > width) newline();
    if (!empty) {
      const previous = line.at(-1);
      line.push(previous?.link && previous.link === word[0]?.link ? { ...previous, text: " " } : space);
      used++;
    }
    for (const bit of word) {
      let text = bit.text;
      const bareUrl = /^https?:\/\//.test(text);
      while (used + text.length > width) {
        const room = width - used;
        const slash = bareUrl ? text.lastIndexOf("/", room - 1) + 1 : 0;
        const take = slash || room;
        line.push({ ...bit, text: text.slice(0, take) });
        text = text.slice(take);
        newline();
      }
      line.push({ ...bit, text });
      used += text.length;
    }
    empty = false;
  }
  lines.push(line);
  return lines;
}

const markup = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|[^*[`]+|./g;
function prose(text: string, base?: Style): Line[] {
  const words: Line[] = [];
  let word: Line = [];
  for (const [raw, label, link, bold, italic, code] of text.matchAll(markup)) {
    const style: Style = { ...base, ...(
      label ? { fg: "SKY", link, underline: true } :
      bold ? { bold: true } : italic ? { italic: true } : code ? { fg: "PINK" } : {}
    ) };
    const value = label ?? bold ?? italic ?? code ?? raw;
    for (const part of code ? [code] : value.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s/.test(part)) {
        if (word.length) words.push(word);
        word = [];
      } else word.push(span(part, style));
    }
  }
  if (word.length) words.push(word);
  return words;
}

function panel(line: Line, width: number): Line {
  return [space, ...line.map((bit): Span => ({ ...bit, fg: bit.fg ?? "TEXT", bg: "CANVAS" })),
    span(" ".repeat(width - 2 - length(line)), { bg: "CANVAS" }), space];
}

function codePanel(source: string, width: number): Line[] {
  const [fence, command] = source.split("\n");
  const language = fence.slice(3);
  // Only shell is highlighted; a text block is shown as written, in the panel's plain ink.
  const shell = language === "sh";
  const tokens = [...command.matchAll(/'[^']*'|\S+/g)].map(([token], i) => [span(token, shell ? {
    fg: i === 0 ? "KEYWORD" : token.startsWith("--") ? "BRACKET" : token.startsWith("'") ? "STRING" : "CODE_INK",
  } : {})]);
  const lines = wrap(tokens, width - 3, [space], [quiet(" ↪ ")]);
  const labelStart = width - 3 - language.length;
  const gap = labelStart - length(lines[0]);
  if (gap >= 2) lines[0].push(span(" ".repeat(gap)), quiet(language));
  else lines.unshift([span(" ".repeat(labelStart)), quiet(language)]);
  return lines.map((line) => panel(line, width));
}

function tablePanel(source: string, width: number): Line[] {
  const [header, , ...values] = source.split("\n").map((row) => row.split("|").slice(1, -1).map((cell) => cell.trim()));
  const left = Math.max(header[0].length, ...values.map(([a]) => a.length));
  const right = Math.min(width - left - 8, Math.max(header[1].length, ...values.map(([, b]) => b.length)));
  const tableRow = (a: string, b: Line, bold = false): Line => [space, span(a.padEnd(left), { bold }), space,
    edge("│"), space, ...b, span(" ".repeat(right - length(b))), space];
  const rule = [edge("─".repeat(left + 2) + "┼" + "─".repeat(width - left - 5))];
  return [tableRow(header[0], [span(header[1], { bold: true })], true), rule,
    ...values.flatMap(([a, b]) => wrap(prose(b), right).map((line, i) => tableRow(i ? "" : a, line)))]
    .map((line) => panel(line, width));
}

function reply(source: string, width: number): Line[] {
  return source.trimEnd().split("\n\n").flatMap((block, i) => [
    ...(i ? [[]] : []),
    ...(block.startsWith("```") ? codePanel(block, width) :
      block.startsWith("|") ? tablePanel(block, width) :
      block.split("\n").flatMap((text) => {
        if (text.startsWith("# ")) return wrap(prose(text.slice(2), { bold: true }), width);
        if (text.startsWith("> ")) return wrap(prose(text.slice(2), { fg: "QUIET" }), width, [edge("▏"), space], [edge("▏"), space]);
        const item = /^(-|\d+\.) (.*)$/.exec(text);
        if (!item) return wrap(prose(text), width);
        const marker = item[1] === "-" ? "• " : `${item[1]} `;
        return wrap(prose(item[2]), width, [span(marker)], [span(" ".repeat(marker.length))]);
      })),
  ]);
}

function proposal(captured: Cell[][], cols: number, fixture: ReturnType<typeof replyFixture>): Cell[][] {
  const label = (row: Cell[]) => row.map((cell) => cell.text).join("").trim();
  const her = captured.findIndex((row) => label(row) === "Chiperus");
  if (her < 0) throw new Error("Captured transcript has no reply");
  const canvas = captured[her][0].bg;
  let top = her;
  let end = her + 1;
  while (top > 0 && captured[top - 1][0].bg === canvas) top--;
  while (end < captured.length && captured[end][0].bg === canvas) end++;
  const layout = createScreen(cols, end - top);
  const width = cols < 60 ? cols - 2 : Math.floor(cols * .72);
  const sent = fixture.prompt ? wrap(fixture.prompt.split(/\s+/).map((word) => [span(word)]), width - 2) : [];
  const sentInner = Math.max(0, ...sent.map(length));
  const replyLines = reply(fixture.reply, width - 2);
  let activity: Cell[][] = [];
  if (fixture.review) {
    const read = captured.findIndex((row, i) => i >= top && i < her && label(row).startsWith("Read "));
    if (read < 0) throw new Error("Captured transcript has no file read before the reply");
    activity = captured.slice(read, her);
  }
  const inner = fixture.streaming || cols < 60 ? width - 2 : Math.max(...replyLines.map(length));
  let row = end - top - (sent.length + activity.length + replyLines.length + (sent.length ? 3 : 1));
  if (row < 0) throw new Error(`Reply fixture does not fit in ${cols}×${captured.length}.`);
  const write = (line: Line, x: number, fill: Style) => {
    for (const { text, ...style } of line) {
      layout.put(row, x, text, { ...fill, ...style });
      x += text.length;
    }
  };
  const sentLeft = cols - sentInner - (cols < 60 ? 3 : 5);
  if (sent.length) {
    layout.put(row++, sentLeft + 1, "You", { fg: "SKY", bold: true });
    for (const line of sent) {
      write([space, ...line, span(" ".repeat(sentInner - length(line) + 1))], sentLeft, { fg: "ON_ACCENT", bg: "SKY" });
      row++;
    }
    row++;
  }
  for (const line of activity) layout.cells[row++] = line;
  layout.put(row++, 1, "Chiperus", { fg: "TEXT", bold: true });
  for (const line of replyLines) {
    write([space, ...line, span(" ".repeat(inner - length(line) + 1))], 1, { fg: "TEXT", bg: "RAISED" });
    row++;
  }
  return [...captured.slice(0, top), ...layout.cells, ...captured.slice(end)];
}

const roles = terminalRoles();
const luminance = (role: TerminalRole) => roles[role].split(";").reduce((sum, value, i) => {
  const c = Number(value) / 255;
  return sum + [0.2126, 0.7152, 0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
}, 0);
for (const [fill, inks] of [
  ["RAISED", ["TEXT", "QUIET", "SKY", "PINK"]],
  ["CANVAS", ["TEXT", "SKY", "QUIET", "CODE_INK", "KEYWORD", "BRACKET", "STRING"]],
  ["SKY", ["ON_ACCENT"]],
] as const) {
  for (const ink of inks) {
    const a = luminance(ink), b = luminance(fill);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    if (ratio < 4.5) throw new Error(`${ink} on ${fill}: ${ratio.toFixed(2)}:1 is below 4.5:1`);
    console.log(`${ink} on ${fill}: ${ratio.toFixed(2)}:1`);
  }
}

const binary = process.argv[2] ?? fileURLToPath(new URL("../../../chipolata/native/target/debug/chipolata", import.meta.url));
await captureScreens(binary, replyScenes, (name, cols, rows, source) => {
  const scenario = replyScenes.find((scene) => name.startsWith(`${scene}-`))!;
  const { cells, chip } = readTerminalScreen(source, cols, rows);
  if (!chip) throw new Error(`${name}: Ghostty capture has no Chip placement`);
  writeFileSync(new URL(`${name}.ansi`, import.meta.url), designScreen(name,
    proposal(cells, cols, replyFixture(scenario)), chip, { role: "Executive chef", model: "gpt-6.2-sol" },
  ));
});
