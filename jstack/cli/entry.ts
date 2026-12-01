// Whether a module is the script node was asked to run, so a file that is both a library and a command runs its
// main only as the command.
//
// Requirement: CLI-1 A jstack script runs from any path to it
// A jstack script SHALL run its main when node runs it by any path to it, a path through a symlink included (/tmp on
// macOS, a symlinked checkout), and MUST NOT run it when it is imported. Node gives import.meta.url as the module's
// real path but process.argv[1] as typed, so the two are compared as real paths.
// Scenario: WHEN jstack.ts, trail.ts and measure.ts are run through a symlinked jstack folder THEN each answers as it does from its real path, never silently with exit 0.
// Relied on: CLI-1 jstack's scripts run through a symlinked path
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** True when `url` (the caller's import.meta.url) is the script node is running. */
export function isMain(url: string): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  // argv[1] need not be a file: `node -` reads the script from stdin.
  try {
    return fs.realpathSync(arg) === fileURLToPath(url);
  } catch {
    return false;
  }
}
