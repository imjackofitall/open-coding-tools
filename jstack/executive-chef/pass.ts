// The pass: a slice is done when its own check passes twice, once run by its cook and once by the watcher.
// Each slice is one JSON file under .scratch/orchestration/pass/; trail.md there is for people, never read.
//
//   node jstack/executive-chef/pass.ts start KEY '<check>'   open a cook for slices/KEY.md
//   node jstack/executive-chef/pass.ts check KEY '<result>'  the cook's last step
//   node jstack/executive-chef/pass.ts watch                 re-run each check a cook passed

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type Run = { ok: boolean; by: "cook" | "watcher"; commit: string; at: string };
type Slice = { check: string; node?: string; result?: string; last?: Run; watcherFails: number };

const ROOT = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const ORDERS = process.env.PASS_DIR ?? path.join(ROOT, ".scratch/orchestration");
const DIR = path.join(ORDERS, "pass");
const NODETERM = path.join(process.env.HOME!, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");

const load = (key: string): Slice => JSON.parse(readFileSync(`${DIR}/${key}.json`, "utf8"));
const save = (key: string, slice: Slice) => writeFileSync(`${DIR}/${key}.json`, `${JSON.stringify(slice, null, 2)}\n`);
const nodeterm = (...args: string[]) => spawnSync("sh", [NODETERM, ...args], { encoding: "utf8" }).stdout;

function run(key: string, slice: Slice, by: Run["by"]): Slice {
  const r = spawnSync("bash", ["-c", slice.check], { cwd: ROOT, encoding: "utf8", timeout: 15 * 60_000, maxBuffer: 64 << 20 });
  writeFileSync(`${DIR}/${key}.log`, `$ ${slice.check}\n${r.stdout}${r.stderr}`);
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  const last: Run = { ok: r.status === 0, by, commit, at: new Date().toLocaleString("sv-SE") };
  appendFileSync(`${DIR}/trail.md`, `| ${last.at} | ${key} | ${by} | ${last.ok ? "pass" : "FAIL"} | ${commit} |\n`);
  return { ...slice, last, watcherFails: slice.watcherFails + Number(by === "watcher" && !last.ok) };
}

const [verb, key, arg] = process.argv.slice(2);
mkdirSync(DIR, { recursive: true });

if (verb === "start" && key && arg) {
  const finish = `When the work is done, run: node jstack/executive-chef/pass.ts check ${key} '<your one-line result>'. Only a pass counts; on a fail read ${DIR}/${key}.log, fix the cause and run it again. Never change the check.`;
  const opened = nodeterm("open-terminal", "--cwd", ROOT, "--cmd", `omp --auto-approve --approval-mode yolo --max-cost 10 @${ORDERS}/slices/${key}.md ${JSON.stringify(finish)}`, "--run-now");
  const node = opened.match(/term-\S+/)?.[0];
  if (!node) throw new Error(`nodeterm opened no cook for ${key}: ${opened}`);
  nodeterm("rename", "--node", node, "--title", key);
  save(key, { check: arg, node, watcherFails: 0 });
  console.log(`${key} ${node}`);
} else if (verb === "check" && key) {
  const slice = { ...run(key, load(key), "cook"), result: arg };
  save(key, slice);
  console.log(`${slice.last!.ok ? "PASS" : "FAIL"}: ${DIR}/${key}.log`);
  process.exit(slice.last!.ok ? 0 : 1);
} else if (verb === "watch") {
  for (;;) {
    const waiting = readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    for (const k of waiting) {
      const before = load(k);
      if (before.last?.by !== "cook" || !before.last.ok) continue;
      const after = run(k, before, "watcher");
      save(k, after);
      if (after.last!.ok) {
        if (after.node) nodeterm("close", "--node", after.node);
        console.log(`PASS ${k} | ${after.result ?? ""} | ${after.last!.commit}`);
      } else if (after.watcherFails >= 3) {
        console.log(`STUCK ${k} | ${DIR}/${k}.log`);
      } else {
        if (after.node) nodeterm("send", "--node", after.node, "--text", `Your check failed when the pass re-ran it, so ${k} is not done. See ${DIR}/${k}.log, fix it and run the check again.`);
        console.log(`FAIL ${k} | sent back`);
      }
    }
    await sleep(15_000);
  }
} else {
  console.error("usage: pass.ts start KEY '<check>' | check KEY '<result>' | watch");
  process.exit(2);
}
