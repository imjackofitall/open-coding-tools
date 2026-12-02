// dash start against stand-ins: a copy of bin/dash in a throwaway kitchen, a stand-in display, a stand-in Keychain,
// and a stand-in nodeterm that answers `list` from a canvas file and records every call, as canvas.test.ts's does.
// Run: node --test jstack/dashboard/bin/dash.test.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const BIN = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD = path.dirname(BIN);
const ROOT = path.resolve(DASHBOARD, "../..");
const SEED = "ab".repeat(32);

let t = "";
let env = process.env;
const calls = () => (fs.existsSync(path.join(t, "calls")) ? fs.readFileSync(path.join(t, "calls"), "utf8").trim().split("\n") : []);
const dash = (...args: string[]) => spawnSync(process.execPath, [path.join(t, "repo/dashboard/bin/dash"), ...args], { encoding: "utf8", timeout: 60_000, env });

beforeEach(async () => {
  t = fs.mkdtempSync(path.join(os.tmpdir(), "dash-test-"));
  const d = path.join(t, "repo/dashboard");
  const files: Record<string, string> = {
    "repo/dashboard/dash.config.ts": 'export default { kitchen: "plate", chef: "Ann", repo: { root: "..", remote: "origin" }, port: Number(process.env.DASH_PORT), modules: [] };\n',
    "repo/dashboard/.next/BUILD_ID": "test\n",
    // The display: a page on its port.
    "repo/dashboard/node_modules/next/dist/bin/next": `const port = +process.argv[process.argv.indexOf("-p") + 1];
require("node:http").createServer((req, res) => res.end("ok")).listen(port, "127.0.0.1");\n`,
    "bin/security": `#!/bin/sh\necho "$*" >> "$STUB/security-calls"\n[ "$1" = find-generic-password ] && printf %s ${SEED}\n`,
    nodeterm: '#!/bin/sh\necho "$*" >> "$STUB/calls"\n',
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(t, f)), { recursive: true });
    fs.writeFileSync(path.join(t, f), text);
  }
  fs.chmodSync(path.join(t, "bin/security"), 0o755);
  // A copy, as dash finds its config and build beside itself; what it imports stays jstack's own.
  fs.mkdirSync(path.join(d, "bin"));
  fs.copyFileSync(path.join(BIN, "dash"), path.join(d, "bin/dash"));
  fs.symlinkSync(path.join(DASHBOARD, "core"), path.join(d, "core"));
  fs.symlinkSync(path.join(DASHBOARD, "../executive-chef"), path.join(t, "repo/executive-chef"));
  const rolldown = [DASHBOARD, ROOT].map((r) => path.join(r, "node_modules/rolldown")).find((p) => fs.existsSync(p));
  if (!rolldown) throw new Error("no rolldown: run npm install at the repo root");
  fs.symlinkSync(rolldown, path.join(d, "node_modules/rolldown"));
  assert.equal(spawnSync("git", ["init", "-q", path.join(t, "repo")]).status, 0);
  // A free port, as other stations' tests listen at the same time.
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address() as net.AddressInfo;
  s.close();
  env = { ...process.env, HOME: path.join(t, "home"), PATH: `${path.join(t, "bin")}:${process.env.PATH}`, STUB: t, DASH_NODETERM: path.join(t, "nodeterm"), DASH_PORT: String(port), NODETERM_NODE_ID: "term-chef" };
  delete env.DASH_ROOT;
});

afterEach(() => {
  dash("stop");
  fs.rmSync(t, { recursive: true, force: true });
});

// The chef's canvas after a rebuild: his terminal in the Executive chef frame, and the board in Your view beside it at
// the size he gave it, holding no owner key since the display restarted.
const CANVAS = `group-chef [group] Executive chef @ 0,0 1560×1848
term-chef [terminal] Executive chef @ 28,62 1488×1752 in group-chef — WORKING
group-view [group] Your view @ 1608,0 2144×1776
web-old [web] Board · plate @ 1636,62 2088×1680 in group-view
`;

test("DASH-59 dash start leaves the board on the canvas as it is and never reads the owner key", () => {
  fs.writeFileSync(path.join(t, "list"), CANVAS);
  const r = dash("start");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual([calls(), fs.existsSync(path.join(t, "security-calls"))], [[], false]);
});

test("dash open leaves a board the chef dragged above the CLI height limit in place", async (test) => {
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ code: "proof" })));
  test.after(() => server.close());
  server.listen(Number(env.DASH_PORT), "127.0.0.1");
  await once(server, "listening");
  fs.writeFileSync(path.join(t, "nodeterm"), '#!/bin/sh\necho "$*" >> "$STUB/calls"\ncase $1 in list) cat "$STUB/list";; esac\n');
  fs.writeFileSync(path.join(t, "list"), CANVAS);
  const child = spawn(process.execPath, [path.join(t, "repo/dashboard/bin/dash"), "open", "--canvas"], { env });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [code] = await once(child, "close");
  assert.equal(code, 2, stderr);
  assert.match(stderr, /2088 by 1680.*left in place/);
  assert.deepEqual(calls(), ["list --geometry=on"]);
});
