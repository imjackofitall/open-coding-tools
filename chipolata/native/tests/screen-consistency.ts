import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readTerminalScreen, type Cell } from "../../../packages/design/kit/terminal-screen.ts";
import { terminalRoles } from "../../../packages/design/kit/terminal.ts";
import { screenStatus } from "./screen-status.ts";

export function screenSizes(display: string) {
  return [...display.matchAll(/^```terminal[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)].flatMap(([, figure]) =>
    [...figure.matchAll(/\bcols: (\d+), rows: (\d+), src: (prototypes\/[\w-]+\.ansi)\b/g)]
      .map(([, cols, rows, source]) => ({ cols: Number(cols), rows: Number(rows), source })));
}

export const standardPaneRows = 22;

export function chatBounds(cells: readonly Cell[][], canvas: string) {
  const top = cells.findIndex((row) => row.at(-1)?.bg === canvas);
  const bottom = cells.findIndex((row, i) => i > top && row.at(-1)?.bg !== canvas);
  if (top < 0 || bottom < 0) throw new Error("Cannot locate chat between the header and footer");
  const chat = cells.slice(top, bottom);
  const occupied = (row: Cell[]) => row.some((cell) => cell.text.trim() || cell.bg !== canvas);
  const first = chat.findIndex(occupied);
  if (first < 0) throw new Error("The figure has no chat content");
  const last = chat.findLastIndex(occupied);
  const occupiedRows = top + cells.length - bottom + last - first + 1;
  return { top, bottom, first, last, rows: occupiedRows > standardPaneRows ? occupiedRows + 1 : standardPaneRows };
}

const metered = {
  opening: true,
  replies: true, "reply-streaming": true, markdown: true, thinking: true, pending: true, "pending-error": true,
  working: true, "refusal-card": true, "chipolata-reply": true, "chef-tools": true, questions: true,
  activity: true, checks: true,
};
const tokens = /\b\d+(?:\.\d+)?[km]? tokens\b/;
const price = /\$\d+\.\d{2}\b/;
const usage = new RegExp(`${tokens.source} · ${price.source}`);
const context = /\bContext (?:<?\d+%|\d+(?:\.\d+)?[km]?)(?=\s|$)/;

function statusRole(row: string) {
  const usage = row.search(tokens);
  return (usage < 0 ? row : row.slice(0, usage)).trimEnd().split(/ {2,}/, 1)[0].split(" · ")[1];
}

function statusModel(row: string) {
  return row.split(" · ").find((part) => part && !part.startsWith("Context "));
}

function width(row: readonly Cell[]) {
  return row.reduce((sum, cell) => sum + cell.width, 0);
}

function checkMeterPosition({ source, cols, cells, lead }: { source: string; cols: number; cells: Cell[][]; lead: number }) {
  const stripRow = cols < 60 ? 3 : 1;
  const right = cols < 60 ? cols - 1 : cols - 22;
  for (const [offset, row] of cells.slice(lead, lead + 3).entries()) {
    const match = usage.exec(row.map((cell) => cell.text).join(""));
    if (!match) continue;
    const end = match.index + match[0].length;
    let text = 0, column = 0;
    for (const cell of row) {
      text += cell.text.length;
      column += cell.width;
      if (text >= end) break;
    }
    if (offset + 1 !== stripRow || column !== right)
      return `${source}:${lead + offset + 1}: meter ends at strip row ${offset + 1}, column ${column}; expected row ${stripRow}, column ${right}`;
    return;
  }
  return `${source}:${lead + 1}: token count and estimated cost must share one meter`;
}

function wordSplits(
  narrow: { source: string; body: string[]; cells: Cell[][]; cols: number },
  wide: { body: string[] },
  canvas: string,
) {
  const errors: string[] = [];
  const wideProse = ` ${wide.body.map((row) => row || "\n").join(" ")} `;
  for (let i = 2; i + 1 < narrow.body.length; i++) {
    const left = narrow.body[i], right = narrow.body[i + 1];
    if (!left || !right || /[│┼↪]/.test(left + right)) continue;
    // The same phrase must be visible in Wide without a space at this boundary.
    if (!(left.includes(" ") || right.includes(" ")) || !wideProse.includes(` ${left}${right} `)) continue;
    const row = narrow.cells[i];
    const start = row.findIndex((cell) => Boolean(cell.text.trim()));
    const end = row.findLastIndex((cell) => Boolean(cell.text.trim()));
    const next = narrow.cells[i + 1];
    const nextStart = next.findIndex((cell) => Boolean(cell.text.trim()));
    let suffix = end, prefix = nextStart;
    while (suffix > start && row[suffix - 1].text.trim()) suffix--;
    while (prefix < next.length && next[prefix].text.trim()) prefix++;
    const fragments = [...row.slice(suffix, end + 1), ...next.slice(nextStart, prefix)];
    const token = fragments.map((cell) => cell.text).join("");
    if (row[end].text === "/" && /^https?:\/\//.test(row[end].link || token)) continue;
    const fill = row[start].bg;
    let room = narrow.cols - width(row.slice(0, start)) - 2;
    if (fill !== canvas) {
      // A bubble can have a deeper right gutter than the full-width transcript.
      const edge = row.findIndex((cell, column) => column > end && cell.bg !== fill);
      if (edge !== -1) room = width(row.slice(start, edge)) - 1;
    }
    if (width(fragments) <= room)
      errors.push(`${narrow.source}:${i + 1}: hard wrap splits ${JSON.stringify(token)} in ${JSON.stringify(`${left} / ${right}`)}`);
  }
  return errors;
}

export function checkToolRows(spec: string) {
  const roles = terminalRoles();
  const ink = (role: keyof typeof roles) => "#" + roles[role].split(";").map((n) => Number(n).toString(16).padStart(2, "0")).join("");
  const lilac = ink("LILAC"), quiet = ink("QUIET"), accent = ink("ON_ACCENT"), mint = ink("MINT");
  const header = ink("PAPER");
  const canvas = ink("CANVAS");
  const file = /^(?:(▏|·) +)?(Read|Searched|Listed|Loaded|Planned|Recorded|Ran|Created|Edited|Proposed)(?= |$) *(.*)$/;
  const rawTool = /^(?:· +)?[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
  const errors: string[] = [];
  const screens = new Map<string, { source: string; cols: number; cells: Cell[][]; body: string[]; status: string[]; lead: number }>();
  let scopedUsage = false;
  for (const { source, cols, rows } of screenSizes(readFileSync(spec, "utf8"))) {
    const { cells, chip } = readTerminalScreen(readFileSync(join(dirname(spec), source), "utf8"), cols, rows);
    const textRows = cells.map((row) => row.map((cell) => cell.text).join("").trim());
    const { first, rows: expectedRows } = chatBounds(cells, canvas);
    if (rows !== expectedRows)
      errors.push(`${source}: ${rows} rows, expected ${expectedRows} for this content`);
    if (first > 1 || (expectedRows > standardPaneRows && first !== 1))
      errors.push(`${source}: ${first} blank chat rows before the first message; ${expectedRows > standardPaneRows ? "one required in a taller pane" : "at most one allowed"}`);
    const lead = chip ? chip.row - 1 : rows;
    const status = textRows.slice(lead, lead + 3).map((row) => row.split("│", 1)[0].trim());
    if (/^Working(?:\s|$)/.test(status[0] ?? ""))
      errors.push(`${source}:${lead + 1}: bare Working must name the current step and target`);
    else {
      const expected = screenStatus(source.slice("prototypes/".length));
      const label = (status[0] ?? "").split(/ · | {2,}/, 1)[0];
      const badge = cells[lead]?.[1];
      if (label !== expected.label)
        errors.push(`${source}:${lead + 1}: expected status ${JSON.stringify(expected.label)}; found ${JSON.stringify(label)}`);
      else if (badge?.fg !== ink(expected.fg) || badge.bg !== ink(expected.bg))
        errors.push(`${source}:${lead + 1}: ${expected.state} status uses the wrong colours`);
      if (statusRole(status[0] ?? "") === "Executive chef" &&
          !/^\d+ working · \d+ needs you · \d+ parked\b/.test(status[2] ?? ""))
        errors.push(`${source}:${lead + 3}: show working, waiting and parked cook counts together`);
    }
    // A managed pane can be working before its first model call.
    if (source.startsWith("prototypes/scoped-") && status.some((row) => tokens.test(row) || price.test(row)))
      scopedUsage = true;
    screens.set(source, { source, cols, cells, body: textRows.slice(0, lead), status, lead });
    for (const [index, row] of cells.slice(0, 2).entries()) {
      const fills = [...new Set(row.map((cell) => cell.bg))];
      if (fills.length !== 1 || fills[0] !== header)
        errors.push(`${source}:${index + 1}: header needs one ${header} fill; found ${fills.join(", ")}`);
    }
    for (const [index, row] of cells.entries()) {
      const text = textRows[index];
      const at = `${source}:${index + 1}`;
      if (rawTool.test(text)) {
        errors.push(`${at}: raw tool name without a target: ${text}`);
        continue;
      }
      const action = file.exec(text);
      if (!action) continue;
      const [, mark, verb, target] = action;
      const update = /^(Created|Edited|Proposed)$/.test(verb);
      if (/^(Planned|Recorded)$/.test(verb) && !/^.+ so .+$/.test(target))
        errors.push(`${at}: ${verb} must say what went into the trail and why`);
      const start = row.findIndex((cell) => cell.text === verb[0]);
      const badge = row[start];
      if (!target || /^\[\+\d+\/−\d+\]$/.test(target)) errors.push(`${at}: ${verb} needs a target`);
      const last = row.findLastIndex((cell) => Boolean(cell.text.trim()));
      const delta = / \[\+\d+\/−\d+\]$/.exec(target);
      const targetEnd = last - (delta?.[0].length ?? 0);
      const stop = row[targetEnd];
      if ((stop?.text === "." && !stop.bold) ||
          row.some((cell, col) => col > start + verb.length && col < targetEnd &&
            cell.text === "." && !cell.bold && row[col - 1].bold && !row[col + 1].text.trim()))
        errors.push(`${at}: ${verb} adds punctuation after the file target: ${text}`);
      if (verb === "Searched" && !/^"(?:[^"\\]|\\.)+" in \S/.test(target))
        errors.push(`${at}: Searched needs a quoted query and a path`);
      if (!badge?.bold || badge.fg !== (update ? accent : /^(Read|Planned|Recorded|Ran)$/.test(verb) ? lilac : quiet) ||
          (update ? mark !== "▏" || badge.bg !== mint : mark !== undefined)) {
        errors.push(`${at}: ${verb} must use the native ${update ? "update" : "file activity"} badge`);
      }
    }
  }
  for (const [source, screen] of screens) {
    const { status, lead } = screen;
    const wide = screens.get(source.replace(/-narrow\.ansi$/, "-wide.ansi"));
    const scene = source.replace(/^prototypes\/|-(?:wide|narrow)\.ansi$/g, "");
    const detail = status.join(" ");
    if (Object.hasOwn(metered, scene) || (scene === "scoped" && scopedUsage)) {
      if (!tokens.test(detail) || !price.test(detail) || !context.test(detail))
        errors.push(`${source}:${lead + 1}: status needs tokens, price and context; found ${status.filter(Boolean).join(" / ") || "no status"}`);
    }
    if (tokens.test(detail) || price.test(detail)) {
      const error = checkMeterPosition(screen);
      if (error) errors.push(error);
    }
    if (!wide || wide === screen) continue;
    for (const [label, read, offset] of [["role", statusRole, 0], ["model", statusModel, 1]] as const) {
      const expected = read(wide.status[offset] ?? "");
      if (expected && read(status[offset] ?? "") !== expected)
        errors.push(`${source}:${lead + offset + 1}: Narrow must keep the Wide ${label}: ${expected}`);
    }
    errors.push(...wordSplits(screen, wide, canvas));
  }
  if (errors.length) throw new Error(errors.join("\n"));
}
