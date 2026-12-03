import { stripVTControlCharacters } from "node:util";
import type { SketchbookTerminalPalette } from "../packages/design/kit/terminal.ts";
import { conversation, type FileCall, type Message } from "./conversation.ts";
import type { Meter } from "./turn.ts";

declare const Bun: { stringWidth(text: string): number };

export type Activity = "Ready" | "Editing" | "Running" | "Signing in" | "Needs you" | "Working";
const marks = { Ready: "●", Editing: "✎", Running: "▸", "Signing in": "↗", "Needs you": "↗", Working: "▸" };
const marked = (activity: Activity) => `${marks[activity]} ${activity}`;
const busy = (activity: Activity) => activity !== "Ready" && activity !== "Editing";
export const cancelHint = "Ctrl+C to cancel";

export type Notice = {
  title: string;
  detail: string;
  note?: string;
  tone: "sky" | "mint" | "lilac";
  link?: { url: string; label?: string };
};

export function statusLines(activity: Activity | undefined, access: string, columns: number, icons = false, meter?: Meter) {
  const lines = [activity ? icons ? marked(activity) : activity : ""];
  const gap = icons ? "  " : " | ";
  const context = meter ? meter.contextTokens?.toLocaleString("en-AU") ?? "pending" : "no model";
  const tokens = meter?.totalTokens.toLocaleString("en-AU") ?? "0";
  for (const part of [icons ? `◇ ${access}` : access, `Context: ${context}`, `${icons ? "∑ " : ""}Tokens: ${tokens}`]) {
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
  { title, path, access, savedSignIn, mascot, badge }: { title: string; path: string; access: string; savedSignIn: boolean;
    mascot: string; badge: string }) {
  const paint = (colour: string, bold = false) => `\x1b[${bold ? 1 : 0};38;2;${colour};48;2;${colours.paper}m`;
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
  let width = 0, height = 0, bottom = 0, cursor = "", last = "", menuKey = "";
  let inputRows = 1;
  let shown: Activity | undefined;
  let shownMeter: Meter | undefined;
  let shownProgress: string | undefined;
  let historyEnd: number | undefined;
  let notice: Notice | undefined;
  let welcome = true;
  let worked = false, pose = sitting, badgeAt = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearBody = () => `${at(bodyTop)}\x1b[${bottom - bodyTop + 1}M`;

  function nextPose() {
    pose = shown !== "Working" ? asleep : pose + 1 === asleep ? walkFirst : pose + 1;
    out.write(badgeAt + frames[pose]! + cursor);
    if (shown === "Working") timer = setTimeout(nextPose, 250).unref();
  }

  function replay() {
    const lines = transcript.layout(width);
    const end = Math.min(historyEnd ?? lines.length, lines.length);
    const rows = bottom - bodyTop + 1;
    // Keep the newest row next to the composer; empty space belongs above it.
    let frame = "";
    for (let row = 0; row < rows; row++) {
      const line = lines[end - rows + row] ?? "";
      if (line === (painted[row] ?? "")) continue;
      painted[row] = line;
      frame += `${at(bodyTop + row)}${reset}${clearRow}${line}${row + 1 < rows ? "\n" : ""}`;
    }
    if (frame) out.write(frame + cursor);
  }

  function drawBody() {
    painted.length = 0;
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
    const heading = `${paper}${clearRow}${paint(colours.strongInk, true)} ${title}`;
    out.write(`${bottom ? "" : "\x1b[?1049h"}\x1b[r\x1b[2J${at(1)}${heading}${at(2)}${paper}${clearRow} ${clip(path, columns - 2)}${reset}\x1b[${bodyTop};${end}r${at(bodyTop)}`);
    width = columns;
    height = rows;
    bottom = end;
    last = "";
    shown = undefined;
    drawBody();
    return true;
  }

  function footer(activity: Activity, meter?: Meter, reserve = 0, progress?: string) {
    const columns = out.columns - 2 - reserve;
    const lines = statusLines(activity, access, columns, true, meter);
    if (!busy(activity)) return lines.length <= out.rows - 6 ? lines : [marked(activity)];
    const note = progress ? `${progress} · ${cancelHint}` : cancelHint;
    const hint = Bun.stringWidth(note) <= columns ? note : clip(cancelHint, columns);
    if (lines.length + 1 > out.rows - 6) return [marked(activity), hint];
    lines.push(hint);
    return lines;
  }

  resize(footer("Ready").length);
  return {
    write(text: string, kind: Message = "output", file?: FileCall) {
      if (!text) return;
      if (welcome) {
        welcome = false;
        out.write(clearBody());
      }
      if (transcript.append(kind, text, file)) historyEnd = undefined;
      if (!notice && historyEnd === undefined) replay();
    },
    page(direction: -1 | 0 | 1) {
      if (notice) return;
      if (direction === 0 && historyEnd === undefined) return;
      const count = transcript.layout(width).length;
      const page = bottom - bodyTop + 1;
      const end = direction === 0 ? count : Math.min(count, Math.max(page, (historyEnd ?? count) + direction * page));
      if (end === (historyEnd ?? count)) return;
      historyEnd = end === count ? undefined : end;
      replay();
    },
    draw(activity: Activity, line: string, index: number, suggestions: readonly (readonly [string, string, string])[], meter?: Meter,
      nextNotice?: Notice, progress?: string) {
      const menu = suggestions.slice(0, Math.max(0, Math.min(3, out.rows - 10)));
      const key = menu.map(([name]) => name).join(" ");
      const previousScene = badgeAt ? shown : undefined;
      const bodyChanged = nextNotice !== notice;
      if (bodyChanged) historyEnd = undefined;
      notice = nextNotice;
      worked ||= activity === "Working";
      if (notice) welcome = false;
      const parts = line.split("\n");
      const scene = worked && !notice && out.columns >= 64 && out.rows >= 10 &&
        (activity === "Working" || activity === "Ready") ? activity : undefined;
      const lines = footer(activity, meter, scene ? badgeWidth + 2 : 0, progress);
      if (scene && lines.length === 1) lines.push("");
      const count = Math.max(1, Math.min(parts.length, 4, out.rows - 8 - lines.length - menu.length));
      const repaint = shown !== activity || shownMeter !== meter || shownProgress !== progress || menuKey !== key || inputRows !== count ||
        width !== out.columns || height !== out.rows || Boolean(scene) !== Boolean(badgeAt);
      inputRows = count;
      const resized = repaint && resize(lines.length + menu.length + count - 1);
      if (bodyChanged && !resized) drawBody();
      if (height < 6) { clearTimeout(timer); badgeAt = ""; return; }
      const prefix = busy(activity) ? "" : "▎ ";
      let activeRow = 0, local = index;
      while (activeRow < parts.length - 1 && local > parts[activeRow]!.length) local -= parts[activeRow++]!.length + 1;
      const first = Math.max(0, activeRow - count + 1);
      const views = parts.slice(first, first + count).map((part, i) =>
        inputWindow(part, first + i === activeRow ? local : 0, width - prefix.length - 2));
      const input = views.map(view => view.text).join("\n");
      const composer = bottom + menu.length + 2;
      const next = at(composer + activeRow - first, prefix.length + views[activeRow - first]!.column + 2);
      const inputChanged = input !== last || cursor !== next;
      if (!repaint && !bodyChanged && !inputChanged) return;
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
        `${" ".repeat(Math.max(0, prefix.length - 2))}│ `}${ink}${view.text}${reset}`).join("");
      if (repaint) {
        const rail = `${paint(colours.rail)}${"─".repeat(width)}${reset}`;
        const tag = activity === "Ready" ? colours.mint : activity === "Editing" || activity === "Needs you" ? colours.lilac : colours.sky;
        const phase = marked(activity);
        const list = menu.map(([name, , about], i) => `${at(bottom + 1 + i)}${paper}${clearRow}${i === 0 ? paint(colours.sky, true) + " • " : "   "}${name.padEnd(10)}${paper}${clip(about, width - 14)}${reset}`).join("");
        const statusRow = composer + count + 1;
        badgeAt = scene ? at(statusRow, width - badgeWidth) : "";
        frame = `${list}${at(composer - 1)}${rail}${frame}${at(composer + count)}${rail}` +
          lines.map((text, i) => `${at(statusRow + i)}${paper}${clearRow} ${
            i === 0 ? paint(tag, true) + phase + paper + text.slice(phase.length) : text}${reset}`).join("");
      }
      if (scene && (repaint || pose !== previousPose)) frame += badgeAt + frames[pose]!;
      last = input;
      shown = activity;
      shownMeter = meter;
      shownProgress = progress;
      menuKey = key;
      out.write(`${frame}${cursor}${busy(activity) ? "\x1b[?25l" : "\x1b[?25h"}`);
    },
    close() {
      clearTimeout(timer);
      out.write(`${reset}\x1b[r\x1b[?1049l\x1b[?25h${transcript.plain()}`);
    },
  };
}
