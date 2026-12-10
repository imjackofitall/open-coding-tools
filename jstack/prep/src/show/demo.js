#!/usr/bin/env -S bun run --no-install --no-env-file
// A scripted run through the show, for looking at it without touching a repo: every event is made up, nothing
// runs. jstack/prep/src/show/demo.js [--paper=day|night] [--tier=b|c|d|e] [--motion=calm] [--intro=full|short|none]
//   [--fail=7] [--yes] [--speed=2]
import { Events } from "../events.js";
import { attach } from "./index.js";

if (process.versions.bun !== "1.4.5") {
  console.error("The Prep demonstration needs Bun 1.4.5.");
  process.exit(2);
}

const flags = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v = true] = a.replace(/^--/, "").split("=");
  return [k, v];
}));
const speed = Number(flags.speed ?? 1);
const failAt = flags.fail ? Number(flags.fail) : 0;
const events = new Events({ yes: !!flags.yes });
const face = await attach(events, { ...flags, repo: "/nonexistent-demo-repo" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / speed));
const emit = (ev) => events.emit(ev);
const STEPS = ["checks", "checkout", "kitchen", "sync", "gates", "card", "build", "key", "login", "plate"];
let pid = 41000;

async function run(n, cmd, lines, { exit = 0, gap = 30 } = {}) {
  emit({ type: "command", n, cmd, pid: pid++ });
  const t = Date.now();
  for (const text of lines) { await sleep(gap); emit({ type: "line", n, stream: "out", text }); }
  emit({ type: "result", n, cmd, exit, ms: Date.now() - t });
  return exit;
}

async function fail(n, cmd, exit, message, fix) {
  emit({ type: "failed", n, exit, cmd, code: null, message, fix, log: `.scratch/prep/logs/demo/${n}-${STEPS[n - 1]}.log` });
  const again = await events.ask({ id: "retry", n, text: `Step ${n} failed. What now?`, choices: [{ value: "r", label: "retry" }, { value: "q", label: "quit" }], default: "r" });
  return again;
}

emit({ type: "begin", route: "kitchen", oct: "/Users/ben/src/open-coding-tools", dryRun: false, steps: STEPS.map((name, i) => ({ n: i + 1, name, title: name })) });
await sleep(400);
emit({ type: "step", n: 1, name: "checks", title: "checks" });
const probes = [["git --version", "git version 2.47.1"], ["bun --version", "1.4.5"],
  ["jq --version", "jq-1.7.1"], ["bash --version", "GNU bash, version 5.3.3(1)-release"],
  ["uname -s", "Darwin"], ["sw_vers -productVersion", "26.1"], ["id -u", "501"]];
for (const [cmd] of probes) emit({ type: "command", n: 1, cmd, pid: pid++ });
for (const [cmd, out] of probes) {
  await sleep(140);
  emit({ type: "line", n: 1, stream: "out", text: out, cmd });
  emit({ type: "result", n: 1, cmd, exit: 0, ms: 40 });
}
emit({ type: "done", n: 1, ms: 212, summary: "all found" });
emit({ type: "step", n: 2, name: "checkout", title: "checkout" });
await run(2, "git -C ../open-coding-tools rev-parse --short HEAD", ["4218198"]);
await run(2, "git -C ../open-coding-tools branch -r --contains HEAD", ["  origin/main"]);
emit({ type: "done", n: 2, ms: 30, summary: "4218198 on origin/main" });
emit({ type: "step", n: 3, name: "kitchen", title: "kitchen" });
await run(3, "git -C . rev-parse --show-toplevel", ["/Users/ben/src/makersketch"]);
await events.ask({ id: "repo", n: 3, text: "Which kitchen?", choices: [
  { value: "/Users/ben/src/makersketch", label: "~/src/makersketch  not set up" },
  { value: "/Users/ben/src/pantry", label: "~/src/pantry  set up · 0.1.0" },
  { value: "p", label: "type a path" }, { value: "g", label: "git clone from a URL" }], default: "/Users/ben/src/makersketch" });
emit({ type: "done", n: 3, ms: 20, summary: "clean where prep writes" });
emit({ type: "sheet", repo: "/Users/ben/src/makersketch", version: "sha256:1a2b3c4d5e6f", kitchen: "makersketch", chef: "Ben", steps: [
  { n: 1, name: "checks", title: "checks", state: "done", cmds: ["all found"] },
  { n: 2, name: "checkout", title: "checkout", state: "done", cmds: ["4218198 on origin/main"] },
  { n: 3, name: "kitchen", title: "kitchen", state: "done", cmds: ["~/src/makersketch, clean where prep writes"] },
  { n: 4, name: "sync", title: "sync", state: "todo", cmds: ["bun run --no-install --no-env-file ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to . --json"], writes: "212 files" },
  { n: 5, name: "gates", title: "gates", state: "todo", cmds: ["bun run --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code --json"], writes: ".claude/settings.json" },
  { n: 6, name: "card", title: "card", state: "todo", cmds: ["dashboard/bin/dash init --kitchen makersketch --chef Ben --port 3333 --modules overview,git,machine"], writes: "2 files, 1 line" },
  { n: 7, name: "build", title: "build", state: "todo", cmds: ["dashboard/bin/dash install"], writes: "node_modules, .next", network: true },
  { n: 8, name: "key", title: "key", state: "todo", cmds: ["dashboard/bin/dash start"], writes: "a sealed owner key" },
  { n: 9, name: "login", title: "login", state: "todo", cmds: ["dashboard/bin/dash service install"], writes: "a LaunchAgent" },
  { n: 10, name: "plate", title: "plate", state: "todo", cmds: ["on a key, at the end"], writes: "a commit" }] });
await events.ask({ id: "fire", text: "Fire the run sheet?", choices: [{ value: "fire", label: "fire", key: "enter" }, { value: "d", label: "dry run" }], default: "fire" });

const files = Array.from({ length: 212 }, (_, i) => `kitchen/${["hooks", "trail", "cli", "executive-chef"][i % 4]}/file-${i}.sh`);
emit({ type: "step", n: 4, name: "sync", title: "sync" });
await run(4, "bun run --no-install --no-env-file ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to . --json",
  [JSON.stringify({ verb: "sync", exit: 0, ok: true, data: { version: "sha256:1a2b3c4d5e6f", added: files, changed: [], removed: [], unchanged: 0 }, errors: [] })]);
await run(4, "bun run --no-install --no-env-file kitchen/cli/jstack.ts check --kitchen . --json", ['{"verb": "check", "exit": 0, "ok": true, "data": {}, "errors": []}']);
emit({ type: "done", n: 4, ms: 412, summary: "added 212, changed 0, removed 0" });
await sleep(2500);
emit({ type: "step", n: 5, name: "gates", title: "gates" });
await run(5, "bun run --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code --json", ["--- .claude/settings.json", "+++ .claude/settings.json", '+    "PreToolUse": [', '+      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "$CLAUDE_PROJECT_DIR/kitchen/hooks/archive-not-delete.sh" }] },']);
await run(5, "kitchen/hooks/archive-not-delete.sh < git-clean.json", ["refused: git clean deletes; archive it instead"], { exit: 2 });
emit({ type: "done", n: 5, ms: 120, summary: "8 gates wired" });
await sleep(1800);
emit({ type: "step", n: 6, name: "card", title: "card" });
await events.ask({ id: "name", n: 6, text: "Kitchen name", default: "makersketch" });
await events.ask({ id: "chef", n: 6, text: "Chef", default: "Ben" });
await events.ask({ id: "port", n: 6, text: "Port", default: 3333 });
await run(6, "dashboard/bin/dash init --kitchen makersketch --chef Ben --port 3333 --modules overview,git,machine", ["wrote dashboard/dash.config.ts", "  kitchen: \"makersketch\",", "  port: 3333,"]);
emit({ type: "done", n: 6, ms: 90, summary: "dash.config.ts written" });
await sleep(1500);
emit({ type: "step", n: 7, name: "build", title: "build" });
const build = ["$ bun install --no-env-file --frozen-lockfile --ignore-scripts --linker hoisted"];
for (let i = 0; i < 40; i++) build.push(`added ${i * 7 + 3} packages in ${(i * 0.3).toFixed(1)}s`);
build.push("copied ../open-coding-tools/packages/design to node_modules/@open-coding-tools/design", "$ bun run --no-env-file build", "", "> dashboard@0.1.0 build", "> next build", "",
  "   ▲ Next.js 16.0.3", "   Creating an optimized production build ...", " ✓ Compiled successfully in 9.4s", "   Linting and checking validity of types ...",
  "   Collecting page data ...", "   Generating static pages (0/12) ...", " ✓ Generating static pages (12/12)", "   Finalizing page optimization ...", "",
  "Route (app)                                 Size  First Load JS", "┌ ○ /                                     4.2 kB         118 kB", "└ ○ /_not-found                            988 B         103 kB");
if (failAt === 7) {
  await run(7, "dashboard/bin/dash install", build.slice(0, 50), { exit: 2, gap: 60 });
  await fail(7, "dashboard/bin/dash install", 2, "bun run --no-env-file build failed", "cd dashboard && bun run --no-env-file build");
  emit({ type: "end", exit: 1, summary: "step 7 failed", run: null });
} else {
  await run(7, "dashboard/bin/dash install", build, { gap: 90 });
  emit({ type: "done", n: 7, ms: 74000, summary: "built" });
  emit({ type: "step", n: 8, name: "key", title: "key" });
  await events.ask({ id: "start", n: 8, text: "Start the display? Its first start makes the owner key.", choices: [{ value: true, label: "start", key: "enter" }, { value: false, label: "skip" }], default: true });
  await run(8, "dashboard/bin/dash start", ["starting the display on 127.0.0.1:3333", "the display answers on http://127.0.0.1:3333"], { gap: 1200 });
  await run(8, "dashboard/bin/dash status", ["running, pid 51234, http://127.0.0.1:3333"]);
  emit({ type: "note", n: 8, level: "info", text: "key made and sealed to this Mac's Secure Enclave. Prep never saw it" });
  emit({ type: "done", n: 8, ms: 2600, summary: "the display answers on http://127.0.0.1:3333" });
  await sleep(2500);
  emit({ type: "step", n: 9, name: "login", title: "login" });
  const login = await events.ask({ id: "login", n: 9, text: "Start the display at login? It writes ~/Library/LaunchAgents/com.jstack.dash.makersketch.plist, no sudo.", choices: [{ value: false, label: "no" }, { value: true, label: "yes" }], default: false });
  if (login) { await run(9, "dashboard/bin/dash service install", ["installed com.jstack.dash.makersketch"]); emit({ type: "done", n: 9, ms: 300, summary: "on" }); }
  else emit({ type: "skipped", n: 9, why: "you said no" });
  emit({ type: "step", n: 10, name: "plate", title: "plate" });
  const commit = await events.ask({ id: "commit", n: 10, text: "Commit kitchen/ and dashboard/ now?", choices: [{ value: false, label: "no" }, { value: true, label: "commit" }], default: false });
  if (commit) { await run(10, "git commit -m \"Build the kitchen from jstack sha256:1a2b3c4d5e6f\"", ["[main 9f8e7d6] Build the kitchen", " 214 files changed"]); emit({ type: "done", n: 10, ms: 400, summary: "committed" }); }
  else emit({ type: "skipped", n: 10, why: "you said no" });
  emit({ type: "end", exit: 0, summary: "plated", run: ".scratch/prep/runs/demo.json" });
}
await face.close();
process.exit(0);
