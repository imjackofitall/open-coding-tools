// Explicit live collection. Extraction, typography and comparison stay in Go.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function main(args) {
  const [binary, markdown = fileURLToPath(new URL("../../chefs/index.md", import.meta.url))] = args;
  if (!binary || args.length > 2) throw new Error("usage: bun run --no-install --no-env-file live.js /path/to/quotes [chefs.md]");
  const work = mkdtempSync(join(tmpdir(), "quotes-live-"));
  const snapshot = join(work, "chefs.md");
  try {
    // Compare the same Markdown that named the sources before any network wait.
    copyFileSync(markdown, snapshot);
    const sources = spawnSync(binary, ["--sources", snapshot], {
      encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
    });
    if (sources.error) throw sources.error;
    if (sources.status !== 0) return sources.status ?? 1;

    const captures = Object.create(null);
    for (const url of sources.stdout.split("\n").slice(0, -1)) {
      const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (open-coding-tools quote check)" } });
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}; the source cannot be read, so nothing is checked`);
      captures[url] = await res.text();
    }
    const result = spawnSync(binary, ["--replay", "-", snapshot], {
      input: JSON.stringify(captures), stdio: ["pipe", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
