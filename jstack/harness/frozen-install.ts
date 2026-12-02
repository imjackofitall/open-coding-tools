import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import manifest from "../../package.json" with { type: "json" };

if (`bun@${process.versions.bun}` !== manifest.packageManager) {
  console.error(`Frozen install needs ${manifest.packageManager}; Bun version: ${process.versions.bun ?? "not running Bun"}.`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--dry-run")) {
  console.error("Usage: bun run install:frozen [--dry-run]");
  process.exit(1);
}

// Bun can migrate another lock in memory, or install without one, even in frozen mode.
if (!existsSync("bun.lock")) {
  console.error("Frozen install needs bun.lock in the current directory.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  "install", "--frozen-lockfile", "--ignore-scripts", "--linker", "hoisted", ...args,
], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
