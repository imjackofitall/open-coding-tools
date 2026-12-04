import { stripVTControlCharacters } from "node:util";
import type { SketchbookTerminalPalette } from "../packages/design/kit/terminal.ts";
import { conversation, type FileCall, type Message } from "./conversation.ts";
import type { Meter, TaskPlan } from "./turn.ts";

declare const Bun: {
  stringWidth(text: string): number;
  wrapAnsi(text: string, columns: number, options: { hard: boolean; trim: boolean }): string;
};

const noTodos: TaskPlan["items"] = [];

export type Activity = "Ready" | "Editing" | "Running" | "Signing in" | "Needs you" | "Working";
const marks = { Ready: "●", Editing: "✎", Running: "▸", "Signing in": "↗", "Needs you": "↗", Working: "▸" };
const marked = (activity: Activity) => `${marks[activity]} ${activity}`;
const busy = (activity: Activity) => activity !== "Ready" && activity !== "Editing";
export const cancelKey = process.platform === "darwin" ? "⌃C" : "Ctrl+C";
export const cancelHint = `${cancelKey} to cancel`;

export type Notice = {
  title: string;
  detail: string;
  note?: string;
  tone: "sky" | "mint" | "lilac";
  link?: { url: string; label?: string };
};

export function statusLines(activity: Activity | undefined, access: string, columns: number, icons = false, meter?: Meter, model?: string) {
  const lines = [activity ? icons ? marked(activity) : activity : ""];
  const gap = icons ? "  " : " | ";
  const contextTokens = meter?.contextTokens;
  const window = meter?.modelContextWindow;
  const occupancy = contextTokens != null && window ? ` (${Math.round(contextTokens / window * 100)}%)` : "";
  const context = (contextTokens?.toLocaleString("en-AU") ?? (meter ? "pending" : "no model")) + occupancy;
  const tokens = meter?.totalTokens.toLocaleString("en-AU") ?? "0";
  for (const part of [icons ? `◇ ${access}` : access, model && clip(`Model: ${model}`, columns),
    `Context: ${context}`, `${icons ? "∑ " : ""}Tokens: ${tokens}`]) {
    if (!part) continue;
    const prev = lines.at(-1)!;
    const joined = prev ? prev + gap + part : part;
    if (Bun.stringWidth(joined) > columns && prev) lines.push(part);
    else lines[lines.length - 1] = joined;
  }
  return lines;
}

const at = (row: number, column = 1) => `\x1b[${row};${column}H`;
const reset = "\x1b[0m", clearRow = "\x1b[2K";
const bodyTop = 3;
const sitting = 0, walkFirst = 1;
const compact = (columns: number, rows: number) => columns < 16 || rows < 8;
const graphemes = new Intl.Segmenter();

type Point = { row: number; column: number };
const before = (a: Point, b: Point) => a.row < b.row || a.row === b.row && a.column < b.column;

function textCells(text: string, from: number, to: number) {
  let cell = 0, mark = from, selected = "";
  for (const { segment } of graphemes.segment(text)) {
    if (cell >= to) break;
    const next = cell + Bun.stringWidth(segment);
    if (next > from) {
      if (selected === "") mark = cell;
      selected += segment;
    }
    cell = next;
  }
  return { mark, selected };
}

function clip(text: string, width: number) {
  let cells = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    cells += Bun.stringWidth(segment);
    if (cells > Math.max(1, width)) return text.slice(0, index);
  }
  return text;
}

function composerRows(text: string, cursor: number, width: number) {
  const parts: string[] = [];
  let offset = 0, activeRow = 0, column = 0;
  for (const line of text.split("\n")) {
    const rows = Bun.stringWidth(line) <= width ? [line] : Bun.wrapAnsi(line, width, { hard: true, trim: false }).split("\n");
    if (cursor >= offset && cursor <= offset + line.length) {
      let row = 0, local = cursor - offset;
      while (row < rows.length - 1 && local >= rows[row]!.length) local -= rows[row++]!.length;
      activeRow = parts.length + row;
      column = Bun.stringWidth(rows[row]!.slice(0, local));
    }
    parts.push(...rows);
    offset += line.length + 1;
  }
  return { parts, activeRow, column };
}

export function terminalScreen(out: { columns: number; rows: number; write(text: string): unknown }, colours: SketchbookTerminalPalette,
  { title, path, access, savedSignIn, mascot, badge, hasWorked }: { title: string; path: string; access: string; savedSignIn: boolean;
    mascot: string; badge: string; hasWorked: boolean }) {
  const paint = (colour: string, bold = false, background = colours.paper) => `\x1b[${bold ? 1 : 0};38;2;${colour};48;2;${background}m`;
  const foreground = (colour: string, bold = false) => `\x1b[${bold ? 1 : 0};38;2;${colour}m`;
  const paper = paint(colours.ink);
  const transcript = conversation(colours);
  const art = badge.trimEnd().split("\n").map(row => row
    .replaceAll("\x1b[39m", `\x1b[38;2;${colours.paper}m`).replaceAll("\x1b[49m", `\x1b[48;2;${colours.paper}m`));
  const badgeWidth = Bun.stringWidth(stripVTControlCharacters(art[0]!));
  const frames = Array.from({ length: art.length / 2 }, (_, i) =>
    `${art[2 * i]}\x1b[B\x1b[${badgeWidth}D${art[2 * i + 1]}`);
  const asleep = frames.length - 1;
  const animate = process.env.REDUCE_MOTION !== "1";
  const painted: string[] = [];
  const view: string[] = [];
  let width = 0, height = 0, bottom = 0, cursor = "", last = "", menuKey = "";
  let inputRows = 1;
  let shown: Activity | undefined;
  let shownMeter: Meter | undefined;
  let shownModel: string | undefined;
  let shownProgress: string | undefined;
  let shownTodos = noTodos;
  let auth = savedSignIn ? "sign-in saved" : "not signed in";
  let historyEnd: number | undefined;
  let selection: { from: Point; to: Point; dragging: boolean } | undefined;
  let notice: Notice | undefined;
  let welcome = true;
  let worked = hasWorked, pose = sitting, badgeAt = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearBody = () => `${at(bodyTop)}\x1b[${bottom - bodyTop + 1}M`;
  const header = (columns: number) => {
    const label = `ChatGPT: ${auth}`;
    const column = columns - Bun.stringWidth(label);
    return `${at(1)}${paper}${clearRow}${paint(colours.strongInk, true)} ${clip(title, columns - 1)}${reset}` +
      (column >= 15 ? `${at(1, column)}${paint(auth === "signed in" ? colours.mint : colours.ink)}${label}${reset}` : "") +
      `${at(2)}${paper}${clearRow} ${clip(path, columns - 2)}${reset}`;
  };
  const highlight = `\x1b[38;2;${colours.inkOnPastel};48;2;${colours.sky}m`;

  function nextPose() {
    pose = shown !== "Working" ? asleep : pose + 1 === asleep ? walkFirst : pose + 1;
    out.write(badgeAt + frames[pose]! + cursor);
    if (shown === "Working") timer = setTimeout(nextPose, 250).unref();
  }

  function selectedCells(row: number, line: string) {
    if (!selection) return;
    const { from, to } = selection;
    if (from.row === to.row && from.column === to.column) return;
    const [first, last] = before(from, to) ? [from, to] : [to, from];
    if (row >= first.row && row <= last.row) return textCells(stripVTControlCharacters(line).trimEnd(),
      row === first.row ? first.column - 1 : 0, row === last.row ? last.column : width);
  }

  function replay() {
    const lines = transcript.layout(width);
    const rows = bottom - bodyTop + 1;
    const end = Math.min(lines.length, Math.max(rows, historyEnd ?? lines.length));
    historyEnd = end < lines.length ? end : undefined;
    let frame = "";
    for (let row = 0; row < rows; row++) {
      const screenRow = bodyTop + row;
      if (!selection) view[row] = lines[end - rows + row] ?? "";
      let line = view[row] ?? "";
      const hit = selectedCells(screenRow, line);
      if (hit?.selected) line += `${at(screenRow, hit.mark + 1)}${highlight}${hit.selected}${reset}`;
      if (line === (painted[row] ?? "")) continue;
      painted[row] = line;
      frame += `${at(screenRow)}${reset}${clearRow}${line}${row + 1 < rows ? "\n" : ""}`;
    }
    if (frame) out.write(frame + cursor);
  }

  function drawBody() {
    painted.length = 0;
    selection = undefined;
    if (notice) {
      const column = width >= 48 ? 5 : 3;
      const cells = width - column;
      let row = bodyTop + (bottom - bodyTop >= 6 ? 2 : 0);
      const heading = foreground(colours[notice.tone], true);
      let frame = `${clearBody()}${at(row, column - 2)}${heading}▌ ${clip(notice.title, cells)}${reset}`;
      const detail = (text: string, reserve = 0) => {
        while (text && row < bottom - reserve) {
          let part = clip(text, cells);
          const space = part.lastIndexOf(" ");
          if (part.length < text.length && space > 0) part = part.slice(0, space);
          frame += `${at(++row, column)}${foreground(colours.strongInk)}${part}${reset}`;
          text = text.slice(part.length).trimStart();
        }
      };
      detail(notice.detail, notice.link ? 1 : 0);
      if (notice.link && row < bottom) {
        const { url, label } = notice.link;
        const text = label ?? (url.length <= cells + (bottom - row - 1) * width ? url : "Open ChatGPT sign-in");
        frame += `${at(++row, column)}\x1b]8;;${url}\x1b\\${foreground(colours.sky, true)}\x1b[4m${label ? clip(text, cells) : text}${reset}\x1b]8;;\x1b\\`;
      }
      if (notice.note) detail(notice.note);
      out.write(`${frame}${at(bodyTop)}`);
    } else if (!transcript.empty) {
      out.write(clearBody());
      replay();
    } else {
      const dogFits = welcome && width > 32 && bottom - bodyTop >= 9;
      let frame = clearBody() + (dogFits ? mascot : "");
      const sideBySide = dogFits && width >= 64;
      if (welcome && (!dogFits || sideBySide) && bottom - bodyTop >= 3) {
        const column = sideBySide ? 37 : 3;
        const row = bodyTop + (sideBySide ? 2 : 0);
        const signIn = savedSignIn ? clip("ChatGPT sign-in saved", width - column) :
          `${foreground(colours.sky, true)}/auth${reset}  ${clip("Connect ChatGPT", width - column - 7)}`;
        frame += `${at(row, column)}${foreground(colours.strongInk, true)}${clip("Ponytail · Full", width - column)}${reset}` +
          `${at(row + 2, column)}${signIn}${reset}` +
          `${at(row + 3, column)}${foreground(colours.sky, true)}/help${reset}  ${clip("See commands", width - column - 7)}`;
      }
      out.write(`${frame}${reset}${at(bodyTop)}`);
    }
  }

  function resize(footerRows: number) {
    const columns = out.columns || 80, rows = out.rows || 24;
    const end = Math.max(bodyTop + 1, rows - 3 - footerRows);
    if (columns === width && rows === height && end === bottom) return false;
    const small = compact(columns, rows);
    out.write(`${bottom ? "" : "\x1b[?1049h"}\x1b[r\x1b[2J${header(columns)}` +
      (small ? "\x1b[?25l" : `\x1b[${bodyTop};${end}r${at(bodyTop)}`));
    selection = undefined;
    width = columns;
    height = rows;
    bottom = end;
    last = "";
    cursor = "";
    shown = undefined;
    if (!compact(columns, rows)) drawBody();
    return true;
  }

  function footer(activity: Activity, meter?: Meter, reserve = 0, progress?: string, model?: string) {
    const columns = out.columns - 2 - reserve;
    const lines = statusLines(activity, access, columns, true, meter, model);
    const available = out.rows - 7;
    if (!busy(activity)) return lines.length <= available ? lines : [marked(activity)];
    if (available < 2) return [marked(activity)];
    const steerHint = activity === "Working" ? " · ⌘↵ steer" : "";
    const note = progress ? `${progress} · ${cancelHint}${steerHint}` : `${cancelHint}${steerHint}`;
    const hint = Bun.stringWidth(note) > columns ? clip(cancelHint + steerHint, columns) :
      progress ? paint(colours.lilac, true) + progress + paper + ` · ${cancelHint}${steerHint}` : note;
    if (lines.length + 1 > available) return [marked(activity), hint];
    lines.push(hint);
    return lines;
  }

  function checklist(items: TaskPlan["items"], row: number, rows: number, framed: boolean) {
    const done = items.reduce((count, item) => count + Number(item.done), 0);
    const next = items.findIndex(item => !item.done);
    const visible = rows - 1;
    const start = Math.max(0, Math.min(next < 0 ? items.length - visible : next, items.length - visible));
    const tint = next < 0 ? colours.mint : colours.lilac;
    const label = `Checklist · ${done}/${items.length} done`;
    const hint = !visible && next >= 0 ? `  ·  ${items[next]!.task}` : visible < items.length ? "  ·  /todo for all" : "";
    const columns = width - (framed ? 6 : 4);
    const fill = (ink: string, bold = false) => paint(ink, bold, colours.paperShade);
    const edge = paint(colours.rail);
    const border = (left: string, right: string) => `${at(row++)}${reset}${clearRow} ${edge}${left}${"─".repeat(columns + 2)}${right}${reset}`;
    const card = (text: string) => `${at(row++)}${reset}${clearRow} ${framed ? `${edge}│` : ""}${fill(colours.ink)} ${text}` +
      `${fill(colours.ink)}${" ".repeat(columns - Bun.stringWidth(text))} ${reset}${framed ? `${edge}│${reset}` : ""}`;
    let frame = framed ? `${at(row++)}${reset}${clearRow}${border("╭", "╮")}` : "";
    const room = columns - Bun.stringWidth(label);
    frame += card(`${fill(tint, true)}${clip(label, columns)}${fill(colours.ink)}${room > 0 ? clip(hint, room) : ""}`);
    for (let i = 0; i < visible; i++) {
      const index = start + i;
      const item = items[index]!;
      const accent = item.done ? colours.mint : index === next ? colours.sky : colours.ink;
      frame += card(`${fill(accent, true)}${item.done ? "✓" : index === next ? "›" : "○"} ` +
        `${index === next ? fill(colours.strongInk, true) : fill(colours.ink)}${clip(item.task, columns - 2)}`);
    }
    return framed ? frame + border("╰", "╯") : frame;
  }

  resize(footer("Ready").length);
  return {
    write(text: string, kind: Message = "output", file?: FileCall) {
      if (!text) return;
      if (welcome) {
        welcome = false;
        if (!compact(width, height)) out.write(clearBody());
      }
      if (transcript.append(kind, text, file)) historyEnd = undefined;
      if (selection?.dragging) return;
      selection = undefined;
      if (!notice && historyEnd === undefined && !compact(width, height)) replay();
    },
    scroll(direction: -1 | 0 | 1, step = bottom - bodyTop + 1) {
      if (notice || compact(width, height)) return;
      if (direction === 0 && historyEnd === undefined) return;
      const count = transcript.layout(width).length;
      const page = bottom - bodyTop + 1;
      const end = direction === 0 ? count : Math.min(count, Math.max(page, (historyEnd ?? count) + direction * step));
      if (end === (historyEnd ?? count)) return;
      historyEnd = end === count ? undefined : end;
      selection = undefined;
      replay();
    },
    select(phase: "down" | "drag" | "up", column: number, row: number) {
      if (welcome || notice || compact(width, height)) return;
      const to = { row: Math.min(bottom, Math.max(bodyTop, row)), column: Math.min(width, Math.max(1, column)) };
      if (phase === "down") {
        if (selection) {
          selection = undefined;
          replay();
        }
        if (row === to.row) selection = { from: to, to, dragging: true };
        return;
      }
      if (!selection?.dragging) return;
      selection.to = to;
      if (phase === "up") {
        selection.dragging = false;
        const first = Math.min(selection.from.row, to.row), last = Math.max(selection.from.row, to.row);
        const parts = [];
        for (let row = first; row <= last; row++) parts.push(selectedCells(row, view[row - bodyTop] ?? "")?.selected ?? "");
        const text = parts.join("\n");
        if (text.trim()) out.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
      }
      replay();
    },
    draw(activity: Activity, line: string, index: number, suggestions: readonly (readonly [string, string, string])[], meter?: Meter,
      nextNotice?: Notice, progress?: string, todos = noTodos, model?: string, signIn = auth) {
      if (compact(out.columns, out.rows)) {
        resize(0);
        clearTimeout(timer);
        badgeAt = "";
        return;
      }
      const authChanged = signIn !== auth;
      auth = signIn;
      const reserveTodo = todos.length ? 1 : 0;
      const menu = suggestions.slice(0, Math.max(0, Math.min(3, out.rows - 10 - reserveTodo)));
      const key = menu.map(([name]) => name).join(" ");
      const previousScene = badgeAt ? shown : undefined;
      const bodyChanged = nextNotice !== notice;
      if (bodyChanged) historyEnd = undefined;
      notice = nextNotice;
      worked ||= activity === "Working";
      if (notice) welcome = false;
      const prefix = !busy(activity) || activity === "Working" && line ? "▎ " : "";
      const { parts, activeRow, column } = composerRows(line, index, out.columns - prefix.length - 2);
      const scene = worked && !notice && out.columns >= badgeWidth + 36 && out.rows >= 10 &&
        (activity === "Working" || activity === "Ready") ? activity : undefined;
      const lines = footer(activity, meter, scene ? badgeWidth + 2 : 0, progress, model);
      if (scene && lines.length === 1) lines.push("");
      const count = Math.max(1, Math.min(parts.length, 4, out.rows - 8 - lines.length - menu.length - reserveTodo));
      const todoSpace = out.rows - 6 - lines.length - menu.length - count;
      const previewRows = reserveTodo ? Math.max(0, Math.min(5, todos.length + 1, todoSpace)) : 0;
      const framed = previewRows > 0 && out.columns >= 28 && todoSpace >= previewRows + 3;
      const todoRows = previewRows + (framed ? 3 : 0);
      const todoChanged = shownTodos !== todos;
      const repaint = shown !== activity || shownMeter !== meter || shownProgress !== progress || menuKey !== key || inputRows !== count ||
        width !== out.columns || height !== out.rows || Boolean(scene) !== Boolean(badgeAt) || todoChanged || shownModel !== model;
      inputRows = count;
      const resized = repaint && resize(lines.length + menu.length + count + todoRows - 1);
      if (bodyChanged && !resized) drawBody();
      // Soft breaks only affect painting, never the buffer or its editing offsets.
      const first = Math.max(0, activeRow - count + 1);
      const views = parts.slice(first, first + count);
      const input = views.join("\n");
      const composer = bottom + todoRows + menu.length + 2;
      const next = at(composer + activeRow - first, prefix.length + column + 2);
      const inputChanged = input !== last || cursor !== next;
      if (!repaint && !bodyChanged && !inputChanged && !authChanged) return;
      const previousPose = pose;
      if (scene !== previousScene || scene === "Ready" && inputChanged) {
        clearTimeout(timer);
        pose = scene === "Working" ? walkFirst : sitting;
        if (animate && (scene === "Working" || scene === "Ready")) {
          timer = setTimeout(nextPose, scene === "Working" ? 250 : 30_000).unref();
        }
      }
      cursor = next;
      const ink = paint(colours.strongInk);
      let frame = views.map((view, i) => `${at(composer + i)}${ink}${clearRow} ${paint(colours.sky, true)}${i + first === 0 ? prefix :
        `${" ".repeat(Math.max(0, prefix.length - 2))}│ `}${ink}${view}${reset}`).join("");
      if (repaint) {
        const rail = `${paint(colours.rail)}${"─".repeat(width)}${reset}`;
        const tag = activity === "Ready" ? colours.mint : activity === "Editing" || activity === "Needs you" ? colours.lilac : colours.sky;
        const phase = marked(activity);
        const panel = todoRows && (resized || todoChanged) ? checklist(todos, bottom + 1, previewRows, framed) : "";
        const list = menu.map(([name, , about], i) => `${at(bottom + todoRows + 1 + i)}${paper}${clearRow}${i === 0 ? paint(colours.sky, true) + " • " : "   "}${name.padEnd(10)}${paper}${clip(about, width - 14)}${reset}`).join("");
        const statusRow = composer + count + 1;
        badgeAt = scene ? at(statusRow, width - badgeWidth) : "";
        frame = `${panel}${list}${at(composer - 1)}${rail}${frame}${at(composer + count)}${rail}` +
          lines.map((text, i) => `${at(statusRow + i)}${paper}${clearRow} ${
            i === 0 ? paint(tag, true) + phase + paper + text.slice(phase.length) : text}${reset}`).join("");
      }
      if (scene && (repaint || pose !== previousPose)) frame += badgeAt + frames[pose]!;
      last = input;
      shown = activity;
      shownMeter = meter;
      shownModel = model;
      shownProgress = progress;
      shownTodos = todos;
      menuKey = key;
      out.write(`${authChanged && !resized ? header(width) : ""}${frame}${cursor}${busy(activity) && activity !== "Working" ? "\x1b[?25l" : "\x1b[?25h"}`);
    },
    close() {
      clearTimeout(timer);
      out.write(`${reset}\x1b[r\x1b[?1049l\x1b[?25h${transcript.plain()}`);
    },
  };
}
