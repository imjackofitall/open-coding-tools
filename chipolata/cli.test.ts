import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { openHost } from "./host.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64", timeout: 8_000 };

function fixture(t: TestContext) {
  const workspace = mkdtempSync("/private/tmp/chipolata-terminal-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return workspace;
}

function terminal(t: TestContext, workspace: string, { write = false, columns = 100, noColour = false } = {}) {
  const child = spawn("/usr/bin/expect", ["-c",
    `set stty_init "rows 28 columns ${columns}"; spawn -noecho $env(TEST_CLI) {*}$env(TEST_MODE); interact; exit [lindex [wait] 3]`], {
    cwd: workspace, env: { ...process.env, TEST_CLI: cli, TEST_MODE: write ? "--write" : "", TERM: "xterm-256color", COLORTERM: "truecolor", NO_COLOR: noColour ? "1" : "" },
  });
  const closed = once(child, "close");
  t.after(async () => { child.kill(); await closed; });
  child.stdout.setEncoding("utf8");
  let raw = "", offset = 0, stderr = "";
  child.stdout.on("data", (data: string) => { raw += data; });
  child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
  const screen = () => stripVTControlCharacters(raw.replace(/\x1b[78]/g, "")).replaceAll("\r", "");
  const send = (input: string) => { child.stdin.write(input); };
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
        await once(child.stdout, "data", { signal });
      }
    } catch (e) {
      throw new Error(`Waiting for ${text}: ${e}\n${screen()}\n${stderr}`);
    }
  }
  async function line(input: string, output: string | RegExp) {
    send(`${input}\r`);
    const found = await see(output);
    await see(noColour ? "> " : "› ");
    return found;
  }
  return { send, see, line, screen, raw: () => raw, closed };
}

function expectReadableStatus(raw: string, text: string) {
  const line = raw.split(/\n|\x1b8|\x1b\[\d+;1H/).find((line) => stripVTControlCharacters(line).trim() === text);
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
  await app.see("› ");
  const mascot = readFileSync(new URL("../jstack/mascot/term/sitting.ans", import.meta.url), "utf8");
  assert.ok(app.raw().replaceAll("\r", "").includes(mascot), "the actual terminal showed the sausage dog asset");
  expectReadableStatus(app.raw(), "● Ready  ◇ Write access  Context: no model  ∑ Tokens: 0");
  const [, tag] = await app.line("/read work.txt:1-1", /work\.txt#(\d+) · lines 1-1 of 3/);
  const edit = `/edit work.txt#${tag} 2-3`;
  app.send(`${edit}\r`);
  await app.see("Refused [anchors-unseen]");
  await app.see(`work.txt#${tag} · lines 2-3 of 3`);
  await app.see(/2:[A-F0-9]{4} second\n3:[A-F0-9]{4} third/);
  await app.see("retry the same edit");
  await app.see("› ");
  assert.equal(readFileSync(path, "utf8"), "keep\r\nsecond\r\nthird");
  app.send(`/edit work.txt#${tag} 2:0000\r`);
  await app.see("Refused [anchor-mismatch]");
  await app.see(/2:[A-F0-9]{4} second/);
  await app.see("› ");
  await app.line(edit, `Editing work.txt#${tag}`);
  expectReadableStatus(app.raw(), "✎ Editing  ◇ Write access  Context: no model  ∑ Tokens: 0");
  app.send("new second\r//save\r/save\r");
  await app.see("Saved work.txt");
  await app.see("› ");
  assert.equal(readFileSync(path, "utf8"), "keep\r\nnew second\r\n/save");

  app.send(`${edit}\r`);
  await app.see("Refused [stale-snapshot]");
  const [, fresh] = await app.see(/work\.txt#(\d+) · lines 2-3 of 3/);
  assert.notEqual(fresh, tag);
  await app.see("› ");
  await app.line(`/edit work.txt#${fresh} 2`, `Editing work.txt#${fresh}`);
  writeFileSync(path, "concurrent\r\nupdate\r\n");
  app.send("must not save\r/save\r");
  await app.see("Refused [stale-snapshot]: File changed while you edited");
  await app.see(/2:[A-F0-9]{4} update/);
  await app.see("› ");
  assert.equal(readFileSync(path, "utf8"), "concurrent\r\nupdate\r\n");
  await app.line("/new notes.txt", "Creating notes.txt");
  app.send("discard this\r/cancel\r");
  await app.see("Draft discarded");
  await app.see("› ");
  assert.throws(() => readFileSync(join(workspace, "notes.txt")), { code: "ENOENT" });
  await app.line("/new notes.txt", "Creating notes.txt");
  app.send("created\r/save\r");
  await app.see("Saved notes.txt");
  await app.see("› ");
  assert.equal(readFileSync(join(workspace, "notes.txt"), "utf8"), "created\n");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("the read-only terminal streams a confined command, cancels it and can run the next one", mac, async (t) => {
  const workspace = fixture(t);
  const path = join(workspace, "work.txt");
  writeFileSync(path, "unchanged\n");
  const app = terminal(t, workspace);
  await app.see("› ");
  await app.see("● Ready  ◇ Read-only  Context: no model  ∑ Tokens: 0");
  await app.line("/edit work.txt#1 1", /Refused \[read-only\].*\nNext: Relaunch with --write/);
  app.send("/run printf '%s%s\\n' 'stream-' 'marker'; /bin/sleep 10; printf '%s%s\\n' 'end-' 'marker'\r");
  await app.see("stream-marker");
  expectReadableStatus(app.raw(), "▸ Running  ◇ Read-only  Context: no model  ∑ Tokens: 0");
  app.send("\x03");
  await app.see("Refused [command-cancelled]");
  await app.see("› ");
  await app.line("/run printf blocked > work.txt", /Command exited [1-9]/);
  await app.line("/run /bin/cat work.txt", /unchanged\n+Command passed/);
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
  assert.match(app.raw(), new RegExp(`\\x1b\\[25;1H[^\\n]*${rule}[^\\n]*\\x1b\\[26;1H[^\\n]*› [^\\n]*\\x1b\\[27;1H[^\\n]*${rule}[^\\n]*\\x1b\\[28;1H`));
  await app.line("/new input.txt", "Creating input.txt");
  const long = "unbroken-text-".repeat(10) + "界";
  app.send(`${long}\x01start-\x05-end\r/save\r`);
  await app.see("Saved input.txt");
  assert.equal(readFileSync(join(workspace, "input.txt"), "utf8"), `start-${long}-end\n`);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("commands scroll below the title and Page Up brings older output back", mac, async (t) => {
  const app = terminal(t, fixture(t));
  await app.see("◆ Chipolata");
  await app.see("› ");
  await app.line("/run printf 'early-%s\\n' line; for i in {1..24}; do echo \"$i\"; done; printf 'final-%s\\n' line", "Command passed");
  const raw = app.raw();
  assert.match(raw, /\x1b\[3;24r/);
  assert.doesNotMatch(raw.slice(raw.indexOf("early-line"), raw.indexOf("final-line")), /◆ Chipolata|\x1b\[2J/);
  app.send("\x1b[5~");
  await app.see("early-line");
  app.send("\x1b[6~");
  await app.see("final-line");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("slash suggestions describe real commands and Tab completes without executing", mac, async (t) => {
  const app = terminal(t, fixture(t));
  await app.see("› ");
  app.send("/sta");
  await app.see(/› \/status\s+Show access, model context and token usage/);
  app.send("\t");
  await app.see("› /status ");
  assert.doesNotMatch(app.screen(), /^> \/status /m);
  app.send("\r");
  await app.see("Ready | Read-only | Context: no model | Tokens: 0");
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
});

test("a narrow NO_COLOR terminal keeps the full status without repeated announcements", mac, async (t) => {
  const app = terminal(t, fixture(t), { columns: 24, noColour: true });
  const ready = "Ready | Read-only\nContext: no model\nTokens: 0\n";
  await app.see(ready);
  await app.see("> ");
  await app.line("/help", "Commands\n");
  assert.equal(app.screen().match(/^Ready \| Read-only$/gm)?.length, 1);
  await app.line("/status", ready);
  assert.doesNotMatch(app.raw(), /\x1b\[[\d;]*m/);
  app.send("/quit\r");
  assert.deepEqual(await app.closed, [0, null]);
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
