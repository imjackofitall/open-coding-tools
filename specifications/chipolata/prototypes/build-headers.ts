// From the repository root, build the native binary then run `bun specifications/chipolata/prototypes/build-headers.ts`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { captureScreens } from "../../../chipolata/capture-screen.ts";
import { contentScenes } from "../../../chipolata/native/tests/screen-content.ts";
import { stateScenes } from "../../../chipolata/native/tests/screen-states.ts";
import { readTerminalScreen, type Cell } from "../../../packages/design/kit/terminal-screen.ts";
import { designScreen } from "./header.ts";

const text = (row: Cell[]) => row.map((cell) => cell.text).join("");

function welcome(cells: Cell[][], narrow: boolean, hints: Cell[][]) {
  if (narrow) {
    // Native Ghostty keeps the sitting art but suppresses the hints at this width.
    // Place the Wide hints below the same art, leaving a blank row between.
    for (const [i, hint] of hints.entries()) cells[12 + i].splice(2, hint.length, ...hint);
    return;
  }
  const side = 36;
  for (const row of cells.slice(2, 11)) {
    const line = text(row.slice(side)).trimEnd();
    if (line === "dev-guidance") {
      for (const cell of row.slice(side, side + line.length)) {
        cell.text = " ";
        cell.bold = false;
        cell.fg = row[side - 1].fg;
      }
    } else if (line.startsWith("ChatGPT sign-in saved") || line.startsWith("/help")) {
      hints.push(row.slice(side, side + line.length));
    }
  }
  if (hints.length !== 2) throw new Error("Expected the native welcome sign-in and help lines");
}

const binary = process.argv[2] ?? fileURLToPath(new URL("../../../chipolata/native/target/debug/chipolata", import.meta.url));
const figures = [...contentScenes, ...stateScenes];
const hints: Cell[][] = [];
await captureScreens(binary, ["launch", "working", ...figures], (name, cols, rows, source) => {
  const { cells, chip } = readTerminalScreen(source, cols, rows);
  if (!chip) throw new Error(`${name}: Ghostty capture has no Chip placement`);
  if (name.startsWith("launch-")) welcome(cells, cols < 64, hints);
  const role = figures.find((figure) => name.startsWith(`${figure.name}-`))?.config?.access ?? "Read-only";
  writeFileSync(new URL(`${name}.ansi`, import.meta.url), designScreen(name, cells, chip, { role, model: "gpt-6.2-sol" }));
});
