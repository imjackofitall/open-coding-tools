// The pass: no plate leaves on a cook's word. Each slice names a check, a shell command that exits 0
// only when the slice is done. The cook's last step is `pass.ts check KEY`; only a pass writes the done
// file. `pass.ts watch` runs the check again itself: a pass closes the cook's window, a fail tells the
// cook (three tries, then it stops and says so). Every run is a trail row.
//
//   node jstack/executive-chef/pass.ts start KEY     open a cook for slices/KEY.md
//   node jstack/executive-chef/pass.ts check KEY     run KEY's check; PASS writes done/KEY.txt
//   node jstack/executive-chef/pass.ts watch         re-check each finished slice
//
// Under .scratch/orchestration/ (PASS_DIR overrides): pass.txt (`KEY<TAB>check`), slices/KEY.md,
// results/KEY.txt (the cook's one line), done/, verdicts/, trail.md, pass-nodes.txt (`KEY node tries`).

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const O = process.env.PASS_DIR ?? path.join(ROOT, ".scratch/orchestration");
const NODETERM = path.join(process.env.HOME!, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
const read = (f: string) => (existsSync(`${O}/${f}`) ? readFileSync(`${O}/${f}`, "utf8") : "");
const lines = (f: string) => read(f).split("\n").filter(Boolean);
const nodeterm = (...args: string[]) => spawnSync("sh", [NODETERM, ...args], { encoding: "utf8" });
const head = () => spawnSync("git", ["-C", ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout.trim();

const loadNodes = () => new Map(lines("pass-nodes.txt").map((l) => l.split(" ")).map(([k, id, t]) => [k!, { id: id!, tries: Number(t) }]));
// shortcut: start and watch both rewrite pass-nodes.txt; a start in the same instant as a watcher save can be lost. Lock it if that ever bites.
let nodes = loadNodes();
const saveNodes = () => writeFileSync(`${O}/pass-nodes.txt`, [...nodes].map(([k, n]) => `${k} ${n.id} ${n.tries}\n`).join(""));

function trail(key: string, what: string, why: string) {
  if (!read("trail.md")) writeFileSync(`${O}/trail.md`, "| When | Slice | What | Commit | Why |\n|---|---|---|---|---|\n");
  const when = new Date().toLocaleString("sv-SE").slice(0, 16);
  appendFileSync(`${O}/trail.md`, `| ${when} | ${key} | ${what} | ${head()} | ${why.replaceAll("|", "/")} |\n`);
}

/** Runs KEY's check from the repo root and records the verdict. True on a pass. */
function check(key: string, by: string): boolean {
  const cmd = lines("pass.txt").find((l) => l.startsWith(`${key}\t`))?.slice(key.length + 1);
  if (!cmd) throw new Error(`${key} has no check in ${O}/pass.txt`);
  mkdirSync(`${O}/verdicts`, { recursive: true });
  const r = spawnSync("bash", ["-c", cmd], { cwd: ROOT, encoding: "utf8", timeout: 15 * 60_000, maxBuffer: 64 << 20 });
  const ok = r.status === 0;
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd().split("\n").slice(-60);
  writeFileSync(`${O}/verdicts/${key}.txt`, `${ok ? "PASS" : "FAIL"} ${head()} (${by})\n$ ${cmd}\n${out.join("\n")}\n`);
  trail(key, `${ok ? "pass" : "FAIL"} (${by})`, ok ? cmd : (out.at(-1) ?? ""));
  return ok;
}

const [verb, key] = process.argv.slice(2);
if (verb === "start" && key) {
  const brief = `${O}/slices/${key}.md`;
  if (!read(`slices/${key}.md`).includes("pass.ts check"))
    appendFileSync(brief, `\n## Finish\nPut your one-line result in \`${O}/results/${key}.txt\`, then run \`node jstack/executive-chef/pass.ts check ${key}\`. ` +
      `Only a pass writes the done file. On FAIL read \`${O}/verdicts/${key}.txt\`, fix the cause, commit, run it again. Never write the done file yourself or weaken the check.\n`);
  const r = nodeterm("open-terminal", "--cwd", ROOT, "--cmd", `omp --auto-approve --approval-mode yolo --max-cost 10 @${brief}`, "--run-now", "--request-id", `${key}-${Date.now()}`);
  const id = /term-[a-z0-9]+-[a-f0-9]+/.exec(r.stdout + r.stderr)?.[0];
  if (!id) throw new Error(`nodeterm opened no cook for ${key}: ${r.stdout}${r.stderr}`);
  nodeterm("rename", "--node", id, "--title", `${key} ${read(`slices/${key}.md`).split("\n")[0]!.replace(/^# [A-Z0-9-]+:\s*/, "")}`);
  nodes.set(key, { id, tries: 1 });
  saveNodes();
  trail(key, "started", id);
  console.log(`${key} ${id}`);
} else if (verb === "check" && key) {
  const ok = check(key, "cook");
  if (ok) {
    mkdirSync(`${O}/done`, { recursive: true });
    writeFileSync(`${O}/done/${key}.txt`, read(`results/${key}.txt`) || `${key} passed its check\n`);
  }
  console.log(read(`verdicts/${key}.txt`));
  process.exit(ok ? 0 : 1);
} else if (verb === "watch") {
  const seen = new Map<string, number>();
  for (;;) {
    nodes = loadNodes();
    for (const [k, n] of nodes) {
      const done = `${O}/done/${k}.txt`;
      if (n.tries < 0 || !existsSync(done) || seen.get(k) === statSync(done).mtimeMs) continue;
      seen.set(k, statSync(done).mtimeMs);
      if (check(k, "watcher")) {
        nodeterm("close", "--node", n.id);
        console.log(`PASS ${k} | ${read(`done/${k}.txt`).split("\n")[0]} | ${head()}`);
        n.tries = -1;
      } else if (n.tries >= 3) {
        console.log(`STUCK ${k} | failed its check ${n.tries} times | ${O}/verdicts/${k}.txt`);
        n.tries = -1;
      } else {
        rmSync(done);
        nodeterm("send", "--node", n.id, "--text", `The pass ran your check itself and it failed, so ${k} is not done. Output: ${O}/verdicts/${k}.txt. Fix the cause, commit, and run: node jstack/executive-chef/pass.ts check ${k}`);
        console.log(`FAIL ${k} | told its cook | try ${++n.tries}`);
      }
      saveNodes();
    }
    await sleep(15_000);
  }
} else {
  console.error("usage: pass.ts start KEY | check KEY | watch");
  process.exit(2);
}
