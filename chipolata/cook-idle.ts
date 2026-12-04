import { once } from "node:events";
import { chipIdleDelay, sleepingChip, terminalPalette } from "./screen.ts";

const { stdin, stdout } = process;
if (stdin.isTTY && stdout.isTTY) {
  const palette = terminalPalette(true);
  const size = { columns: stdout.columns, rows: stdout.rows };
  const timer = palette && setTimeout(() => {
    // The worker's screen is still in the terminal. Only replace its mascot, never replay the receipt.
    if (stdout.columns === size.columns && stdout.rows === size.rows) stdout.write(sleepingChip(size, palette));
  }, chipIdleDelay).unref();
  stdin.resume();
  try { await once(process, "SIGINT"); }
  finally { clearTimeout(timer || undefined); stdin.pause(); }
}
