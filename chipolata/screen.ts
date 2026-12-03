import type { SketchbookTerminalPalette } from "../packages/design/kit/terminal.ts";

declare const Bun: { stringWidth(text: string): number };

export type Activity = "Ready" | "Editing" | "Running";
const marks = { Ready: "●", Editing: "✎", Running: "▸" };
const marked = (activity: Activity) => `${marks[activity]} ${activity}`;

export function statusLines(activity: Activity, access: string, columns: number, icons = false) {
  const lines = [icons ? marked(activity) : activity];
  const gap = icons ? "  " : " | ";
  for (const part of [icons ? `◇ ${access}` : access, "Context: no model", `${icons ? "∑ " : ""}Tokens: 0`]) {
    const prev = lines.at(-1)!;
    if (Bun.stringWidth(prev + gap + part) > columns) lines.push(part);
    else lines[lines.length - 1] = prev + gap + part;
  }
  return lines;
}

const at = (row: number, column = 1) => `\x1b[${row};${column}H`;
const save = "\x1b7", restore = "\x1b8", reset = "\x1b[0m", clearRow = "\x1b[2K";
const bodyTop = 3;
const clip = (text: string, width: number) => inputWindow(text, 0, Math.max(1, width)).text;
const graphemes = new Intl.Segmenter();

function inputWindow(line: string, cursor: number, width: number) {
  const limit = Math.max(1, width);
  const start = Math.max(0, cursor - limit * 4);
  const left = [...graphemes.segment(line.slice(start, cursor))];
  let begin = left.length, column = 0;
  while (begin > 0) {
    const cells = Bun.stringWidth(left[begin - 1]!.segment);
    if (column + cells >= limit) break;
    column += cells;
    begin--;
  }
  let tail = "", cells = column;
  for (const { segment } of graphemes.segment(line.slice(cursor, cursor + limit * 4))) {
    cells += Bun.stringWidth(segment);
    if (cells > limit) break;
    tail += segment;
  }
  return { column, text: line.slice(start + (left[begin]?.index ?? cursor - start), cursor) + tail };
}

export function terminalScreen(out: { columns: number; rows: number; write(text: string): unknown }, colours: SketchbookTerminalPalette,
  { title, path, access, mascot }: { title: string; path: string; access: string; mascot: string }) {
  const paint = (colour: string, bold = false) => `\x1b[${bold ? 1 : 0};38;2;${colour};48;2;${colours.paper}m`;
  const paper = paint(colours.ink);
  let width = 0, height = 0, bottom = 0, cursor = "", last = "", menuKey = "", outputFocused = true;
  let shown: Activity | undefined;
  let transcript = "", historyEnd: number | undefined;

  function replay() {
    const lines = transcript.split("\n");
    const end = historyEnd ?? lines.length;
    const rows = bottom - bodyTop + 1;
    out.write(`${at(bodyTop)}\x1b[${rows}M${lines.slice(Math.max(0, end - rows), end).join("\n")}`);
  }

  function resize(footerRows: number) {
    const columns = out.columns || 80, rows = out.rows || 24;
    const end = Math.max(bodyTop + 1, rows - 3 - footerRows);
    if (columns === width && rows === height && end === bottom) return;
    const hint = "/help · Tab completes · PgUp/PgDn for output";
    const space = columns - title.length - Bun.stringWidth(hint) - 5;
    const heading = `${paper}${clearRow} ${paint(colours.sky, true)}◆ ${paint(colours.strongInk, true)}${title}${space >= 1 ? `${paper}${" ".repeat(space)}${hint}` : ""}`;
    out.write(`${bottom ? "" : "\x1b[?1049h"}\x1b[r\x1b[2J${at(1)}${heading}${at(2)}${paper}${clearRow}   ${clip(path, columns - 4)}${reset}\x1b[${bodyTop};${end}r${at(bodyTop)}`);
    width = columns;
    height = rows;
    bottom = end;
    outputFocused = true;
    last = "";
    shown = undefined;
    if (transcript) replay();
    else if (width >= 32 && bottom - bodyTop >= 9) out.write(mascot);
  }

  function footer(activity: Activity) {
    const lines = statusLines(activity, access, out.columns - 2, true);
    // A collapsed pane still keeps the input and activity visible. /status reads all fields.
    return lines.length <= out.rows - 6 ? lines : [marked(activity)];
  }

  resize(footer("Ready").length);
  return {
    write(text: string) {
      if (!text) return;
      transcript += text;
      if (transcript.length > 2_000_000) {
        const start = transcript.indexOf("\n", transcript.length - 1_000_000);
        transcript = "[Earlier output omitted]\n" + transcript.slice(start < 0 ? -1_000_000 : start + 1);
        historyEnd = undefined;
        replay();
        if (!outputFocused) out.write(`${save}${cursor}`);
      } else if (historyEnd === undefined) {
        out.write(outputFocused ? text : `${restore}${text}${save}${cursor}`);
      }
    },
    page(direction: -1 | 0 | 1) {
      if (direction === 0 && historyEnd === undefined) return;
      const count = transcript.split("\n").length;
      const page = bottom - bodyTop;
      const end = direction ? Math.min(count, Math.max(page + 1, (historyEnd ?? count) + direction * page)) : count;
      if (end === (historyEnd ?? count)) return;
      historyEnd = end === count ? undefined : end;
      replay();
      if (!outputFocused) out.write(`${save}${cursor}`);
    },
    draw(activity: Activity, prompt: string, line: string, index: number, suggestions: readonly (readonly [string, string, string])[]) {
      const menu = suggestions.slice(0, Math.max(0, Math.min(3, out.rows - 10)));
      const key = menu.map(([name]) => name).join(" ");
      const repaint = shown !== activity || menuKey !== key || width !== out.columns || height !== out.rows;
      const lines = repaint ? footer(activity) : [];
      if (repaint) resize(lines.length + menu.length);
      if (height < 6) return;
      const prefix = width > prompt.length + 2 ? prompt : "> ";
      const view = inputWindow(line, index, width - prefix.length - 1);
      const input = `${prefix}${view.text}`;
      const composer = bottom + menu.length + 2;
      const next = at(composer, prefix.length + view.column + 1);
      if (!repaint && input === last && cursor === next) return;
      if (outputFocused) out.write(save);
      outputFocused = activity === "Running";
      cursor = next;
      let frame = `${at(composer)}${clearRow}${line.startsWith("/") ? paint(colours.sky, true) : paint(colours.strongInk, true)}${prefix}${view.text}${reset}`;
      if (repaint) {
        const rail = `${paint(colours.rail)}${"─".repeat(width)}${reset}`;
        const tag = activity === "Ready" ? colours.mint : activity === "Editing" ? colours.lilac : colours.sky;
        const phase = marked(activity);
        const list = menu.map(([name, , about], i) => `${at(bottom + 1 + i)}${paper}${clearRow}${i === 0 ? paint(colours.sky, true) + " › " : "   "}${name.padEnd(10)}${paper}${clip(about, width - 14)}${reset}`).join("");
        frame = `${list}${at(composer - 1)}${rail}${frame}${at(composer + 1)}${rail}` +
          lines.map((text, i) => `${at(composer + 2 + i)}${paper}${clearRow}${i === 0 ? paint(tag, true) + " " + phase + paper + text.slice(phase.length) : " " + text}${reset}`).join("");
      }
      last = input;
      shown = activity;
      menuKey = key;
      out.write(`${frame}${outputFocused ? `${restore}\x1b[?25l` : `${cursor}\x1b[?25h`}`);
    },
    close() {
      out.write(`${reset}\x1b[r\x1b[?1049l\x1b[?25h${transcript}`);
    },
  };
}
