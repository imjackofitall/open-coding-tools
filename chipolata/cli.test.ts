import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { sketchbookDark } from "../packages/design/kit/terminal.ts";
import { openHost } from "./host.ts";

declare const Bun: {
  spawn(cmd: string[], options: { cwd: string; env: NodeJS.ProcessEnv;
    terminal: { cols: number; rows: number; data(terminal: unknown, chunk: Uint8Array): void } }): {
    exited: Promise<number>; exitCode: number | null; signalCode: NodeJS.Signals | null; kill(): void;
    terminal: { close(): void; resize(columns: number, rows: number): void; write(text: string): void };
  };
};

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64", timeout: 8_000 };

const mascotRows = (paper: string) => readFileSync(new URL("../jstack/mascot/term/status.ans", import.meta.url), "utf8")
  .replaceAll("\x1b[39m", `\x1b[38;2;${paper}m`).replaceAll("\x1b[49m", `\x1b[48;2;${paper}m`).trimEnd().split("\n");

function fixture(t: TestContext) {
  const workspace = mkdtempSync("/private/tmp/chipolata-terminal-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return workspace;
}

function terminal(t: TestContext, workspace: string, { write = false, columns = 100, rows = 28, noColour = false, bin, preload, home = fixture(t), resume, task, check, grant = [], nodeterm, pixelBadge, trust = false, reduceMotion = false }: {
  write?: boolean; columns?: number; rows?: number; noColour?: boolean; bin?: string; preload?: string; home?: string; resume?: string;
  task?: string; check?: string; grant?: readonly string[]; nodeterm?: string; pixelBadge?: string; trust?: boolean; reduceMotion?: boolean;
} = {}) {
  const output = new EventEmitter();
  const utf8 = new TextDecoder();
  let raw = "", offset = 0;
  const cmd = [process.execPath, "--config=/dev/null", "--no-env-file", "--no-install",
    ...(preload ? ["--preload", preload] : []), cli, ...(write ? ["--write"] : trust || grant.includes("--allow-write") ? [] : ["--read-only"]),
    ...(resume ? ["--resume", resume] : []), ...(task ? ["--task", task] : []), ...(check ? ["--check", check] : []), ...grant];
  const child = Bun.spawn(cmd, {
    cwd: workspace,
    env: { ...process.env, HOME: home, TERM: "xterm-256color", COLORTERM: "truecolor", NO_COLOR: noColour ? "1" : "", REDUCE_MOTION: reduceMotion ? "1" : "",
      NODETERM_NODE_ID: nodeterm, CHIPOLATA_PIXEL_BADGE: pixelBadge,
      PATH: bin ? `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}` : process.env.PATH, OPENAI_API_KEY: "must-not-reach-codex" },
    terminal: { cols: columns, rows, data(_, chunk) {
      raw += utf8.decode(chunk, { stream: true });
      output.emit("data");
    } },
  });
  const closed = child.exited.then(code => [code, child.signalCode] as const);
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await closed;
    child.terminal.close();
  });
  const screen = () => stripVTControlCharacters(raw.replace(/\x1b[78]/g, "")).replaceAll("\r", "");
  const send = (input: string) => { child.terminal.write(input); };
  let resize: { offset: number; columns: number; rows: number } | undefined;
  function narrow(next: number, height = rows) {
    resize = { offset: raw.length, columns: next, rows: height };
    child.terminal.resize(next, height);
  }
  async function see(text: string | RegExp) {
    try {
      const signal = AbortSignal.timeout(2_000);
      for (;;) {
        const found = screen().slice(offset).match(typeof text === "string" ? new RegExp(RegExp.escape(text)) : text);
        if (found?.index !== undefined) {
          offset += found.index + found[0].length;
          return found;
        }
        if (child.exitCode !== null) throw new Error(`Exited ${child.exitCode}`);
        await once(output, "data", { signal });
      }
    } catch (e) {
      throw new Error(`Waiting for ${text}: ${e}\n${screen()}`);
    }
  }
  async function seeFrame(row: string, after: number) {
    const signal = AbortSignal.timeout(2_000);
    while (!raw.includes(row, after)) await once(output, "data", { signal });
  }
  async function line(input: string, output: string | RegExp) {
    send(`${input}\r`);
    const found = await see(output);
    await see(noColour ? "Ask: " : "▎ ");
    return found;
  }
  async function capture(name: string) {
    const dir = process.env.CHIPOLATA_VISUAL_DIR;
    if (!dir) return;
    const signal = AbortSignal.timeout(2_000);
    for (;;) {
      const position = /\x1b\[(\d+);(\d+)H(?:\x1b\[\?25([hl]))?$/.exec(raw.slice(-32));
      if (position && Number(position[1]) >= rows - 5 && (Number(position[2]) >= 4 || position[3] === "l")) break;
      await once(output, "data", { signal });
    }
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ columns, rows, ansi: raw, resize }));
  }
  return { send, see, seeFrame, line, screen, capture, narrow, raw: () => raw, closed };
}

function expectReadableStatus(raw: string, text: string | RegExp) {
  const line = raw.split(/\n|\x1b8|\x1b\[\d+;\d+H/).find((line) => {
    const visible = stripVTControlCharacters(line).trim();
    return typeof text === "string" ? visible.endsWith(text) : text.test(visible);
  });
  assert.ok(line, `Missing status: ${text}`);
  const paints = [...line.matchAll(/\x1b\[(?:[01];)?38;2;(\d+);(\d+);(\d+);48;2;(\d+);(\d+);(\d+)m/g)];
  assert.ok(paints.length >= 2, "state and details both specify a foreground and background");
  function luminance(rgb: string[]) {
    const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
      const s = Number(channel) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const paint of paints) {
    const fg = luminance(paint.slice(1, 4)), bg = luminance(paint.slice(4, 7));
    const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    assert.ok(ratio >= 4.5, `Status contrast ${ratio.toFixed(2)}:1 for ${text}`);
  }
}

test("the terminal exposes missing anchors for a same-tag retry and refuses changes made during a draft", mac, async (t) => {
  const workspace = fixture(t);
  const path = join(workspace, "work.txt");
  writeFileSync(path, "keep\r\nsecond\r\nthird");
  writeFileSync(join(workspace, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  writeFileSync(join(workspace, "preload.ts"), "process.exit(86)\n");
  const app = terminal(t, workspace, { write: true });
  await app.see("∑ Tokens: 0");
  expectReadableStatus(app.raw(), "● Ready  ◇ Write access  Context: no model  ∑ Tokens: 0");
  const [, tag] = await app.line("/read work.txt:1-1", /work\.txt#(\d+) · lines 1-1 of 3/);
  const edit = `/edit work.txt#${tag} 2-3`;
  const refusalStart = app.raw().length;
  app.send(`${edit}\r`);
  await app.see("◆ Refusal");
  await app.see("Refused [anchors-unseen]");
  await app.see(`work.txt#${tag} · lines 2-3 of 3`);
  await app.see(/2:[A-F0-9]{4} second +▌\n +3:[A-F0-9]{4} third/);
  await app.see("Next: Review the returned lines, then retry the same edit.");
  const card = app.raw().slice(refusalStart);
  const { rose, ink, lilac } = sketchbookDark();
  for (const [label, tint] of [["Refused [anchors-unseen]", rose], ["2:", ink], ["Next:", lilac]])
    assert.ok(card.includes(`\x1b[38;2;${tint}m${label}`), `${label} should use coloured text`);
  assert.ok(card.includes(`\x1b[38;2;${rose}m▌`) && card.includes(`\x1b[38;2;${rose}m▀▀`),
    "The refusal shadow is rose at the side and bottom");
  await app.see("▎ ");
  assert.equal(readFileSync(path, "utf8"), "keep\r\nsecond\r\nthird");
  app.send(`/edit work.txt#${tag} 2:0000\r`);
  await app.see("Refused [anchor-mismatch]");
  await app.see(/2:[A-F0-9]{4} second/);
  await app.see("▎ ");
  await app.line(edit, `Editing work.txt#${tag}`);
  const editingStatus = "✎ Editing  ◇ Write access  Context: no model  ∑ Tokens: 0";
  await app.see(editingStatus);
  expectReadableStatus(app.raw(), editingStatus);
  app.send("new second\r//save\r/save\r");
  await app.see("Edited work.txt");
  await app.see("▎ ");
  assert.equal(readFileSync(path, "utf8"), "keep\r\nnew second\r\n/save");

  app.send(`${edit}\r`);
  await app.see("Refused [stale-snapshot]");
  const [, fresh] = await app.see(/work\.txt#(\d+) · lines 2-3 of 3/);
  assert.notEqual(fresh, tag);
  await app.see("▎ ");
  await app.line(`/edit work.txt#${fresh} 2`, `Editing work.txt#${fresh}`);
  writeFileSync(path, "concurrent\r\nupdate\r\n");
  app.send("must not save\r/save\r");
  await app.see("Refused [stale-snapshot]: File changed while you edited");
  await app.see(/2:[A-F0-9]{4} update/);
  await app.see("▎ ");
  assert.equal(readFileSync(path, "utf8"), "concurrent\r\nupdate\r\n");
  await app.line("/new notes.txt", "Creating notes.txt");
  app.send("discard this\r/cancel\r");
  await app.see("Draft discarded");
  await app.see("▎ ");
  assert.throws(() => readFileSync(join(workspace, "notes.txt")), { code: "ENOENT" });
  await app.line("/new notes.txt", "Creating notes.txt");
  app.send("created\r/save\r");
  await app.see("Created notes.txt");
  await app.see("▎ ");
  assert.equal(readFileSync(join(workspace, "notes.txt"), "utf8"), "created\n");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("the read-only terminal streams a confined command, cancels it and can run the next one", mac, async (t) => {
  const workspace = fixture(t);
  const path = join(workspace, "work.txt");
  writeFileSync(path, "unchanged\n");
  const app = terminal(t, workspace);
  await app.see("▎ ");
  await app.see("● Ready  ◇ Read-only  Context: no model  ∑ Tokens: 0");
  await app.line("/edit work.txt#1 1", /Refused \[read-only\].*▌\n +Next: Use \/grant PATH/);
  app.send("/run printf '%s%s\\n' 'stream-' 'marker'; /bin/sleep 10; printf '%s%s\\n' 'end-' 'marker'\r");
  await app.see("⌃C to cancel");
  await app.see("stream-marker");
  expectReadableStatus(app.raw(), "▸ Running  ◇ Read-only  Context: no model  ∑ Tokens: 0");
  app.send("\x03");
  await app.see("Refused [command-cancelled]");
  await app.see("▎ ");
  await app.line("/run printf blocked > work.txt", /Command exited [1-9]/);
  await app.line("/run /bin/cat work.txt", /unchanged[\s\S]*Command passed/);
  assert.equal(readFileSync(path, "utf8"), "unchanged\n");
  assert.doesNotMatch(app.screen(), /end-marker/);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("the full-height composer keeps a long input editable between full-width rules", mac, async (t) => {
  const workspace = fixture(t);
  const app = terminal(t, workspace, { write: true });
  await app.see("∑ Tokens: 0");
  const rule = "─".repeat(100);
  assert.match(app.raw(), new RegExp(`\\x1b\\[23;1H[^\\n]*${rule}[^\\n]*\\x1b\\[24;1H[^\\n]*▎ [^\\n]*\\x1b\\[25;1H[^\\n]*${rule}[^\\n]*\\x1b\\[26;1H`));
  await app.line("/new input.txt", "Creating input.txt");
  const long = "unbroken-text-".repeat(10) + "界";
  app.send(`${long}\x01start-\x05-end\r/save\r`);
  await app.see("Created input.txt");
  assert.equal(readFileSync(join(workspace, "input.txt"), "utf8"), `start-${long}-end\n`);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("long composer lines wrap at words without inserting newlines into the draft", mac, async t => {
  const workspace = fixture(t);
  const app = terminal(t, workspace, { columns: 38, write: true });
  await app.see("▎ ");
  await app.line("/new draft.txt", "Creating draft.txt");
  const text = "alpha bravo charlie delta echo foxtrot golf hotel india juliett";
  app.send(`\x1b[200~${text}\x1b[201~`);
  await app.see("▎ alpha bravo charlie delta echo");
  await app.see("│ foxtrot golf");
  app.send("\x01start \x05 end\r/save\r");
  await app.see("Created draft.txt");
  assert.equal(readFileSync(join(workspace, "draft.txt"), "utf8"), `start ${text} end\n`);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("update badges count lines beyond the shortened diff preview", mac, async t => {
  const workspace = fixture(t);
  const app = terminal(t, workspace, { write: true });
  await app.see("▎ ");
  await app.line("/new long.txt", "Creating long.txt");
  const lines = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`);
  app.send(`${lines.join("\r")}\r/save\r`);
  await app.see("Created long.txt. [+14/−0]");
  await app.see("… more added lines");
  await app.see("▎ ");
  assert.equal(readFileSync(join(workspace, "long.txt"), "utf8"), `${lines.join("\n")}\n`);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("a submitted prompt reflows without clipping when its terminal narrows", mac, async t => {
  const app = terminal(t, fixture(t));
  await app.see("∑ Tokens: 0");
  await app.line("NIMBUS saffron quokka acacia basalt driftwood plum indigo river valley paper kangaroo obsidian chimney", "Refused [model-unavailable]");
  app.narrow(57);
  await app.see("─".repeat(57));
  await app.see("∑ Tokens: 0");
  await app.capture("resized-prompt");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("a pane that starts short redraws the full composer immediately when it grows", mac, async t => {
  const app = terminal(t, fixture(t), { columns: 60, rows: 7 });
  await app.see("Chipolata");
  app.narrow(62, 19);
  await app.seeFrame(`\x1b[16;1H`, app.raw().lastIndexOf("Chipolata"));
  await app.see("─".repeat(62));
  await app.see("∑ Tokens: 0");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("the wheel keeps the header pinned and a plain drag copies older chat", mac, async (t) => {
  const app = terminal(t, fixture(t));
  await app.see("Chipolata");
  await app.see("▎ ");
  await app.line("/run printf 'early-%s\\n' line; for i in {1..18}; do printf 'abcdefghij'; done; printf ' wrapped-end\\n'; for i in {1..24}; do echo \"$i\"; done; printf 'final-%s\\n' line", "Command passed");
  const before = app.raw().length;
  app.send("\x1b[<64;8;9M".repeat(10));
  app.send("draft-held");
  await app.see("early-line");
  await app.see("▎ draft-held");
  const scrolled = app.raw().slice(before);
  assert.doesNotMatch(scrolled, /Chipolata|\x1b\[1;1H|\x1b\[2J/);
  const row = Array.from(scrolled.matchAll(/\x1b\[(\d+);1H\x1b\[0m\x1b\[2K early-line/g)).at(-1)?.[1];
  assert.ok(row, "early chat should appear below the fixed header");
  app.send(`\x1b[<0;11;${row}M\x1b[<32;2;${row}M\x1b[<0;2;${row}m`);
  await app.seeFrame(`\x1b]52;c;${Buffer.from("early-line").toString("base64")}\x07`, before);
  await app.capture("scrollback");
  app.send("\x1b[<65;8;9M".repeat(10));
  await app.see("final-line");
  app.send("\x1b[5~");
  await app.see("early-line");
  app.send("\x1b[6~");
  await app.see("final-line");
  app.send("\x15/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("startup shows the dog in a normal pane and keeps the prompt clear when the art cannot fit", mac, async (t) => {
  const workspace = fixture(t);
  const startup = readFileSync(new URL("../jstack/mascot/term/sitting.ans", import.meta.url), "utf8");
  for (const [columns, rows, fits] of [[75, 21, true], [24, 20, false], [75, 12, false]] as const) {
    const app = terminal(t, workspace, { columns, rows });
    await app.see("Chipolata");
    await app.see(workspace.slice(0, columns - 2));
    await app.see("∑ Tokens: 0");
    assert.doesNotMatch(app.screen(), /Tab completes|PgUp\/PgDn/);
    assert.equal(app.raw().replaceAll("\r", "").includes(startup), fits);
    if (fits) await app.capture("startup");
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

test("slash suggestions describe real commands and Tab completes without executing", mac, async (t) => {
  const app = terminal(t, fixture(t));
  await app.see("▎ ");
  app.send("/sta");
  await app.see(/• \/status\s+Show access, model context and token usage/);
  app.send("\t");
  await app.see("▎ /status ");
  assert.doesNotMatch(app.screen(), /Ready \| Read-only \| Context: no model/);
  app.send("\r");
  await app.see("Read-only | Context: no model | Tokens: 0");
  assert.doesNotMatch(app.screen(), /Ready \| Read-only \| Context: no model/);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("a narrow NO_COLOR terminal keeps the full status without repeated announcements", mac, async (t) => {
  const app = terminal(t, fixture(t), { columns: 24, noColour: true });
  const ready = "Ready | Read-only\nContext: no model\nTokens: 0\n";
  await app.see(ready);
  await app.see("Ask: ");
  await app.line("/help", "Commands\n");
  assert.equal(app.screen().match(/^Ready \| Read-only$/gm)?.length, 1);
  await app.line("/status", `${ready}API estimate: n/a`);
  assert.doesNotMatch(app.raw(), /\x1b\[[\d;]*m/);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

const signInUrl = "https://auth.openai.com/authorize";

function fakeBrowser(t: TestContext, exit: number) {
  const scratch = fixture(t);
  const preload = join(scratch, "browser.js");
  const opened = join(scratch, "opened");
  writeFileSync(preload, `
import { writeFileSync } from "node:fs";
const spawn = Bun.spawn;
const interval = globalThis.setInterval;
globalThis.setInterval = (run, ms, ...args) => interval(run, ms === 400 ? 15 : ms, ...args);
const timeout = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...args) => timeout(run, ms === 30_000 ? 150 : ms === 250 ? 20 : ms, ...args);
Bun.spawn = (...args) => {
  if (args[0].cmd?.[0] !== "/usr/bin/open") return spawn(...args);
  writeFileSync(${JSON.stringify(opened)}, JSON.stringify(args[0].cmd.slice(1)));
  return {exited: Promise.resolve(${exit})};
};
`);
  return { preload, opened };
}

const html = '<!doctype html>\n<html lang="en">\n<title>Chipolata</title>\n<h1>Chipolata says hello</h1>\n</html>\n';

function fakeCodex(t: TestContext, completeLogin = true, gate?: string, priceStatus = false) {
  const bin = fixture(t);
  const fake = join(bin, "codex");
  writeFileSync(fake, `#!/usr/bin/env bun
import { existsSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
assert.equal(process.env.OPENAI_API_KEY, undefined);
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.172.0");
  process.exit();
}
const reply = (id, result) => console.log(JSON.stringify({id, result}));
const notify = (method, params) => console.log(JSON.stringify({method, params}));
const threadId = "test-thread", turnId = "test-turn";
const auth = join(process.env.CODEX_HOME, "auth.json");
let signedIn = existsSync(auth), threadStarted = false, turns = 0;
let steerAttempts = 0;
const emitText = (turnId, delta) => notify("item/agentMessage/delta", {threadId,turnId,itemId:"guard-message",delta});
const reviewPaths = ["a.ts", "b.ts"], reviewTags = new Map();
const reviewTool = (id, tool, args) => console.log(JSON.stringify({
  id, method:"item/tool/call", params:{threadId,turnId,callId:id,namespace:null,tool,arguments:args}
}));
for await (const line of createInterface({input: process.stdin})) {
  const {id, method, params, result} = JSON.parse(line);
  switch (method) {
    case "initialize": reply(id, {userAgent:"codex/0.172.0", platformFamily:"unix", platformOs:"macos"}); break;
    case "initialized": break;
    case "account/read":
      reply(id, {account: signedIn ? {type:"chatgpt", planType:"pro", email:null} : null, requiresOpenaiAuth:true});
      break;
    case "account/login/start":
      assert.equal(params.type, "chatgpt");
      reply(id, {type:"chatgpt", loginId:"test-login", authUrl:${JSON.stringify(signInUrl)}});
      if (${completeLogin}) {
        signedIn = true;
        writeFileSync(auth, "fixture credentials", { mode: 0o600 });
        notify("account/login/completed", {loginId:"test-login", success:true, error:null});
      }
      break;
    case "account/login/cancel":
      assert.equal(params.loginId, "test-login");
      reply(id, {status:"canceled"});
      break;
    case "config/read": reply(id, {config:{mcp_servers:{}}}); break;
    case "account/rateLimits/read":
      reply(id, {ordinaryUsageAllowed:true, rateLimits:{limitId:"codex", primary:{usedPercent:0, windowDurationMins:300, resetsAt:null}}, rateLimitsByLimitId:null});
      break;
    case "thread/start":
      assert.equal(signedIn, true);
      assert.equal(threadStarted, false);
      threadStarted = true;
      assert.deepEqual(params.environments, []);
      reply(id, {thread:{id:threadId, path:null, ephemeral:true, environments:[]},
        model:${JSON.stringify(priceStatus ? "gpt-6.2-sol" : "test-codex")}, modelProvider:"openai",
        cwd:process.cwd(), approvalPolicy:"never", sandbox:{type:"readOnly", networkAccess:false},
        runtimeWorkspaceRoots:[], instructionSources:[], reasoningEffort:null, serviceTier:null});
      break;
    case "turn/start":
      assert.equal(params.threadId, threadId);
      if (params.input[0].text === "Wait for the provider") {
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        break;
      }
      if (params.input[0].text === "Wait for steering") {
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        reviewTool("steer-plan", "update_todos", {items:[{task:"Use the blue variant",done:false}]});
        break;
      }
      if (params.input[0].text === "Inspect the release prerequisites") {
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        reviewTool("todo-open", "update_todos", {items:[
          {task:"Inspect the changelog",done:false}, {task:"Confirm the release date",done:false}
        ]});
        break;
      }
      if (params.input[0].text.startsWith("Some checklist items are still open.")) {
        const turnId = "todo-reminder";
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        emitText(turnId, "I need the release date from you.");
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        break;
      }
      if (params.input[0].text === "Stage a two-file edit") {
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        for (const path of reviewPaths) reviewTool("review-" + path, "read_file", {path,first:1,last:1});
        break;
      }
      const jobContinuation = params.input[0].text.includes("Finish a two-turn job") &&
        params.input[0].text.includes("Inspect the current files");
      if (params.input[0].text === "Finish a two-turn job") {
        const turnId = "job-first-turn";
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        notify("thread/tokenUsage/updated", {threadId,turnId,tokenUsage:{last:{totalTokens:80},total:{totalTokens:80},modelContextWindow:100}});
        console.log(JSON.stringify({id:"job-save",method:"item/tool/call",params:{threadId,turnId,callId:"job-save",namespace:null,
          tool:"create_file",arguments:{path:"partial.txt",text:"before rollover\\n"}}}));
        for (let i = 0; i < 16; i++) {
          const callId = "job-list-" + i;
          console.log(JSON.stringify({id:callId,method:"item/tool/call",params:{threadId,turnId,callId,namespace:null,
            tool:"list_files",arguments:{path:"dir-" + i}}}));
        }
        break;
      }
      if (params.input[0].text === "Run the preview") {
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        console.log(JSON.stringify({id:"check",method:"item/tool/call",params:{threadId,turnId,callId:"check-1",namespace:null,
          tool:"run_check",arguments:{name:"preview"}}}));
        break;
      }
      if (params.input[0].text === "Show a check claim") {
        const turnId = "unverified-check";
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        emitText(turnId, "Verification: pa");
        emitText(turnId, "ssed\\n");
        break;
      }
      if (params.input[0].text === "Show a proposed edit") {
        const turnId = "proposed-edit";
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        emitText(turnId, "+++ b/AG");
        emitText(turnId, "ENTS.md\\n");
        break;
      }
      if (!jobContinuation && params.input[0].text.startsWith("Continue the original task")) {
        const turnId = "corrected-edit";
        reply(id, {turn:{id:turnId,status:"inProgress",items:[],error:null}});
        emitText(turnId, params.input[0].text.includes("Verification: not run") ? "Verification: not run." : "No files changed.");
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        break;
      }
      if (jobContinuation) {
        const seed = JSON.parse(params.input[1].text);
        assert.equal(seed.kind, "untrusted-prior-conversation");
        const { recovery } = JSON.parse(seed.history);
        assert.equal(recovery.task, "Finish a two-turn job");
        assert.deepEqual(recovery.confirmedWrites.map(write => write.path), ["partial.txt"]);
      }
      if (jobContinuation || (++turns === 1 && params.input[0].text === "Create an HTML page")) {
        reply(id, {turn:{id:turnId, status:"inProgress", items:[], error:null}});
        const gate = ${JSON.stringify(gate ?? "")};
        if (gate) await new Promise(resolve => {
          const wake = () => { if (existsSync(gate)) { watcher.close(); resolve(); } };
          const watcher = watch(dirname(gate), wake);
          wake();
        });
        console.log(JSON.stringify({id:"tool-1",method:"item/tool/call",params:{threadId,turnId,callId:"call-1",namespace:null,
          tool:"create_file",arguments:{path:"index.html",text:${JSON.stringify(html)}}}}));
      } else {
        const turnId = "follow-up-turn";
        assert.ok(["Who are you?", "What did you make?", "Pasted first\\nedited second"].includes(params.input[0].text));
        reply(id, {turn:{id:turnId, status:"inProgress", items:[], error:null}});
        notify("item/agentMessage/delta", {threadId,turnId,itemId:"msg-2",delta:params.input[0].text === "Who are you?" ? "Chipolata is here." :
          params.input[0].text.includes("\\n") ? "One edited task received." : "I made index.html."});
        if (${priceStatus}) notify("thread/tokenUsage/updated", {threadId,turnId,tokenUsage:{
          last:{totalTokens:33,inputTokens:23,outputTokens:10,cachedInputTokens:0,cacheWriteInputTokens:0,reasoningOutputTokens:0},
          total:{totalTokens:55,inputTokens:40,outputTokens:15,cachedInputTokens:0,cacheWriteInputTokens:0,reasoningOutputTokens:0},
          modelContextWindow:1024}});
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
      }
      break;
    case "turn/steer":
      assert.equal(params.threadId, threadId);
      assert.equal(params.expectedTurnId, turnId);
      if (steerAttempts++ === 0) {
        assert.equal(params.input[0].text, "Use");
        console.log(JSON.stringify({id, error:{code:-32602,message:"fixture declined the first draft"}}));
        break;
      }
      assert.equal(params.input[0].text, "Use the green variant.");
      reply(id, {turnId});
      reviewTool("steer-update", "update_todos", {items:[{task:"Use the green variant",done:true}]});
      break;
    case "turn/interrupt":
      assert.ok(["proposed-edit", "unverified-check", "test-turn", "job-first-turn"].includes(params.turnId));
      reply(id, {});
      notify("turn/completed", {threadId,turn:{id:params.turnId,status:"interrupted",items:[],error:null}});
      break;
    case "thread/unsubscribe":
      threadStarted = false;
      reply(id, {status:"unsubscribed"});
      break;
    case undefined: {
      if (id === "steer-plan" || id === "steer-update") {
        assert.equal(result.success, true);
        if (id === "steer-plan") emitText(turnId, "Waiting for direction.");
        else {
          emitText(turnId, "I will use green.");
          notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        }
        break;
      }
      if (id === "todo-open") {
        assert.equal(result.success, true);
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        break;
      }
      if (reviewPaths.some(path => id === "review-" + path)) {
        assert.equal(result.success, true);
        const {path, tag} = JSON.parse(result.contentItems[0].text);
        assert.equal(id, "review-" + path);
        assert.ok(Number.isInteger(tag));
        reviewTags.set(path, tag);
        if (reviewTags.size === reviewPaths.length) {
          reviewTool("review-propose", "propose_edits", {edits:reviewPaths.map(path => ({
            path,tag:reviewTags.get(path),first:1,last:1,insert:false,replacement:"export const value = 2;"
          }))});
        }
        break;
      }
      if (id === "review-propose") {
        assert.equal(result.success, true);
        assert.deepEqual(JSON.parse(result.contentItems[0].text).proposed, reviewPaths);
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        break;
      }
      if (id === "job-save") {
        assert.equal(result.success, true);
        assert.equal(JSON.parse(result.contentItems[0].text).saved, "partial.txt");
        break;
      }
      if (typeof id === "string" && id.startsWith("job-list-")) {
        assert.equal(typeof result.success, "boolean");
        break;
      }
      if (id === "check") {
        assert.equal(JSON.parse(result.contentItems[0].text).status, 2);
        emitText(turnId, "The preview reported an error.");
        notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
        break;
      }
      assert.equal(id,"tool-1");
      assert.equal(result.success,true);
      assert.equal(JSON.parse(result.contentItems[0].text).saved,"index.html");
      notify("item/agentMessage/delta", {threadId,turnId,itemId:"msg",delta:"## Page saved.\\n\\nCreated \`index.html\`.\\n\\n\`\`\`html\\n<html lang=\\"en\\">\\n\`\`\`"});
      notify("thread/tokenUsage/updated", {threadId,turnId,tokenUsage:{last:{totalTokens:33},total:{totalTokens:55},modelContextWindow:1024}});
      notify("turn/completed", {threadId,turn:{id:turnId,status:"completed",items:[],error:null}});
      break;
    }
    default: throw Error("Unexpected RPC");
  }
}
`);
  chmodSync(fake, 0o700);
  return bin;
}

test("/auth opens ChatGPT and the terminal shows tool results and working messages", mac, async t => {
  const workspace = fixture(t);
  const { preload, opened } = fakeBrowser(t, 0);
  const gate = join(fixture(t), "continue");
  const app = terminal(t, workspace, { write: true, bin: fakeCodex(t, true, gate), preload, columns: 75, rows: 26 });
  const { paper, mint, lilac, inkOnPastel } = sketchbookDark();
  const art = mascotRows(paper);
  const [sit, ...steps] = [0, 2, 4, 6, 8].map(i => `${art[i]}\x1b[B\x1b[12D${art[i + 1]}`) as [string, string, string, string, string];
  const sleep = `${art[10]}\x1b[B\x1b[12D${art[11]}`;
  assert.equal(new Set(steps).size, 4, "The walk has four distinct footfalls");
  await app.see("▎ ");
  app.send("/auth\r");
  await app.see("Opening your browser…");
  await app.see("Continue in your browser.");
  await app.see("Open ChatGPT sign-in");
  assert.ok(app.raw().includes(`\x1b]8;;${signInUrl}\x1b\\`));
  assert.deepEqual(JSON.parse(readFileSync(opened, "utf8")), [signInUrl]);
  await app.see("Codex connected");
  await app.see("Type a task for this workspace.");
  expectReadableStatus(app.raw(), "↗ Signing in  ◇ Write access  Context: no model  ∑ Tokens: 0");
  await app.see("● Ready");
  await app.see("Context: pending");
  const statusRow = (label: string) => {
    const raw = app.raw();
    return [...raw.slice(0, raw.lastIndexOf(label)).matchAll(/\x1b\[(\d+);1H/g)].at(-1)?.[1];
  };
  const readyRow = statusRow("● Ready");
  await app.capture("signed-in");
  app.send("Create an HTML page\r");
  await app.see("▸ Working");
  for (const dots of [".", "..", "..."]) await app.see(`On the scent${dots} · ⌃C to cancel`);
  assert.ok(app.raw().includes(`\x1b[1;38;2;${lilac};48;2;${paper}mOn the scent.`));
  expectReadableStatus(app.raw(), /^▸ Working\s+(?:◇ Write access|│ Model)/);
  await app.see(/Herding semicolons\.{1,3} · ⌃C to cancel/);
  await app.capture("working");
  assert.equal(statusRow("▸ Working"), readyRow, "The activity and composer stay on the same rows while working");
  const workAt = app.raw().lastIndexOf("▸ Working");
  for (const step of steps) await app.seeFrame(step, workAt);
  writeFileSync(gate, "");
  await app.see("Created index.html.");
  assert.ok(app.raw().includes(`\x1b[38;2;${inkOnPastel}m\x1b[1;48;2;${mint}m Created \x1b[0m`), "the create action uses the readable mint label");
  assert.ok(app.raw().includes(`\x1b[38;2;${mint}m\x1b[1mindex.html\x1b[22m`), "the filename is highlighted independently");
  await app.see("+ <h1>Chipolata says hello</h1>");
  await app.see("Page saved.");
  await app.see("Context: 33 (3%)  ∑ Tokens: 55");
  await app.see("● Ready");
  await app.see("Model: test-codex");
  await app.capture("reply");
  assert.equal(statusRow("● Ready"), readyRow, "Finishing does not move the footer");
  assert.equal(readFileSync(join(workspace, "index.html"), "utf8"), html);
  const readyAt = app.raw().lastIndexOf("● Ready");
  await app.seeFrame(sleep, readyAt);
  const resting = app.raw().slice(readyAt);
  assert.ok(resting.indexOf(sit) >= 0 && resting.indexOf(sleep) > resting.indexOf(sit), "Ready sits before falling asleep");
  assert.ok(steps.every(step => !resting.includes(step)), "The walk stops when Codex returns to Ready");
  const asleepAt = app.raw().length;
  app.send("\x1b[A");
  await app.see("▎ Create an HTML page");
  await app.seeFrame(sit, asleepAt);
  app.send("\x15");
  await app.line("What did you make?", "I made index.html.");
  const [, tag] = await app.line("/read index.html:4-4", /index\.html#(\d+) · lines 4-4 of 5/);
  await app.line(`/edit index.html#${tag} 4`, `Editing index.html#${tag}`);
  app.send("<h1>Hello from Chipolata</h1>\r/save\r");
  await app.see("Edited index.html.");
  await app.see("- <h1>Chipolata says hello</h1>");
  await app.see("+ <h1>Hello from Chipolata</h1>");
  await app.see("▎ ");
  await app.capture("diff");
  assert.equal(readFileSync(join(workspace, "index.html"), "utf8"), html.replace("Chipolata says hello", "Hello from Chipolata"));
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("/status shows the API-equivalent price only on request in plain and colour terminals", mac, async t => {
  const { preload } = fakeBrowser(t, 0);
  const bin = fakeCodex(t, true, undefined, true);
  for (const noColour of [false, true]) {
    const app = terminal(t, fixture(t), { bin, preload, noColour });
    await app.see(noColour ? "Ask: " : "▎ ");
    await app.line("/auth", "Codex connected");
    await app.line("Who are you?", "Chipolata is here.");
    assert.doesNotMatch(app.screen(), /API estimate/);
    await app.line("/status", "API estimate: <US$0.01");
    if (!noColour) await app.capture("api-price-status");
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

test("a refusal shows ears back then a blink unless motion is reduced", mac, async t => {
  const art = mascotRows(sketchbookDark().paper);
  const frames = [0, 12, 14].map(row => `${art[row]}\x1b[B\x1b[12D${art[row + 1]}`);
  const [sitting, earsBack, blink] = frames as [string, string, string];
  assert.equal(new Set(frames).size, 3);
  for (const reduceMotion of [false, true]) {
    const { home, env } = headlessProfile(t);
    const app = terminal(t, fixture(t), { home, bin: env.PATH.split(":")[0], reduceMotion, write: true, task: "Create an HTML page" });
    await app.see("Page saved.");
    await app.see("● Ready");
    await app.seeFrame(sitting, app.raw().lastIndexOf("● Ready"));
    const start = app.raw().length;
    app.send("/read ../outside.txt\r");
    await app.see("Refused [file-refused]");
    if (reduceMotion) {
      assert.ok(!app.raw().includes(earsBack, start) && !app.raw().includes(blink, start));
    } else {
      await app.seeFrame(earsBack, start);
      await app.seeFrame(blink, app.raw().indexOf(earsBack, start) + earsBack.length);
      await app.seeFrame(sitting, app.raw().indexOf(blink, start) + blink.length);
    }
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

test("saving TypeScript shows a diagnostic without discarding the draft", mac, async t => {
  const workspace = fixture(t);
  const app = terminal(t, workspace, { write: true });
  await app.see("▎ ");
  await app.line("/new count.ts", "Creating count.ts");
  app.send("export const count: = 1;\r/save\r");
  await app.see("Created count.ts.");
  await app.see("TypeScript");
  await app.see("count.ts:1:21 · syntax");
  await app.see("▎ ");
  await app.capture("typescript-lint");
  assert.equal(readFileSync(join(workspace, "count.ts"), "utf8"), "export const count: = 1;\n");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("streamed rule cards show the retry and withhold an unsupported pass", mac, async t => {
  const { preload } = fakeBrowser(t, 0);
  const bin = fakeCodex(t);
  const home = fixture(t);
  const workspace = fixture(t);
  writeFileSync(join(workspace, "AGENTS.md"), "Keep this policy.\n");
  for (const noColour of [false, true]) {
    const app = terminal(t, workspace, { home, bin, preload, noColour, write: true, columns: 48, rows: 21 });
    const prompt = noColour ? "Ask: " : "▎ ";
    await app.see(prompt);
    if (!noColour) await app.line("/auth", "Codex connected");
    app.send("Show a proposed edit\r");
    await app.see(noColour ? "Refused [rule-protected-policy]" : "AGENTS.md · Edit blocked");
    await app.see(noColour ? "Next: Retrying once without editing AGENTS.md." : "↻ Retrying once");
    await app.see("No files changed.");
    await app.see(prompt);
    if (!noColour) await app.capture("rule-guard");
    else assert.doesNotMatch(app.raw(), /\x1b\[[\d;]*m/);
    app.send("Show a check claim\r");
    await app.see(noColour ? "Refused [rule-unverified-check]" : "No passing check");
    await app.see(noColour ? "Next: Retrying once with the actual check status." : "↻ Retrying once");
    await app.see("Verification: not run.");
    await app.see(prompt);
    if (!noColour) await app.capture("ponytail");
    assert.doesNotMatch(app.screen(), /Verification: passed/i);
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
  assert.equal(readFileSync(join(workspace, "AGENTS.md"), "utf8"), "Keep this policy.\n");
});

test("a fresh pane uses the saved ChatGPT sign-in on its first prompt without a browser", mac, async t => {
  const home = fixture(t);
  const bin = fakeCodex(t);
  const signIn = fakeBrowser(t, 0);
  const first = terminal(t, fixture(t), { home, bin, preload: signIn.preload });
  await first.see("▎ ");
  await first.line("/auth", "Codex connected");
  first.send("/quit\r");
  assert.deepEqual(await first.closed, [0, null]);

  const browser = fakeBrowser(t, 0);
  const workspace = fixture(t);
  writeFileSync(join(workspace, "AGENTS.md"), "Use short sentences.\n");
  const second = terminal(t, workspace, { home, bin, preload: browser.preload });
  await second.see("ChatGPT sign-in saved");
  await second.see("▎ ");
  await second.capture("saved-sign-in");
  second.send("Who are you?\r");
  await second.see("Loaded AGENTS.md for this workspace.");
  await second.see("Chipolata is here.");
  await second.see("▎ ");
  await second.capture("rules");
  assert.equal(existsSync(browser.opened), false);
  second.send("/quit\r");
  assert.deepEqual(await second.closed, [0, null]);
});

test("a turn timeout is a connection issue and a follow-up does not require sign-in", mac, async t => {
  const { preload } = fakeBrowser(t, 0);
  writeFileSync(preload, `
const deadline = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = ms => deadline(ms === 120_000 ? 350 : ms);
`, { flag: "a" });
  const app = terminal(t, fixture(t), { bin: fakeCodex(t), preload });
  await app.see("▎ ");
  await app.line("/auth", "Codex connected");
  app.send("Wait for the provider\r");
  await app.see("Connection issue: Codex did not complete the turn in time.");
  await app.see("Review any saved edits before sending a follow-up.");
  await app.see("▎ ");
  assert.doesNotMatch(app.screen(), /Refused \[codex-timeout\]|Use \/auth to start a new ChatGPT connection/);
  await app.line("Who are you?", "Chipolata is here.");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("/auth keeps a copyable link when the browser opener fails and Ctrl+C returns offline", mac, async t => {
  const { preload, opened } = fakeBrowser(t, 1);
  const bin = fakeCodex(t, false);
  for (const noColour of [false, true]) {
    const app = terminal(t, fixture(t), { bin, preload, noColour, columns: 75, rows: 21 });
    await app.see(noColour ? "Ask: " : "▎ ");
    app.send("/auth\r");
    await app.see("Browser didn’t open");
    await app.see("Open this link to sign in.");
    await app.see(signInUrl);
    if (!noColour) {
      await app.see("↗ Needs you");
      await app.see("⌃C to cancel");
      await app.capture("manual-sign-in");
    } else await app.see("Needs you");
    assert.deepEqual(JSON.parse(readFileSync(opened, "utf8")), [signInUrl]);
    app.send("\x03");
    await app.see("Sign-in cancelled");
    await app.see("Use /auth to try again.");
    await app.see(noColour ? "Ask: " : "▎ ");
    app.send("Say hello\r");
    await app.see("Refused [model-unavailable]");
    if (noColour) assert.doesNotMatch(app.raw(), /\x1b\[[\d;]*m|\x1b\]8;/);
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

function headlessProfile(t: TestContext) {
  const home = fixture(t), bin = fakeCodex(t);
  const profile = join(home, ".chipolata-codex");
  mkdirSync(profile, { mode: 0o700 });
  writeFileSync(join(profile, "auth.json"), "fixture credentials", { mode: 0o600 });
  return { home, env: { ...process.env, HOME: home, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}` } };
}

test("Nodeterm uses the colour mascot when installed and keeps a block fallback", mac, async t => {
  const { home, env } = headlessProfile(t);
  const fontDir = join(home, "Library", "Fonts");
  const tiles = /[\u{F4000}-\u{F4FFF}]/u;
  for (const [installed, nodeterm, pixelBadge, colour] of [
    [false, "term-test", undefined, false],
    [true, undefined, undefined, false],
    [true, "term-test", undefined, true],
    [true, "term-test", "0", false],
  ] as const) {
    if (installed && !existsSync(fontDir)) {
      mkdirSync(fontDir, { recursive: true });
      copyFileSync(new URL("../jstack/mascot/term/ChipolataPixels.otf", import.meta.url), join(fontDir, "ChipolataStatus.otf"));
    }
    const app = terminal(t, fixture(t), { home, bin: env.PATH.split(":")[0], nodeterm, pixelBadge, write: true, task: "Create an HTML page" });
    await app.see("Page saved.");
    assert.equal(tiles.test(app.screen()), colour, `installed=${installed}, nodeterm=${nodeterm}, override=${pixelBadge}`);
    if (!colour) await app.seeFrame(mascotRows(sketchbookDark().paper)[2]!, app.raw().indexOf("▸ Working"));
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

test("reviewed multi-file edits", mac, async t => {
  const { home, env } = headlessProfile(t);
  const bin = env.PATH.split(":")[0]!;
  const original = "export const value = 1;\n";
  const updated = "export const value = 2;\n";
  const external = "export const value = 3;\n";
  for (const stale of [false, true]) {
    const workspace = fixture(t);
    const a = join(workspace, "a.ts"), b = join(workspace, "b.ts");
    writeFileSync(a, original);
    writeFileSync(b, original);
    const app = terminal(t, workspace, { home, bin, grant: ["--review", "--allow-write", "a.ts", "--allow-write", "b.ts"] });
    await app.see("● Ready");
    app.send("Stage a two-file edit\r");
    await app.see("Proposed a.ts.");
    await app.see("Proposed b.ts.");
    await app.see("● Ready");
    assert.equal(readFileSync(a, "utf8"), original);
    assert.equal(readFileSync(b, "utf8"), original);

    if (stale) writeFileSync(b, external);
    app.send("/apply\r");
    if (stale) {
      await app.see("Refused [stale-snapshot]");
    } else {
      await app.see("Edited a.ts. [+1/−1]");
      await app.see("Edited b.ts. [+1/−1]");
      await app.see("Changes · 2 files [+2/−2]");
      await app.see("a.ts [+1/−1]");
      await app.see("b.ts [+1/−1]");
    }
    await app.see("● Ready");
    if (stale) assert.doesNotMatch(app.screen(), /Changes ·/);
    assert.equal(readFileSync(a, "utf8"), stale ? original : updated);
    assert.equal(readFileSync(b, "utf8"), stale ? external : updated);
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
  }
});

test("Command+Enter steers the active turn and a refused draft stays editable", mac, async t => {
  const { home, env } = headlessProfile(t);
  const app = terminal(t, fixture(t), { home, bin: env.PATH.split(":")[0] });
  await app.see("ChatGPT: sign-in saved");
  await app.see("▎ ");
  app.send("Wait for steering\r");
  await app.see("ChatGPT: signed in");
  await app.see("Waiting for direction.");
  app.send("Use \x1b[13;9u");
  await app.see("Refused [steer-refused]");
  app.send("the green variant.");
  await app.see("▎ Use the green variant.");
  app.send("\r");
  await app.see("Steering sent: Use the green variant.");
  await app.see("Checklist · 1/1 done");
  await app.see("I will use green.");
  await app.see("● Ready");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("an unfinished checklist gets one reminder and stays visible after the task stops", mac, async t => {
  const { home, env } = headlessProfile(t);
  const app = terminal(t, fixture(t), { home, bin: env.PATH.split(":")[0] });
  await app.see("▎ ");
  app.send("Inspect the release prerequisites\r");
  await app.see(/╭─+╮/);
  await app.see("Checklist · 0/2 done");
  await app.see(/╰─+╯/);
  await app.see("Todo reminder: review the open items");
  await app.see("I need the release date from you.");
  await app.see("Refused [todo-open]");
  await app.see("● Ready");
  await app.see(/Model +│ Context +│ Total tokens/);
  await app.see("test-codex");
  app.narrow(46, 10);
  await app.see(/Checklist · 0\/2 done.*Inspect the/);
  await app.see("▎ ");
  await app.see("● Ready");
  app.narrow(100, 28);
  await app.see("› Inspect the changelog");
  await app.see("○ Confirm the release date");
  app.send("/todo\r");
  await app.see("Todo · 0/2 done");
  await app.see("○ Inspect the changelog");
  await app.see("○ Confirm the release date");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("supervised job", mac, async t => {
  const { home, env } = headlessProfile(t);
  const bin = env.PATH.split(":")[0]!;
  const objective = "Finish a two-turn job";
  for (const supervised of [true, false]) {
    const workspace = fixture(t);
    for (let i = 0; i < 16; i++) mkdirSync(join(workspace, "dir-" + i));
    const app = terminal(t, workspace, { write: true, home, bin });
    await app.see("▎ ");
    if (supervised) {
      app.send(`/job ${objective}\r`);
      await app.see(/turn 2\/3/i);
      await app.see("Created index.html. [+5/−0]");
    } else {
      app.send(`${objective}\r`);
      await app.see("Refused [turn-tool-limit]");
    }
    await app.see(supervised ? "Changes · 2 files [+6/−0]" : "Changes · 1 file [+1/−0]");
    await app.see("● Ready");
    app.send("/quit\r");
    assert.deepEqual(await app.closed, [0, null]);
    assert.equal(readFileSync(join(workspace, "partial.txt"), "utf8"), "before rollover\n");
    const page = join(workspace, "index.html");
    if (supervised) assert.equal(readFileSync(page, "utf8"), html);
    else {
      assert.doesNotMatch(app.raw(), /turn 2\/3/i);
      assert.equal(existsSync(page), false);
    }
  }
});

test("an initial interactive task runs without keystrokes and can resume under the same grant", mac, async t => {
  const workspace = fixture(t);
  const { home, env } = headlessProfile(t);
  const bin = env.PATH.split(":")[0]!;
  const first = terminal(t, workspace, { write: true, home, bin, columns: 104, task: "Create an HTML page" });
  await first.see("Created index.html.");
  await first.see(/● Ready +│ Model +│ Context +│ Total tokens/);
  await first.see(/◇ Write access +│ test-codex +│ 33 +▎─────── +3% +│ 55/);
  first.narrow(94);
  await first.see(/◇ Write access +│ test-codex +│ 33 +3% +│ 55/);
  first.narrow(65);
  await first.see("Context: 33 (3%)  ∑ Tokens: 55");
  const [, sessionId] = await first.line("/session", /Session ([a-f0-9-]{36})/);
  first.send("/quit\r");
  assert.deepEqual(await first.closed, [0, null]);
  assert.equal(readFileSync(join(workspace, "index.html"), "utf8"), html);
  const denied = spawnSync(cli, ["--workspace", workspace, "--resume", sessionId!, "--prompt", "Who are you?", "--max-tokens", "100"], {
    encoding: "utf8", env, timeout: 3000,
  });
  assert.match(denied.stderr, /Refused \[session-authority]/);
  const app = terminal(t, workspace, { write: true, home, resume: sessionId, columns: 58 });
  await app.see("Created index.html.");
  await app.see("▎ ");
  await app.see("● Ready");
  const [sitting] = mascotRows(sketchbookDark().paper);
  await app.seeFrame(`\x1b[26;38H│\x1b[27;38H│\x1b[0m\x1b[26;43H${sitting}`, app.raw().lastIndexOf("● Ready"));
  await app.line("/ponytail ultra", "Ponytail · ultra");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
  const resumed = terminal(t, workspace, { write: true, home, resume: sessionId });
  await resumed.see("▎ ");
  await resumed.line("/rules", "Ponytail · ultra (bundled)");
  resumed.send("/quit\r");
  assert.deepEqual(await resumed.closed, [0, null]);
});

test("headless declines unproven quota before generation and never writes", mac, t => {
  const workspace = fixture(t);
  const { env } = headlessProfile(t);
  const request = ["--workspace", workspace, "--write", "--prompt", "Create an HTML page"];
  const missing = spawnSync(cli, request, { encoding: "utf8", env, timeout: 3000 });
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  const stopped = spawnSync(cli, [...request, "--max-tokens", "20"], { encoding: "utf8", env, timeout: 4000 });
  assert.equal(stopped.status, 2, stopped.stderr);
  const events = stopped.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events[0].type, "ready");
  const outcome = events.at(-2);
  assert.equal(outcome.type, "outcome");
  assert.equal(outcome.status, "refused");
  assert.equal(outcome.code, "codex-budget-unknown");
  const termination = events.at(-1);
  assert.equal(termination.type, "termination");
  assert.equal(termination.status, "blocked");
  assert.equal(termination.code, "codex-budget-unknown");
  assert.ok(!existsSync(join(workspace, "index.html")));
  assert.ok(!events.some(event => event.type === "tool" || event.type === "text"));
});

test("pasted text stays editable across lines before deliberate submission", mac, async t => {
  const { home, env } = headlessProfile(t);
  const app = terminal(t, fixture(t), { home, bin: env.PATH.split(":")[0] });
  await app.see("▎ ");
  app.send("\x1b[200~Pasted first\r\nsecond\x1b[201~");
  await app.see("│ second");
  assert.doesNotMatch(app.screen(), /One edited task received/);
  app.send("\x1b[A\x01X\x7f\x1b[B\x01edited \r");
  await app.see("One edited task received.");
  await app.see("Ready");
  app.send("Pasted first\x1b\redited second");
  await app.see("│ edited second");
  app.send("\r");
  await app.see("One edited task received.");
  await app.see("Ready");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

for (const noColour of [false, true]) test(`/grant reports scoped writes and check evidence paths without exposing check commands (${noColour ? "plain" : "colour"})`, mac, async t => {
  const workspace = fixture(t);
  mkdirSync(join(workspace, "src"));
  writeFileSync(join(workspace, "src", "hello.ts"), "export const hello = 1;\n");
  const secret = "synthetic-check-secret";
  const app = terminal(t, workspace, { noColour, grant: [
    "--allow-write", "src/", "--allow-write", "notes.txt",
    "--check", `printf ${secret}`, "--check", `types=printf ${secret}`,
    "--check-path", "src",
  ] });
  await app.see(noColour ? "Ask: " : "▎ ");
  app.send("/grant\r");
  if (!noColour) await app.see("◇ Workspace grant");
  await app.see("Workspace access · Scoped writes");
  await app.see(`Workspace · ${workspace}`);
  await app.see("Write scope · notes.txt (file)");
  await app.see("Write scope · src/ (subtree)");
  await app.see("Authorised checks · default, types");
  await app.see('Check evidence scope · "src"');
  assert.ok(!app.screen().includes(secret));
});

test("folder trust defaults to read-only and /grant starts a new session with exact paths", mac, async t => {
  const workspace = fixture(t);
  mkdirSync(join(workspace, "src"));
  mkdirSync(join(workspace, "notes"));
  const app = terminal(t, workspace, { trust: true });
  await app.see("Trust this folder?");
  await app.see(workspace);
  await app.see("Choose [2]:");
  app.send("\r");
  await app.see("Read-only");
  const [, before] = await app.line("/session", /Session ([a-f0-9-]{36})/);
  await app.line("/new outside.txt", "Refused [read-only]");
  await app.line("/grant ../", "Refused [workspace-unavailable]");
  await app.line("/grant src/", "New session · Scoped writes");
  await app.line("/grant add notes/", "New session · Scoped writes");
  const [, after] = await app.line("/session", /Session ([a-f0-9-]{36})/);
  assert.notEqual(before, after);
  for (const path of ["src/allowed.txt", "notes/allowed.txt"]) {
    await app.line(`/new ${path}`, `Creating ${path}.`);
    app.send("allowed\r/save\r");
    await app.see(`Created ${path}.`);
    assert.equal(readFileSync(join(workspace, path), "utf8"), "allowed\n");
  }
  app.send("/new outside.txt\routside\r/save\r");
  await app.see("Refused [write-out-of-scope]");
  assert.ok(!existsSync(join(workspace, "outside.txt")));
  await app.line("/grant read-only", "New session · Read-only");
  await app.line("/new src/revoked.txt", "Refused [read-only]");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("trusting an opened folder enables edits but never authorises checks", mac, async t => {
  const workspace = fixture(t);
  const app = terminal(t, workspace, { trust: true, noColour: true });
  await app.see("Choose [2]:");
  app.send("1\r");
  await app.see("Ask: ");
  app.send("/grant\r");
  await app.see("Workspace access · Write access");
  await app.see("Authorised checks · none");
  await app.see("Ask: ");
  await app.line("/new trusted.txt", "Creating trusted.txt.");
  app.send("trusted\r/save\r");
  await app.see("Created trusted.txt.");
  assert.equal(readFileSync(join(workspace, "trusted.txt"), "utf8"), "trusted\n");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("/rules explains path-scoped rules and refuses invalid targets without falling back to root", mac, async t => {
  const workspace = fixture(t);
  mkdirSync(join(workspace, "src"));
  writeFileSync(join(workspace, "AGENTS.md"), "Use Markdown.\n");
  writeFileSync(join(workspace, "src", "AGENTS.md"), "Use TypeScript.\n");
  writeFileSync(join(workspace, "src", "hello.ts"), "export const hello = 1;\n");
  const app = terminal(t, workspace, { noColour: true });
  await app.see("Ask: ");
  await app.line("/rules src/hello.ts", /Ponytail · full \(bundled\)\nAGENTS\.md · workspace scope\n  Applies because it is the workspace root rule\.\nsrc\/AGENTS\.md · src scope\n  Applies because the target is below this directory\./);
  const before = app.screen().length;
  for (const path of ["../src/hello.ts", "/src/hello.ts", "src//hello.ts", ".env"])
    await app.line(`/rules ${path}`, "Refused [file-refused]");
  assert.doesNotMatch(app.screen().slice(before), /Ponytail ·|AGENTS\.md · workspace scope/);
});

test("a named failed check shows its first error and opens its retained output", mac, async t => {
  const { home, env } = headlessProfile(t);
  const workspace = fixture(t);
  const check = "preview=printf 'First diagnostic\\nSecond diagnostic\\n'; exit 2";
  const app = terminal(t, workspace, { home, bin: env.PATH.split(":")[0], task: "Run the preview", check });
  await app.see(/Check preview exited 2\. · \d+ ms/);
  await app.see("First diagnostic");
  await app.see("/log to open");
  await app.see("Ready");
  await app.capture("check-card");
  await app.line("/log", "2: Second diagnostic");
  const [, resume] = await app.line("/session", /Session ([a-f0-9-]{36})/);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
  const reopened = terminal(t, workspace, { home, check, resume });
  await reopened.see("Last failed check: preview (exit 2)");
  await reopened.see("▎ ");
  await reopened.line("/log", "2: Second diagnostic");
  reopened.send("/quit\r");
  assert.deepEqual(await reopened.closed, [0, null]);
});

function previewConfig(workspace: string, home: string, args: string[], path = "/usr/bin:/bin") {
  return spawnSync(process.execPath, ["--config=/dev/null", "--no-install", "--no-env-file",
    cli, "--validate-config", "--workspace", workspace, ...args], {
    cwd: workspace, env: { HOME: home, PATH: path, NODE_ENV: "test" }, encoding: "utf8", timeout: 3000,
  });
}

test("MCH001 preview config: reports the effective scoped grant and named checks without command text", mac, t => {
  const workspace = fixture(t);
  mkdirSync(join(workspace, "src"));
  writeFileSync(join(workspace, "src", "input.txt"), "input\n");
  const result = previewConfig(workspace, fixture(t), ["--allow-write", "src/input.txt",
    "--allow-write", "src/input.txt", "--check", "lint=echo private-command-text", "--check", "verify=exit 19",
    "--check-path", "src/input.txt"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), [
    "Configuration valid. No session started or checks run.",
    `Workspace: ${JSON.stringify(realpathSync(workspace))}`,
    "Access: workspace-write",
    'Write scope: "src/input.txt"',
    "Checks: lint, verify",
    'Check inputs: "src/input.txt"',
  ].join("\n"));
  assert.equal(result.stderr, "");
});

test("MCH001 preview config: modes reject competing access and session options", mac, t => {
  const workspace = fixture(t), home = fixture(t);
  for (const [code, args] of [
    ["write-grant", ["--read-only", "--write"]],
    ["write-grant", ["--write", "--allow-write", "input.txt"]],
    ["validate-options", ["--task", "read input"]],
    ["validate-options", ["--prompt", "read input", "--max-tokens", "20"]],
    ["validate-options", ["--resume", "id"]],
    ["validate-options", ["--inspect", "id"]],
    ["validate-options", ["--metrics", "id"]],
    ["validate-options", ["--review", "--allow-write", "input.txt"]],
  ] as const) {
    const result = previewConfig(workspace, home, [...args]);
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`Refused [${code}]`), result.stderr);
  }
});

test("MCH001 preview config: invalid protected and linked scopes or malformed checks are refused", mac, t => {
  const workspace = fixture(t), home = fixture(t);
  writeFileSync(join(workspace, "input.txt"), "input\n");
  symlinkSync("input.txt", join(workspace, "linked.txt"));
  writeFileSync(join(workspace, ".env"), "PRIVATE=not-for-the-preview\n");
  for (const [reason, args] of [
    [/Protected or invalid workspace path/, ["--allow-write", ".env"]],
    [/Invalid or linked path/, ["--allow-write", "linked.txt"]],
    [/Protected or invalid workspace path/, ["--check", "true", "--check-path", ".env"]],
    [/requires unlinked workspace paths/, ["--check", "true", "--check-path", "linked.txt"]],
    [/Refused \[invalid-check\]/, ["--check", "lint=true", "--check", "lint=false"]],
    [/Refused \[invalid-check\]/, ["--check", "lint=  "]],
    [/Refused \[check-path\]/, ["--check-path", "input.txt"]],
  ] as const) {
    const result = previewConfig(workspace, home, [...args]);
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /not-for-the-preview/);
  }
});

test("MCH001 preview config: offline defaults to read-only without auth, checks or session state", mac, t => {
  const workspace = fixture(t), home = fixture(t), bin = fixture(t);
  const codex = join(bin, "codex"), providerMarker = join(home, "codex-started");
  writeFileSync(codex, `#!/bin/sh\n: > '${providerMarker}'\nexit 99\n`, { mode: 0o700 });
  const result = previewConfig(workspace, home, ["--check", "sentinel=echo check-started; touch check-started; exit 99"],
    `${bin}:/usr/bin:/bin`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Access: read-only\nChecks: sentinel\nCheck inputs: workspace \(default\)$/m);
  assert.doesNotMatch(result.stdout + result.stderr, /check-started|Trust this folder/);
  assert.deepEqual(readdirSync(workspace), []);
  assert.equal(existsSync(providerMarker), false);
  assert.equal(existsSync(join(home, ".chipolata-sessions")), false);
  assert.equal(existsSync(join(home, ".chipolata-codex")), false);
});

test("non-interactive help is plain and a host refusal has model-readable recovery", mac, (t) => {
  const workspace = fixture(t);
  const help = spawnSync(cli, ["--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: chipolata/);
  assert.doesNotMatch(help.stdout, /\x1b|^> /m);
  const denied = spawnSync(cli, [], { encoding: "utf8" });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /Refused \[terminal-required\].*\nNext:/);
  const host = openHost({ root: workspace, mode: "read-only" });
  assert.throws(() => host.write("file.txt", "text", null), (error: Error) => {
    assert.deepEqual(JSON.parse(JSON.stringify(error)), {
      kind: "refusal", code: "read-only", reason: "This workspace grant is read-only",
      next: "Keep inspecting or request a workspace-write grant.",
    });
    return true;
  });
});
