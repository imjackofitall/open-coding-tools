import { terminalRoles, type TerminalRole } from "./terminal.ts";

export type Cell = {
  text: string; width: number; fg: string; bg: string;
  bold: boolean; italic: boolean; underline: boolean; link: string;
};
export type ScreenStyle = Partial<Pick<Cell, "bold" | "italic" | "underline" | "link">> & {
  fg?: TerminalRole; bg?: TerminalRole;
};

export type ChipSlot = {
  state: "working" | "idle";
  row: number; column: number; cols: number; rows: number;
};

const CHIP_OSC = "\x1b]777;chip;";

export function withChip(source: string, { state, row, column, cols, rows }: ChipSlot): string {
  return `${CHIP_OSC}${state};${row};${column};${cols};${rows}\x07${source}`;
}

export function readTerminalScreen(source: string, cols: number, rows: number): { cells: Cell[][]; chip: ChipSlot | null } {
  if (!source.startsWith(CHIP_OSC)) return { cells: parseScreen(source, cols, rows), chip: null };
  const header = /^(working|idle);([1-9]\d*);([1-9]\d*);([1-9]\d*);([1-9]\d*)\x07/.exec(source.slice(CHIP_OSC.length));
  if (!header) throw new Error("Invalid Chip placement record");
  const [, state, y, x, width, height] = header;
  const row = Number(y), column = Number(x), chipCols = Number(width), chipRows = Number(height);
  if (column + chipCols - 1 > cols || row + chipRows - 1 > rows) throw new Error("Chip placement exceeds the screen");
  return {
    cells: parseScreen(source.slice(CHIP_OSC.length + header[0].length), cols, rows),
    chip: { state: state === "working" ? "working" : "idle", row, column, cols: chipCols, rows: chipRows },
  };
}

export const MAX_SCREEN_BYTES = 1024 * 1024;
const MAX_COLS = 320;
const MAX_ROWS = 120;
const roles = terminalRoles();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const control = /[\x00-\x1f\x7f-\x9f]/;
const sequences = /\x1b\[([0-9;:]*)m|\x1b\]8;[^\x00-\x1f\x7f-\x9f;]*;([^\x00-\x1f\x7f-\x9f]*)(?:\x07|\x1b\\)|[\x00-\x1f\x7f-\x9f]/g;

// Non-emoji wide and fullwidth bases from Unicode East_Asian_Width; ambiguous bases are narrow.
const wide = new RegExp(String.raw`[
  \u1100-\u115f\u2329-\u232a\u2630-\u2637\u268a-\u268f\u2e80-\u2e99\u2e9b-\u2ef3\u2f00-\u2fd5\u2ff0-\u3029
  \u3030-\u303e\u3041-\u3096\u309b-\u30ff\u3105-\u312f\u3131-\u318e\u3190-\u31e5\u31ef-\u321e\u3220-\u3247
  \u3250-\ua48c\ua490-\ua4c6\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe52\ufe54-\ufe66
  \ufe68-\ufe6b\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{16fe3}\u{16ff2}-\u{16ff6}\u{17000}-\u{18cd5}\u{18cff}-\u{18d1e}\u{18d80}-\u{18df2}
  \u{1aff0}-\u{1aff3}\u{1aff5}-\u{1affb}\u{1affd}-\u{1affe}\u{1b000}-\u{1b122}\u{1b132}\u{1b150}-\u{1b152}\u{1b155}\u{1b164}-\u{1b167}
  \u{1b170}-\u{1b2fb}\u{1d300}-\u{1d356}\u{1d360}-\u{1d376}\u{1f200}\u{1f202}\u{1f210}-\u{1f219}\u{1f21b}-\u{1f22e}\u{1f230}-\u{1f231}
  \u{1f237}\u{1f23b}\u{1f240}-\u{1f248}\u{1f260}-\u{1f265}\u{20000}-\u{2fffd}\u{30000}-\u{3fffd}
]`.replace(/\s/g, ""), "u");

function widthOf(text: string): number {
  if (text.length === 1 && text.charCodeAt(0) < 127) return 1;
  const base = /[^\p{M}\p{Cf}\u1160-\u11ff\ud7b0-\ud7ff]/u.exec(text)?.[0];
  if (!base) return 0;
  if (wide.test(base) || /^\p{RGI_Emoji}$/v.test(text)) return 2;
  if (!text.includes("\ufe0e") && /^(?!\p{Regional_Indicator})\p{Emoji_Presentation}$/u.test(base)) return 2;
  return 1;
}

function dimensions(cols: number, rows: number) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > MAX_COLS || rows < 1 || rows > MAX_ROWS) {
    throw new Error(`Screen dimensions must be 1–${MAX_COLS} columns by 1–${MAX_ROWS} rows`);
  }
}

function rgb(r: number, g: number, b: number): string {
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

function roleColour(role: TerminalRole): string {
  const [r, g, b] = roles[role].split(";");
  return rgb(Number(r), Number(g), Number(b));
}

type Pen = Omit<Cell, "text" | "width"> & { reverse: boolean };
const defaults: Pen = {
  fg: roleColour("QUIET"), bg: roleColour("CANVAS"), bold: false, italic: false,
  underline: false, link: "", reverse: false,
};

function cell(text: string, width: number, pen: Pen): Cell {
  const { fg, bg, bold, italic, underline, link, reverse } = pen;
  return { text, width, fg: reverse ? bg : fg, bg: reverse ? fg : bg, bold, italic, underline, link };
}

function pad(row: Cell[], width: number, cols: number) {
  for (; width < cols; width++) row.push(cell(" ", 1, defaults));
}

function textCells(text: string, cols: number, penAt: (index: number) => Pen) {
  const row: Cell[] = [];
  let width = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const count = widthOf(segment);
    if (count === 0) continue;
    width += count;
    if (width > cols) throw new Error(`Text exceeds ${cols} columns`);
    row.push(cell(segment, count, penAt(index)));
  }
  return { row, width };
}

const ansi16 = [
  "#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd", "#e5e5e5",
  "#7f7f7f", "#ff0000", "#00ff00", "#ffff00", "#5c5cff", "#ff00ff", "#00ffff", "#ffffff",
];
const colourLevels = [0, 95, 135, 175, 215, 255];

function indexedColour(index: number): string {
  if (index < 16) return ansi16[index];
  if (index >= 232) {
    const grey = 8 + (index - 232) * 10;
    return rgb(grey, grey, grey);
  }
  const cube = index - 16;
  return rgb(colourLevels[Math.floor(cube / 36)], colourLevels[Math.floor(cube / 6) % 6], colourLevels[cube % 6]);
}

function sgr(pen: Pen, parameters: string): Pen {
  let next = { ...pen };
  const parts = parameters.split(";");
  for (let i = 0; i < parts.length; i++) {
    const [head, ...sub] = parts[i].split(":");
    const code = Number(head);
    if (!sub.length && code >= 30 && code <= 37) next.fg = ansi16[code - 30];
    else if (!sub.length && code >= 40 && code <= 47) next.bg = ansi16[code - 40];
    else if (!sub.length && code >= 90 && code <= 97) next.fg = ansi16[code - 90 + 8];
    else if (!sub.length && code >= 100 && code <= 107) next.bg = ansi16[code - 100 + 8];
    else if (code === 38 || code === 48) {
      const colon = sub.length > 0;
      const mode = colon ? sub.shift() : parts[++i];
      const count = mode === "2" ? 3 : mode === "5" ? 1 : 0;
      if (mode === "2" && sub.length === 4 && (sub[0] === "" || sub[0] === "0")) sub.shift();
      const values = colon ? sub : parts.slice(i + 1, i + count + 1);
      if (!colon) i += count;
      if (!count || values.length !== count || values.some((value) => !/^\d+$/.test(value) || Number(value) > 255)) {
        throw new Error(`Invalid SGR colour: ${parameters}`);
      }
      const [r, g, b] = values.map(Number);
      const colour = mode === "2" ? rgb(r, g, b) : indexedColour(r);
      if (code === 38) next.fg = colour;
      else next.bg = colour;
    } else if (code === 4 && sub.length === 1 && /^[01]$/.test(sub[0])) next.underline = sub[0] === "1";
    else {
      if (sub.length) throw new Error(`Unsupported SGR: ${parts[i]}`);
      switch (code) {
        case 0: next = { ...defaults, link: next.link }; break;
        case 1: next.bold = true; break;
        case 3: next.italic = true; break;
        case 4: next.underline = true; break;
        case 7: next.reverse = true; break;
        case 22: next.bold = false; break;
        case 23: next.italic = false; break;
        case 24: next.underline = false; break;
        case 27: next.reverse = false; break;
        case 39: next.fg = defaults.fg; break;
        case 49: next.bg = defaults.bg; break;
        default: throw new Error(`Unsupported SGR: ${parts[i]}`);
      }
    }
  }
  return next;
}

/** Reads fixed rows, not a stream of cursor movements. Short rows are padded with default cells. */
export function parseScreen(source: string, cols: number, rows: number): Cell[][] {
  dimensions(cols, rows);
  if (Buffer.byteLength(source) > MAX_SCREEN_BYTES) throw new Error(`Screen exceeds ${MAX_SCREEN_BYTES} bytes`);
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > rows) throw new Error(`Screen exceeds ${rows} rows`);
  const cells: Cell[][] = [];
  let pen = defaults;
  for (const line of lines) {
    let text = "";
    let start = 0;
    const runs: { index: number; pen: Pen }[] = [];
    for (const token of line.matchAll(sequences)) {
      if (token.index > start) {
        runs.push({ index: text.length, pen });
        text += line.slice(start, token.index);
      }
      if (token[1] !== undefined) pen = sgr(pen, token[1]);
      else if (token[2] !== undefined) pen = { ...pen, link: token[2] };
      else throw new Error(`Unsupported control sequence in screen row ${cells.length + 1}`);
      start = token.index + token[0].length;
    }
    runs.push({ index: text.length, pen });
    text += line.slice(start);
    let run = 0;
    const { row, width } = textCells(text, cols, (index) => {
      while (runs[run + 1] && runs[run + 1].index <= index) run++;
      return runs[run].pen;
    });
    pad(row, width, cols);
    cells.push(row);
  }
  while (cells.length < rows) {
    const row: Cell[] = [];
    pad(row, 0, cols);
    cells.push(row);
  }
  return cells;
}

function ansiColour(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `${value >> 16};${(value >> 8) & 255};${value & 255}`;
}

/** Emits only text, SGR and OSC 8, and leaves no active styling or hyperlink. */
export function encodeScreen(cells: readonly (readonly Cell[])[]): string {
  let output = "";
  let previous: Cell | undefined;
  for (let y = 0; y < cells.length; y++) {
    if (y) output += "\n";
    for (const cell of cells[y]) {
      let params = previous ? "" : ";0";
      if ((previous?.bold ?? false) !== cell.bold) params += cell.bold ? ";1" : ";22";
      if ((previous?.italic ?? false) !== cell.italic) params += cell.italic ? ";3" : ";23";
      if ((previous?.underline ?? false) !== cell.underline) params += cell.underline ? ";4" : ";24";
      if (previous?.fg !== cell.fg) params += `;38;2;${ansiColour(cell.fg)}`;
      if (previous?.bg !== cell.bg) params += `;48;2;${ansiColour(cell.bg)}`;
      if (params) output += `\x1b[${params.slice(1)}m`;
      if ((previous?.link ?? "") !== cell.link) output += `\x1b]8;;${cell.link}\x1b\\`;
      output += cell.text;
      previous = cell;
    }
  }
  if (previous?.link) output += "\x1b]8;;\x1b\\";
  if (previous) output += "\x1b[0m";
  return `${output}\n`;
}

/** Builds a screen with zero-based coordinates; a write replaces any wide cell it overlaps. */
export function createScreen(cols: number, rows: number) {
  const cells = parseScreen("", cols, rows);
  function put(y: number, x: number, text: string, style: ScreenStyle = {}) {
    if (!Number.isInteger(x) || x < 0 || x >= cols || !Number.isInteger(y) || y < 0 || y >= rows) {
      throw new Error("Screen write starts outside the screen");
    }
    if (control.test(text) || control.test(style.link ?? "")) throw new Error("Screen writes cannot contain control characters");
    const pen: Pen = {
      fg: style.fg ? roleColour(style.fg) : defaults.fg,
      bg: style.bg ? roleColour(style.bg) : defaults.bg,
      bold: style.bold ?? false, italic: style.italic ?? false, underline: style.underline ?? false,
      link: style.link ?? "", reverse: false,
    };
    const { row: insert, width } = textCells(text, cols - x, () => pen);
    if (!width) return;
    const row = cells[y];
    let start = 0;
    let left = 0;
    while (left + row[start].width <= x) left += row[start++].width;
    let end = start;
    let right = left;
    while (right < x + width) right += row[end++].width;
    if (left < x) insert.unshift(cell(" ", 1, defaults));
    if (right > x + width) insert.push(cell(" ", 1, defaults));
    row.splice(start, end - start, ...insert);
  }
  return { cells, put };
}
