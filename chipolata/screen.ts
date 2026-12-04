import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { sketchbookDark, type SketchbookTerminalPalette } from "../packages/design/kit/terminal.ts";
import { conversation, type FileCall, type LineDelta, type Message } from "./conversation.ts";
import type { FileChange } from "./files.ts";
import type { Meter, TaskPlan } from "./turn.ts";
import { background, foreground as fg, padCells, paint as style, reset, terminalTokens } from "./tui.ts";

declare const Bun: {
  stringWidth(text: string): number;
  wrapAnsi(text: string, columns: number, options: { hard: boolean; trim: boolean }): string;
};

export function terminalPalette(managed = false) {
  const { TERM, COLORTERM, NO_COLOR } = process.env;
  // The managed launcher supplies a private environment without terminal hints.
  if (!NO_COLOR && TERM !== "dumb" && (/^(truecolor|24bit)$/i.test(COLORTERM ?? "") || managed && !TERM && !COLORTERM))
    return sketchbookDark();
}

const mascotArt = new URL("../jstack/mascot/term/", import.meta.url);
function colourBadge(managed: boolean) {
  const { CHIPOLATA_PIXEL_BADGE: override, NODETERM_NODE_ID: node } = process.env;
  if (override === "1") return true;
  // jstack's managed launcher strips Nodeterm's environment marker.
  if (override === "0" || (!managed && !node) || process.platform !== "darwin") return false;
  const font = statSync(join(homedir(), "Library", "Fonts", "ChipolataStatus.otf"), { throwIfNoEntry: false });
  return font?.isFile() && font.size === statSync(new URL("ChipolataPixels.otf", mascotArt)).size;
}

export function printable(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

export const deltaLabel = ({ added, removed }: LineDelta) => `[+${added}/−${removed}]`;
export function lineCount(text: string) {
  let count = Number(text.length > 0 && !text.endsWith("\n"));
  for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", end + 1)) count++;
  return count;
}

export function diffRows({ removed, added }: FileChange, limit = 12) {
  const rows: string[] = [];
  if (removed !== added) {
    for (const [mark, text] of [["-", removed], ["+", added]] as const) {
      let count = 0;
      for (const [line] of text.matchAll(/[^\n]*\n|[^\n]+/g)) {
        if (count++ === limit) { rows.push(`… more ${mark === "+" ? "added" : "removed"} lines`); break; }
        rows.push(`${mark} ${printable(line.replace(/\r?\n$/, ""))}`);
      }
    }
  }
  return rows;
}

const noTodos: TaskPlan["items"] = [];

export type Activity = "Ready" | "Editing" | "Running" | "Signing in" | "Needs you" | "Working" | "Done";
const marks = { Ready: "●", Editing: "✎", Running: "▸", "Signing in": "↗", "Needs you": "↗", Working: "▸", Done: "✓" };
const marked = (activity: Activity) => `${marks[activity]} ${activity}`;
const busy = (activity: Activity) => activity !== "Ready" && activity !== "Editing" && activity !== "Done";
export const cancelKey = process.platform === "darwin" ? "⌃C" : "Ctrl+C";
export const cancelHint = `${cancelKey} to cancel`;

export type Notice = {
  title: string;
  detail: string;
  note?: string;
  tone: "action" | "success" | "danger";
  link?: { url: string; label?: string };
};

function usageLabels(meter?: Meter) {
  const used = meter?.contextTokens;
  const window = meter?.modelContextWindow;
  const ratio = used != null && window ? used / window : undefined;
  return {
    ratio,
    percent: ratio === undefined ? "" : `${Math.round(ratio * 100)}%`,
    context: used?.toLocaleString("en-AU") ?? (meter ? "pending" : "no model"),
    tokens: meter?.totalTokens.toLocaleString("en-AU") ?? "0",
  };
}

function apiEstimate(meter?: Meter) {
  const price = meter?.apiPriceMicrousd;
  return price === undefined ? "n/a" : price > 0 && price < 10_000 ? "<US$0.01" : `US$${(price / 1_000_000).toFixed(2)}`;
}

export function statusLines(activity: Activity | undefined, access: string, columns: number, icons = false, meter?: Meter, model?: string, showPrice = false) {
  const lines = [activity ? icons ? marked(activity) : activity : ""];
  const gap = icons ? "  " : " | ";
  const { context, percent, tokens } = usageLabels(meter);
  for (const part of [icons ? `◇ ${access}` : access, model && clip(`Model: ${model}`, columns),
    `Context: ${context}${percent ? ` (${percent})` : ""}`, `${icons ? "∑ " : ""}Tokens: ${tokens}`]) {
    if (!part) continue;
    const prev = lines.at(-1)!;
    const joined = prev ? prev + gap + part : part;
    if (Bun.stringWidth(joined) > columns && prev) lines.push(part);
    else lines[lines.length - 1] = joined;
  }
  if (showPrice) lines.push(`API estimate: ${apiEstimate(meter)}`);
  return lines;
}

const at = (row: number, column = 1) => `\x1b[${row};${column}H`;
const clearRow = "\x1b[2K";
const badgePad = 4;
export const chipIdleDelay = 30_000;
const sitting = 0, walkFirst = 1;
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

function mascotFrames(surface: string, managed: boolean) {
  const art = readFileSync(new URL(colourBadge(managed) ? "status-pixels.ans" : "status.ans", mascotArt), "utf8").trimEnd().split("\n").map(row => row
    .replaceAll("\x1b[39m", fg(surface)).replaceAll("\x1b[49m", background(surface)));
  const width = Bun.stringWidth(stripVTControlCharacters(art[0]!));
  const space = width + badgePad * 2 + 1;
  const frames = Array.from({ length: art.length / 2 }, (_, i) =>
    `${art[2 * i]}\x1b[B\x1b[${width}D${art[2 * i + 1]}`);
  return { space, frames };
}

export function sleepingChip({ columns, rows }: { columns: number; rows: number }, palette: SketchbookTerminalPalette) {
  const { space, frames } = mascotFrames(terminalTokens(palette).surface, true);
  if (columns < space + 12 || rows < 9) return "";
  return `\x1b7${at(rows - 2, columns - space + badgePad + 2)}${frames[frames.length - 3]}${reset}\x1b8`;
}

export function terminalScreen(out: { columns: number; rows: number; write(text: string): unknown }, palette: SketchbookTerminalPalette,
  { title, path, access, savedSignIn, hasWorked, card }: { title: string; path: string; access: string; savedSignIn: boolean;
    hasWorked: boolean; card?: string }) {
  const managed = card !== undefined;
  const bodyTop = managed ? 4 : 3;
  const compact = (columns: number, rows: number) => columns < 16 || rows < bodyTop + 5;
  const tokens = terminalTokens(palette);
  const paint = (ink: string, bold = false, surface = tokens.surface) => style(ink, bold, surface);
  const paper = paint(tokens.quiet);
  const transcript = conversation(tokens);
  const mascot = readFileSync(new URL("sitting.ans", mascotArt), "utf8");
  const { space: badgeSpace, frames } = mascotFrames(tokens.surface, managed);
  const asleep = frames.length - 3, earsBack = asleep + 1, blink = earsBack + 1;
  const animate = process.env.REDUCE_MOTION !== "1";
  const painted: string[] = [];
  const view: string[] = [];
  let width = 0, height = 0, bottom = 0, cursor = "", last = "", menuKey = "";
  let inputRows = 1;
  let shown: Activity | undefined;
  let shownMeter: Meter | undefined;
  let shownModel: string | undefined;
  let shownProgress: string | undefined;
  let shownQueue: { text: string; error?: string } | undefined;
  let queuePreview: string[] = [];
  let previewSpace = 0;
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
    const authLabel = `ChatGPT: ${auth}`;
    const label = managed && columns - Bun.stringWidth(authLabel) < 15 ? auth : authLabel;
    const column = columns - Bun.stringWidth(label);
    const heading = (row: number, text: string) => `${at(row)}${paper}${clearRow} ${clip(text, columns - 2)}${reset}`;
    return `${at(1)}${paper}${clearRow}${paint(tokens.text, true)} ${clip(title, columns - 1)}${reset}` +
      (column >= (managed ? 12 : 15) ? `${at(1, column)}${paint(auth === "signed in" ? tokens.success : tokens.quiet)}${label}${reset}` : "") +
      (managed ? heading(2, card) : "") + heading(bodyTop - 1, path);
  };
  const highlight = paint(tokens.text, false, tokens.selection);

  const drawPose = () => out.write(badgeAt + frames[pose]! + cursor);
  function waitForPose() {
    if (!animate || !badgeAt) return;
    const delay = pose === earsBack ? 220 : pose === blink ? 320 : shown === "Working" ? 250 : pose === sitting ? chipIdleDelay : 0;
    if (delay) timer = setTimeout(nextPose, delay).unref();
  }
  function nextPose() {
    pose = pose === earsBack ? blink : pose === blink ? (shown === "Working" ? walkFirst : sitting) :
      shown !== "Working" ? asleep : pose + 1 === asleep ? walkFirst : pose + 1;
    drawPose();
    waitForPose();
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
      const heading = `\x1b[1m${fg(tokens[notice.tone])}`;
      let frame = `${clearBody()}${at(row, column - 2)}${heading}▌ ${clip(notice.title, cells)}${reset}`;
      const detail = (text: string, reserve = 0) => {
        while (text && row < bottom - reserve) {
          let part = clip(text, cells);
          const space = part.lastIndexOf(" ");
          if (part.length < text.length && space > 0) part = part.slice(0, space);
          frame += `${at(++row, column)}${fg(tokens.text)}${part}${reset}`;
          text = text.slice(part.length).trimStart();
        }
      };
      detail(notice.detail, notice.link ? 1 : 0);
      if (notice.link && row < bottom) {
        const { url, label } = notice.link;
        const text = label ?? (url.length <= cells + (bottom - row - 1) * width ? url : "Open ChatGPT sign-in");
        frame += `${at(++row, column)}\x1b]8;;${url}\x1b\\${fg(tokens.link)}\x1b[1;4m${label ? clip(text, cells) : text}${reset}\x1b]8;;\x1b\\`;
      }
      if (notice.note) detail(notice.note);
      out.write(`${frame}${at(bodyTop)}`);
    } else if (!transcript.empty) {
      out.write(clearBody());
      replay();
    } else {
      const dogFits = !managed && welcome && width > 32 && bottom - bodyTop >= 9;
      let frame = clearBody() + (dogFits ? mascot : "");
      const sideBySide = dogFits && width >= 64;
      if (!managed && welcome && (!dogFits || sideBySide) && bottom - bodyTop >= 3) {
        const column = sideBySide ? 37 : 3;
        const row = bodyTop + (sideBySide ? 2 : 0);
        const signIn = savedSignIn ? clip("ChatGPT sign-in saved", width - column) :
          `${fg(tokens.action)}\x1b[1m/auth${reset}  ${clip("Connect ChatGPT", width - column - 7)}`;
        frame += `${at(row, column)}${fg(tokens.text)}\x1b[1m${clip("Ponytail · Full", width - column)}${reset}` +
          `${at(row + 2, column)}${signIn}${reset}` +
          `${at(row + 3, column)}${fg(tokens.action)}\x1b[1m/help${reset}  ${clip("See commands", width - column - 7)}`;
      }
      out.write(`${frame}${reset}${at(bodyTop)}`);
    }
  }

  function resize(reserved: number) {
    const columns = out.columns || 80, rows = out.rows || 24;
    const end = Math.max(bodyTop + 1, rows - reserved);
    if (columns === width && rows === height && end === bottom) return false;
    const small = compact(columns, rows);
    out.write(`${!managed && !bottom ? "\x1b[?1049h" : ""}\x1b[r\x1b[2J${header(columns)}` +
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

  function activityPaint(activity: Activity) {
    const tint = activity === "Ready" || activity === "Done" ? tokens.success : tokens.action;
    return activity === "Needs you" ? paint(tokens.onAccent, true, tokens.danger) : paint(tint, true);
  }

  function groupedStatus(activity: Activity, model: string, columns: number, secondary: string, meter?: Meter) {
    const { ratio, percent, context, tokens: totalTokens } = usageLabels(meter);
    const modelWidth = Math.max(14, Bun.stringWidth(model));
    let contextWidth = Math.max(18, context.length + (percent ? percent.length + 2 : 0));
    const tokensWidth = Math.max(12, totalTokens.length);
    const leadWidth = Math.max(15, Bun.stringWidth(secondary));
    let gap = columns - leadWidth - modelWidth - contextWidth - tokensWidth - 9;
    if (gap < 0) return;

    let usage = paint(tokens.text, true) + context;
    if (gap >= 10) {
      contextWidth += 10;
      gap -= 10;
      if (ratio !== undefined) {
        const eighths = Math.round(Math.min(1, Math.max(0, ratio)) * 64);
        const full = Math.floor(eighths / 8), part = eighths % 8;
        const fill = "█".repeat(full) + (part ? "▏▎▍▌▋▊▉"[part - 1] : "");
        const track = "─".repeat(8 - full - Number(part > 0));
        usage += `  ${paint(ratio >= 0.8 ? tokens.danger : tokens.quiet)}${fill}${paint(tokens.edge)}${track}`;
      }
    }
    if (percent) usage += `  ${paint(ratio !== undefined && ratio >= 0.8 ? tokens.danger : tokens.text, true)}${percent}`;
    const rule = `${paint(tokens.edge)} │ ${paper}`;
    const row = (left: string, model: string, context: string, total: string) =>
      padCells(left, leadWidth + gap) + rule + padCells(model, modelWidth) + rule + padCells(context, contextWidth) + rule + total;
    const strong = paint(tokens.text, true);
    const label = paint(tokens.quiet);
    return [
      row(activityPaint(activity) + marked(activity) + paper, label + "Model", label + "Context", label + "Total tokens"),
      row(secondary, strong + model, usage, strong + totalTokens),
    ];
  }

  const footerHeight = () => managed ? 2 : Math.min(3, Math.max(1, (out.rows || 24) - 7));

  function footer(activity: Activity, meter?: Meter, reserve = 0, progress?: string, model?: string) {
    const columns = (out.columns || 80) - 2 - reserve;
    const rows = footerHeight();
    const hintRow = !managed && busy(activity) && rows > 1;
    const available = rows - Number(hintRow);
    const state = marked(activity);
    const price = managed && meter?.apiPriceMicrousd !== undefined ? apiEstimate(meter) : "";
    const secondary = managed ? price ? `${access} · ${price}` : access : `◇ ${access}`;
    const grouped = model && available >= 2 ? groupedStatus(activity, model, columns, secondary, meter) : undefined;
    if (managed) {
      if (grouped) return grouped;
      const left = price && Bun.stringWidth(secondary) > columns ? price : secondary;
      const total = meter ? `  ∑${meter.totalTokens.toLocaleString("en-AU")}` : "";
      return [
        activityPaint(activity) + clip(model ? `${state}  ${model}` : state, columns) + paper,
        clip(left, columns) + (Bun.stringWidth(left + total) <= columns ? total : ""),
      ];
    }
    const lines = grouped ?? statusLines(activity, access, columns, true, meter, model);
    if (!grouped) lines[0] = activityPaint(activity) + state + paper + lines[0]!.slice(state.length);
    lines.length = Math.min(lines.length, available);
    if (hintRow) {
      const note = progress ? `${progress} · ${cancelHint}` : cancelHint;
      lines.push(Bun.stringWidth(note) > columns ? clip(cancelHint, columns) :
        progress ? paint(tokens.action, true) + progress + paper + ` · ${cancelHint}` : note);
    }
    while (lines.length < rows) lines.push("");
    return lines;
  }

  function checklist(items: TaskPlan["items"], row: number, rows: number, framed: boolean) {
    const done = items.reduce((count, item) => count + Number(item.done), 0);
    const next = items.findIndex(item => !item.done);
    const visible = rows - 1;
    const start = Math.max(0, Math.min(next < 0 ? items.length - visible : next, items.length - visible));
    const tint = next < 0 ? tokens.success : tokens.text;
    const label = `Checklist · ${done}/${items.length} done`;
    const hint = !visible && next >= 0 ? `  ·  ${items[next]!.task}` : !managed && visible < items.length ? "  ·  /todo for all" : "";
    const columns = width - (framed ? 6 : 4);
    const fill = (ink: string, bold = false) => paint(ink, bold, tokens.raised);
    const edge = paint(tokens.edge);
    const border = (left: string, right: string) => `${at(row++)}${reset}${clearRow} ${edge}${left}${"─".repeat(columns + 2)}${right}${reset}`;
    const card = (text: string) => `${at(row++)}${reset}${clearRow} ${framed ? `${edge}│` : ""}${fill(tokens.quiet)} ` +
      `${padCells(text, columns)} ${reset}${framed ? `${edge}│${reset}` : ""}`;
    let frame = framed ? `${at(row++)}${reset}${clearRow}${border("╭", "╮")}` : "";
    const room = columns - Bun.stringWidth(label);
    frame += card(`${fill(tint, true)}${clip(label, columns)}${fill(tokens.quiet)}${room > 0 ? clip(hint, room) : ""}`);
    for (let i = 0; i < visible; i++) {
      const index = start + i;
      const item = items[index]!;
      const accent = item.done ? tokens.success : index === next ? tokens.action : tokens.quiet;
      frame += card(`${fill(accent, true)}${item.done ? "✓" : index === next ? "›" : "○"} ` +
        `${index === next ? fill(tokens.text, true) : fill(tokens.quiet)}${clip(item.task, columns - 2)}`);
    }
    return framed ? frame + border("╰", "╯") : frame;
  }

  resize((managed ? 2 : 3) + footerHeight());
  return {
    write(text: string, kind: Message = "output", file?: FileCall) {
      if (!text) return;
      if (welcome) {
        welcome = false;
        if (!compact(width, height)) out.write(clearBody());
      }
      if (transcript.append(kind, text, file)) historyEnd = undefined;
      if (animate && badgeAt && pose < earsBack && (kind === "refusal" || kind === "rule" || kind === "ponytail")) {
        clearTimeout(timer);
        pose = earsBack;
        drawPose();
        waitForPose();
      }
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
      nextNotice?: Notice, progress?: string, todos = noTodos, model?: string, signIn = auth, queued?: typeof shownQueue) {
      const columns = out.columns || 80, rows = out.rows || 24;
      if (compact(columns, rows)) {
        resize(0);
        clearTimeout(timer);
        badgeAt = "";
        return;
      }
      const authChanged = signIn !== auth;
      auth = signIn;
      const reserveTodo = todos.length ? 1 : 0;
      const menu = suggestions.slice(0, Math.max(0, Math.min(3, rows - 10 - reserveTodo)));
      const key = menu.map(([name]) => name).join(" ");
      const previousScene = badgeAt ? shown : undefined;
      const bodyChanged = nextNotice !== notice;
      if (bodyChanged) historyEnd = undefined;
      notice = nextNotice;
      worked ||= activity === "Working";
      if (notice) welcome = false;
      const prefix = !managed && (!busy(activity) || activity === "Working" && line) ? "▎ " : "";
      const composerLayout = managed ? undefined : composerRows(line, index, columns - prefix.length - 2);
      const queueSpace = queued ? Math.min(5, Math.max(0, rows - 7 - footerHeight())) : 0;
      const queueChanged = queued !== shownQueue || width !== columns || queueSpace !== previewSpace;
      if (queueChanged) {
        queuePreview = queued && queueSpace ? transcript.queued(queued.text, columns, queueSpace, queued.error) : [];
        previewSpace = queueSpace;
      }
      const queueRows = queuePreview.length;
      const footerRows = footerHeight();
      const count = composerLayout ? Math.max(1, Math.min(composerLayout.parts.length, 4,
        rows - 8 - footerRows - menu.length - reserveTodo - queueRows)) : 0;
      const todoSpace = rows - (managed ? bodyTop + 3 : 6) - footerRows - count - queueRows;
      const previewRows = reserveTodo ? Math.max(0, Math.min(5, todos.length + 1, todoSpace)) : 0;
      const framed = previewRows > 0 && columns >= 28 && todoSpace >= previewRows + 3;
      const todoRows = previewRows + (framed ? 3 : 0);
      const scene = (managed ? columns >= badgeSpace + 12 : worked && !notice &&
        columns >= badgeSpace + 36 && rows >= 10 && (activity === "Working" || activity === "Ready")) ? activity : undefined;
      const lines = footer(activity, meter, scene ? badgeSpace : 0, progress, model);
      const todoChanged = shownTodos !== todos;
      const repaint = shown !== activity || shownMeter !== meter || shownProgress !== progress || menuKey !== key || inputRows !== count ||
        width !== columns || height !== rows || Boolean(scene) !== Boolean(badgeAt) || todoChanged || shownModel !== model ||
        queueChanged;
      inputRows = count;
      const resized = repaint && resize(lines.length + menu.length + count + todoRows + queueRows + 2);
      if (bodyChanged && !resized) drawBody();
      // Soft breaks only affect painting, never the buffer or its editing offsets.
      const activeRow = composerLayout?.activeRow ?? 0;
      const first = Math.max(0, activeRow - count + 1);
      const views = composerLayout?.parts.slice(first, first + count) ?? [];
      const input = views.join("\n");
      const composer = bottom + todoRows + menu.length + queueRows + 2;
      const next = composerLayout ? at(composer + activeRow - first, prefix.length + composerLayout.column + 2) : at(composer);
      const inputChanged = input !== last || cursor !== next;
      if (!repaint && !bodyChanged && !inputChanged && !authChanged) return;
      const previousPose = pose;
      const resetPose = !scene || pose < earsBack && (scene !== previousScene || scene === "Ready" && inputChanged);
      if (resetPose) {
        clearTimeout(timer);
        pose = scene === "Working" ? walkFirst : sitting;
      }
      cursor = next;
      const ink = paint(tokens.text);
      let frame = views.map((view, i) => `${at(composer + i)}${ink}${clearRow} ${paint(tokens.action, true)}${i + first === 0 ? prefix :
        `${" ".repeat(Math.max(0, prefix.length - 2))}│ `}${ink}${view}${reset}`).join("");
      if (repaint) {
        const rail = `${paint(tokens.edge)}${"─".repeat(width)}${reset}`;
        const panel = todoRows && (resized || todoChanged) ? checklist(todos, bottom + 1, previewRows, framed) : "";
        const list = menu.map(([name, , about], i) => `${at(bottom + todoRows + 1 + i)}${paper}${clearRow}${i === 0 ? paint(tokens.action, true) + " • " : "   "}${name.padEnd(10)}${paper}${clip(about, width - 14)}${reset}`).join("");
        const queue = queuePreview.map((text, i) => `${at(composer - queueRows - 1 + i)}${reset}${clearRow}${text}${reset}`).join("");
        const statusRow = composer + count + Number(!managed);
        const badgeEdge = width - badgeSpace + 1;
        const divider = scene ? `${paint(tokens.edge)}${at(statusRow, badgeEdge)}│${at(statusRow + 1, badgeEdge)}│${reset}` : "";
        badgeAt = scene ? at(statusRow, badgeEdge + badgePad + 1) : "";
        frame = `${panel}${list}${queue}${at(composer - 1)}${rail}${frame}${managed ? "" : at(composer + count) + rail}` +
          lines.map((text, i) => `${at(statusRow + i)}${paper}${clearRow} ${text}${reset}`).join("") + divider;
      }
      if (scene && (repaint || pose !== previousPose)) frame += badgeAt + frames[pose]!;
      last = input;
      shown = activity;
      shownMeter = meter;
      shownModel = model;
      shownProgress = progress;
      shownQueue = queued;
      shownTodos = todos;
      menuKey = key;
      if (resetPose && scene) waitForPose();
      out.write(`${authChanged && !resized ? header(width) : ""}${frame}${cursor}${managed || busy(activity) && activity !== "Working" ? "\x1b[?25l" : "\x1b[?25h"}`);
    },
    close() {
      clearTimeout(timer);
      if (managed) {
        out.write(`${reset}\x1b[r${at(height)}\x1b[?25h`);
        return !compact(width, height);
      }
      out.write(`${reset}\x1b[r\x1b[?1049l\x1b[?25h${transcript.plain()}`);
      return false;
    },
  };
}
