import { chatBounds, standardPaneRows } from "../../../chipolata/native/tests/screen-consistency.ts";
import { screenStatus } from "../../../chipolata/native/tests/screen-status.ts";
import { createScreen, encodeScreen, withChip, type Cell, type ChipSlot } from "../../../packages/design/kit/terminal-screen.ts";

const canvas = createScreen(1, 1).cells[0][0].bg;
const swatch = createScreen(1, 1);
swatch.put(0, 0, " ", { bg: "PAPER" });
const paper = swatch.cells[0][0].bg;

const rowText = (row: Cell[]) => row.map((cell) => cell.text).join("");

function paintDesign(name: string, cells: Cell[][], chip: ChipSlot, { role, model }: { role: string; model?: string }) {
  for (let y = 0; y < 2; y++) for (const cell of cells[y]) cell.bg = paper;
  const cols = cells[0].length;
  const narrow = cols < 60;
  const fill = { fg: "TEXT", bg: "PAPER" } as const;
  if (narrow && chip.row + 1 === cells.length) {
    const bottom = createScreen(cols, 1);
    bottom.put(0, 0, " ".repeat(cols), fill);
    // The cook's third strip row takes a vacant chat row, not a transcript line.
    const { top, first, last, bottom: chatEnd } = chatBounds(cells, canvas);
    if (first) cells.splice(top, 1);
    else if (top + last + 1 < chatEnd) cells.splice(chatEnd - 1, 1);
    else throw new Error("The cook pane has no space to reserve a third strip row");
    cells.push(bottom.cells[0]);
    chip.row--;
  }
  const y = chip.row - 1;
  const usage = rowText(cells[y]).match(/\b[\d.]+[km]? tokens(?: · \$[\d.]+)?/i)?.[0];
  const rail = cells[y].findLastIndex((cell) => cell.text === "│");
  const { state, label, fg, bg } = screenStatus(name);
  const lead = ` ${label} · ${role}`;
  const usageEnd = narrow ? cols - 1 : cols - 22;
  const usageStart = usageEnd - (usage?.length ?? 0);
  if (lead.length > (!narrow && usage ? usageStart - 1 : rail))
    throw new Error(`${name}: status and scope cannot fit before the meter or rail`);

  const strip = createScreen(cols, 3);
  strip.put(0, 0, lead.padEnd(rail), fill);
  strip.put(0, 1, label, { fg, bg, bold: true });
  if (usage) strip.put(narrow ? 2 : 0, usageStart, usage, { fg: "QUIET", bg: "PAPER" });
  for (let x = 0; x < rail; x++) cells[y][x] = strip.cells[0][x];
  if (narrow && usage) {
    const context = rowText(cells[y + 1]).match(/Context <?\d+%/)?.[0];
    const detail = [context, model].filter(Boolean).join(" · ");
    if (detail.length + 1 > rail) throw new Error(`${name}: context and model do not fit the strip`);
    strip.put(1, 0, ` ${detail}`.padEnd(rail), fill);
    for (let x = 0; x < rail; x++) cells[y + 1][x] = strip.cells[1][x];
  }
  if (cells[y + 2]) {
    const count = role === "Executive chef" ? (name.startsWith("opening-") ? "2 working · 1 needs you · 0 parked" : "0 working · 0 needs you · 0 parked") : "";
    const cancel = state === "working" && rowText(cells[y + 2]).includes("⌃C") ? "⌃C to cancel" : "";
    const left = [count, cancel].filter(Boolean).join(" · ");
    const limit = narrow && usage ? usageStart : cols;
    strip.put(2, 0, " ".repeat(limit), fill);
    if (left.length + 1 <= limit) strip.put(2, 0, ` ${left}`, fill);
    else {
      strip.put(2, 0, ` ${count}`, fill);
      const hint = createScreen(cols, 1);
      const start = cols - cancel.length - 1;
      hint.put(0, start, cancel, { fg: "QUIET", bg: "PAPER" });
      cells[y - 2].splice(start, cancel.length, ...hint.cells[0].slice(start, cols - 1));
    }
    strip.put(2, cols - 1, " ", fill);
    cells[y + 2] = strip.cells[2];
  }
}

export function designScreen(name: string, cells: Cell[][], chip: ChipSlot, status: { role: string; model?: string }) {
  paintDesign(name, cells, chip, status);
  const { top, bottom, first, last, rows } = chatBounds(cells, canvas);
  const content = cells.slice(top + first, top + last + 1);
  const free = rows - (top + cells.length - bottom + content.length);
  const leading = rows > standardPaneRows ? 1 : Math.min(first, free, 1);
  const blank = createScreen(cells[0].length, 1).cells[0];
  chip.row += rows - cells.length;
  cells.splice(top, bottom - top, ...Array<Cell[]>(leading).fill(blank), ...content,
    ...Array<Cell[]>(free - leading).fill(blank));
  return withChip(encodeScreen(cells), chip);
}
