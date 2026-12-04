import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

declare const Bun: {
  spawn(cmd: string[], options: { env: Partial<NodeJS.ProcessEnv>;
    terminal: { cols: number; rows: number; data(terminal: unknown, chunk: Uint8Array): void } }): {
    exited: Promise<number>; kill(): void; terminal: { close(): void; write(text: string): void };
  };
};

const program = new URL("./cook-view.ts", import.meta.url).href;
const commit = "af74b4dc63799722b354f6cecdd537cfaf01bf3d9";

for (const [columns, pixels] of [[48, true], [108, true], [108, false]] as const) {
  test(`a ${columns}-column managed pane keeps ${pixels ? "high-res" : "fallback"} Chip bottom right through hand-in`, { timeout: 3000 }, async t => {
    const home = mkdtempSync("/private/tmp/chipolata-cook-view-");
    t.after(() => rmSync(home, { recursive: true, force: true }));
    if (pixels) {
      const fonts = join(home, "Library", "Fonts");
      mkdirSync(fonts, { recursive: true });
      copyFileSync(new URL("../jstack/mascot/term/ChipolataPixels.otf", import.meta.url), join(fonts, "ChipolataStatus.otf"));
    }
    const decoder = new TextDecoder();
    let output = "";
    const child = Bun.spawn([process.execPath, "--config=/dev/null", "--no-env-file", "--no-install", "-e", String.raw`
      import { cookView } from ${JSON.stringify(program)};
      const view = cookView(process.stdout, { card: "CHP-6", title: "Clarify standalone use", workspace: process.cwd() });
      view.signedIn("gpt-6.2-sol");
      view.sink.tool({name: "update_todos", todos: [{task: "Check the overview", done: false}]});
      view.sink.usage({totalTokens: 68374, apiPriceMicrousd: 279469});
      view.sink.text("Updated the overview.\n");
      view.sink.tool({name: "update_todos", todos: [{task: "Check the overview", done: true}]});
      view.handedIn(${JSON.stringify(commit)});
      view.close();
    `], {
      env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" },
      terminal: { cols: columns, rows: 28, data(_, bytes) { output += decoder.decode(bytes, { stream: true }); } },
    });
    t.after(() => child.terminal.close());
    assert.equal(await child.exited, 0, output);
    if (columns === 108 && pixels && process.env.CHIPOLATA_MANAGED_VISUAL)
      writeFileSync(process.env.CHIPOLATA_MANAGED_VISUAL, output);
    const text = stripVTControlCharacters(output);
    assert.match(text, /Chipolata/);
    assert.match(text, /CHP-6/);
    assert.match(text, /Scoped · US\$0\.28/);
    assert.match(text, /Updated the overview\./);
    assert.ok(text.includes(commit));
    assert.doesNotMatch(text, /API estimate|Scoped writes|"type":"usage"|\/auth|\/help|Handed in · Card/);
    assert.doesNotMatch(output, /\x1b\[\?1049[hl]/);
    const phases = ["Signing in", "Working", "Done"];
    for (const [i, phase] of phases.entries()) {
      const frame = output.slice(output.lastIndexOf(phase), i + 1 === phases.length ? undefined : output.lastIndexOf(phases[i + 1]!));
      const chip = frame.match(new RegExp(`\\x1b\\[26;${columns - 15}H([^]*?)\\x1b\\[B`))?.[1];
      assert.ok(chip, `Chip must be in the bottom-right slot during ${phase}`);
      if (pixels) assert.match(chip, /[\u{F4000}-\u{F4FFF}]/u);
      else assert.match(chip, /\x1b\[38;2;166;176;186m/);
    }
  });
}

test("the idle pane paints only high-res Chip asleep and stays open until Ctrl+C", { timeout: 3000 }, async t => {
  const home = mkdtempSync("/private/tmp/chipolata-cook-idle-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const fonts = join(home, "Library", "Fonts");
  mkdirSync(fonts, { recursive: true });
  const art = new URL("../jstack/mascot/term/", import.meta.url);
  copyFileSync(new URL("ChipolataPixels.otf", art), join(fonts, "ChipolataStatus.otf"));
  const rows = readFileSync(new URL("status-pixels.ans", art), "utf8").split("\n");
  const asleep = stripVTControlCharacters(rows[10]! + rows[11]!);
  const clock = join(home, "clock.ts");
  writeFileSync(clock, `const later = setTimeout;
globalThis.setTimeout = (task, ms, ...args) => later(task, ms === 30000 ? 1 : ms, ...args);`);
  const painted = Promise.withResolvers<void>();
  const decoder = new TextDecoder();
  let output = "";
  const child = Bun.spawn([process.execPath, "--config=/dev/null", "--no-install", "--no-env-file", "--preload", clock,
    new URL("./cook-idle.ts", import.meta.url).pathname], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    terminal: { cols: 108, rows: 28, data(_, bytes) {
      output += decoder.decode(bytes, { stream: true });
      if (stripVTControlCharacters(output).includes(asleep)) painted.resolve();
    } },
  });
  t.after(() => { child.terminal.close(); child.kill(); });
  await Promise.race([painted.promise, child.exited.then(code => { throw new Error(`Idle pane exited before Chip slept (${code})`); })]);
  assert.match(output, /^\x1b7\x1b\[26;93H/);
  assert.equal(stripVTControlCharacters(output.replace(/\x1b[78]/g, "")), asleep);
  child.terminal.write("\x03");
  assert.equal(await child.exited, 0);
});
