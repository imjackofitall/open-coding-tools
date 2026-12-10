// From the repository root, build the native binary then run `bun specifications/chipolata/prototypes/build-refusal.ts`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { captureScreens } from "../../../chipolata/capture-screen.ts";
import { createScreen, readTerminalScreen } from "../../../packages/design/kit/terminal-screen.ts";
import { terminalRoles } from "../../../packages/design/kit/terminal.ts";
import { designScreen } from "./header.ts";

const roles = terminalRoles();
function luminance(rgb: string): number {
  return rgb.split(";").reduce((sum, value, i) => {
    const c = Number(value) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  }, 0);
}

for (const [a, b, minimum] of [
  ["ON_ACCENT", "ROSE", 4.5],
  ["EDGE", "CANVAS", 3],
  ["ROSE", "EDGE", 3],
] as const) {
  const [lo, hi] = [luminance(roles[a]), luminance(roles[b])].sort((x, y) => x - y);
  const contrast = (hi + .05) / (lo + .05);
  const label = `${a} against ${b}: ${contrast.toFixed(2)}:1`;
  if (contrast < minimum) throw new Error(`${label} is below ${minimum}:1`);
  console.log(label);
}

const binary = process.argv[2] ?? fileURLToPath(new URL("../../../chipolata/native/target/debug/chipolata", import.meta.url));
await captureScreens(binary, ["refusal"], (name, cols, rows, source) => {
  const { cells, chip } = readTerminalScreen(source, cols, rows);
  if (!chip) throw new Error(`${name}: Ghostty capture has no Chip placement`);
  const text = cells.map((row) => row.map((cell) => cell.text).join("").trim());
  const reminder = text.findIndex((line) => line.startsWith("· Todo reminder:"));
  if (reminder < 0) throw new Error(`${name}: could not find the checklist reminder`);
  if (!text[reminder].endsWith("finishing.")) {
    const wrapped = createScreen(cols, 2);
    wrapped.put(0, 1, "· Todo reminder: review the open items");
    wrapped.put(1, 3, "before finishing.");
    cells.splice(reminder, 2, ...wrapped.cells);
  }
  const top = text.indexOf("◆ Refusal");
  const end = text.indexOf("", top + 1);
  if (top < 0 || end < 0 || !text.slice(top + 1, end).some((line) => line.startsWith("Next: "))) {
    throw new Error(`${name}: could not find a complete Refusal card`);
  }
  const card = createScreen(cols, end - top + 1);
  const lines = ["◆ Refusal", "One checklist item is still open.", "Next: Choose a time for the tea break."];
  for (const [y, line] of lines.entries()) {
    card.put(y, 1, (" " + line).padEnd(cols - 2), { fg: "ON_ACCENT", bg: "ROSE", bold: y === 0 });
  }
  // Use the first half of the existing separator row for the lip.
  card.put(lines.length, 1, "▀".repeat(cols - 2), { fg: "EDGE", bg: "CANVAS" });
  for (const [y, row] of card.cells.entries()) {
    const original = cells[top + y];
    row[0] = original[0];
    row[cols - 1] = original[original.length - 1];
  }
  cells.splice(top, card.cells.length, ...card.cells);
  const filename = name.replace("refusal-", "refusal-card-") + ".ansi";
  writeFileSync(new URL(filename, import.meta.url), designScreen(filename, cells, chip, {
    role: "Read-only", model: "gpt-6.2-sol",
  }));
});
