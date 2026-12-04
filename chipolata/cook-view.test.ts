import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

declare const Bun: {
  spawn(cmd: string[], options: { env: Partial<NodeJS.ProcessEnv>;
    terminal: { cols: number; rows: number; data(terminal: unknown, chunk: Uint8Array): void } }): {
    exited: Promise<number>; terminal: { close(): void };
  };
};

const program = new URL("./cook-view.ts", import.meta.url).href;
const commit = "af74b4dc63799722b354f6cecdd537cfaf01bf3d9";

for (const columns of [48, 108]) {
  test(`a ${columns}-column cook pane keeps Chip bottom right from sign-in through hand-in`, { timeout: 3000 }, async t => {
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
      env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin", LC_ALL: "C" },
      terminal: { cols: columns, rows: 28, data(_, bytes) { output += decoder.decode(bytes, { stream: true }); } },
    });
    t.after(() => child.terminal.close());
    assert.equal(await child.exited, 0, output);
    if (columns === 108 && process.env.CHIPOLATA_MANAGED_VISUAL)
      writeFileSync(process.env.CHIPOLATA_MANAGED_VISUAL, output);
    const text = stripVTControlCharacters(output);
    assert.match(text, /Chipolata/);
    assert.match(text, /CHP-6/);
    assert.match(text, /Scoped · US\$0\.28/);
    assert.match(text, /Updated the overview\./);
    assert.ok(text.includes(commit));
    assert.doesNotMatch(text, /API estimate|Scoped writes|"type":"usage"|\/auth|\/help|Handed in · Card/);
    assert.doesNotMatch(output, /\x1b\[\?1049[hl]/);
    for (const phase of ["Signing in", "Working", "Done"]) {
      const frame = output.slice(output.lastIndexOf(phase));
      assert.match(frame, new RegExp(`^${phase}[^]*?\\x1b\\[26;${columns - 15}H\\x1b\\[38;2;166;176;186m[^]*?\\x1b\\[B`),
        `Chip must be in the bottom-right slot during ${phase}`);
    }
  });
}
