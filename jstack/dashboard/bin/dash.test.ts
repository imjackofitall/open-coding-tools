// dash start against stand-ins: a copy of bin/dash in a throwaway kitchen, a stand-in display, a stand-in Keychain,
// and a stand-in nodeterm that answers `list` from a canvas file and records every call, as canvas.test.ts's does.
// Run: bun test jstack/dashboard/bin/dash.test.ts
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
const executable = () => path.join(t, "repo/dashboard/bin/dash");
const SEED = "ab".repeat(32);

let t = "";
let env = process.env;
const calls = () => (fs.existsSync(path.join(t, "calls")) ? fs.readFileSync(path.join(t, "calls"), "utf8").trim().split("\n") : []);
const dash = (...args: string[]) => spawnSync(executable(), args, { encoding: "utf8", timeout: 60_000, env });

beforeEach(async () => {
  t = fs.mkdtempSync(path.join(os.tmpdir(), "dash-test-"));
  const d = path.join(t, "repo/dashboard");
  const files: Record<string, string> = {
    "repo/dashboard/package.json": fs.readFileSync(path.join(DASHBOARD, "package.json"), "utf8"),
    "repo/dashboard/dash.config.ts": 'export default { kitchen: "plate", chef: "Ann", repo: { root: "..", remote: "origin" }, port: Number(process.env.DASH_PORT), modules: [] };\n',
    "repo/dashboard/.next/BUILD_ID": "test\n",
    // The display: a page on its port.
    "repo/dashboard/node_modules/next/dist/bin/next": `const port = +process.argv[process.argv.indexOf("-p") + 1];
require("node:http").createServer((req, res) => res.end("ok")).listen(port, "127.0.0.1");\n`,
    "bin/security": '#!/bin/sh\necho "$*" >> "$STUB/security-calls"\n',
    // jstack's owner-key helper, which gives the seed once the chef approves with Touch ID.
    "bin/owner-key": `#!/bin/sh\necho "$*" >> "$STUB/owner-key-calls"\n[ "$1" = read ] && echo ${SEED}\n`,
    "bin/launchctl": '#!/bin/sh\necho "$*" >> "$STUB/launchctl-calls"\n',
    "bin/open": '#!/bin/sh\necho "$*" >> "$STUB/open-calls"\nexit 99\n',
    nodeterm: '#!/bin/sh\necho "$*" >> "$STUB/calls"\n',
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(t, f)), { recursive: true });
    fs.writeFileSync(path.join(t, f), text);
  }
  for (const name of ["security", "owner-key", "launchctl", "open"]) fs.chmodSync(path.join(t, "bin", name), 0o755);
  if (process.versions.bun) fs.symlinkSync(process.execPath, path.join(t, "bin/bun"));
  // A copy, as dash finds its config and build beside itself; what it imports stays jstack's own.
  fs.mkdirSync(path.join(d, "bin"));
  fs.copyFileSync(path.join(BIN, "dash"), path.join(d, "bin/dash"));
  fs.chmodSync(executable(), 0o755);
  fs.symlinkSync(path.join(DASHBOARD, "core"), path.join(d, "core"));
  fs.symlinkSync(path.join(DASHBOARD, "../executive-chef"), path.join(t, "repo/executive-chef"));
  assert.equal(spawnSync("git", ["init", "-q", path.join(t, "repo")]).status, 0);
  // A free port, as other stations' tests listen at the same time.
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address() as net.AddressInfo;
  s.close();
  env = { ...process.env, HOME: path.join(t, "home"), PATH: `${path.join(t, "bin")}:${process.env.PATH}`, STUB: t, DASH_NODETERM: path.join(t, "nodeterm"), DASH_OWNER_KEY: path.join(t, "bin/owner-key"), DASH_PORT: String(port), NODETERM_NODE_ID: "term-chef" };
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
  assert.deepEqual([calls(), fs.existsSync(path.join(t, "security-calls")), fs.existsSync(path.join(t, "owner-key-calls"))], [[], false, false]);
});

test("dash open leaves a board the chef dragged above the CLI height limit in place", async (test) => {
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ code: "proof" })));
  test.after(() => server.close());
  server.listen(Number(env.DASH_PORT), "127.0.0.1");
  await once(server, "listening");
  fs.writeFileSync(path.join(t, "nodeterm"), '#!/bin/sh\necho "$*" >> "$STUB/calls"\ncase $1 in list) cat "$STUB/list";; esac\n');
  fs.writeFileSync(path.join(t, "list"), CANVAS);
  const child = spawn(executable(), ["open", "--canvas"], { env });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [code] = await once(child, "close");
  assert.equal(code, 2, stderr);
  assert.match(stderr, /2088 by 1680.*left in place/);
  assert.deepEqual(calls(), ["list --geometry=on"]);
});

/** dash open against a stand-in display that counts the owner-key POSTs it is given; resolves its exit and stderr. */
async function opened(test: { after: (fn: () => void) => void }, args: string[]) {
  const display = { posts: 0 };
  const server = http.createServer((req, res) => (req.url === "/api/owner" && display.posts++, res.end(JSON.stringify({ code: "proof" }))));
  test.after(() => server.close());
  server.listen(Number(env.DASH_PORT), "127.0.0.1");
  await once(server, "listening");
  const child = spawn(executable(), ["open", ...args], { env });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [code] = await once(child, "close");
  return { code, stderr, display };
}

const REFUSES = '#!/bin/sh\necho "owner-key: your key for $3 was not unlocked: Canceled by user." >&2\nexit 1\n';

test("dash open reads the kitchen's own key from owner-key", async (test) => {
  await opened(test, []);
  assert.equal(fs.readFileSync(path.join(t, "owner-key-calls"), "utf8"), "read --account plate\n");
});

test("R-JSTK-51 dash open the chef refuses gives the display no key", async (test) => {
  fs.writeFileSync(path.join(t, "bin/owner-key"), REFUSES);
  const { display } = await opened(test, ["--canvas"]);
  assert.deepEqual([display.posts, calls(), fs.existsSync(path.join(t, "open-calls"))], [0, [], false]);
});

test("R-JSTK-51 dash open the chef refuses says why", async (test) => {
  fs.writeFileSync(path.join(t, "bin/owner-key"), REFUSES);
  const { stderr } = await opened(test, ["--canvas"]);
  assert.match(stderr, /^no owner key, so the display was not opened with it: owner-key: your key for plate was not unlocked: Canceled by user\.\n  fix: .*dash open\n$/);
});

test("a launch agent starts the built loopback display and removing the agent leaves it running", { skip: process.platform !== "darwin" }, () => {
  const install = dash("service", "install");
  assert.equal(install.status, 0, install.stdout + install.stderr);
  const file = path.join(env.HOME!, "Library/LaunchAgents/com.jstack.dash.plate.plist");
  const args = spawnSync("plutil", ["-extract", "ProgramArguments", "json", "-o", "-", file], { encoding: "utf8" });
  assert.equal(args.status, 0, args.stdout + args.stderr);
  const [command, ...argv] = JSON.parse(args.stdout) as string[];
  const start = spawnSync(command!, argv, { cwd: path.dirname(path.dirname(executable())), env, encoding: "utf8", timeout: 60_000 });
  assert.equal(start.status, 0, start.stdout + start.stderr);
  const remove = dash("service", "remove");
  assert.equal(remove.status, 0, remove.stdout + remove.stderr);
  assert(!fs.existsSync(file));
  assert.match(fs.readFileSync(path.join(t, "launchctl-calls"), "utf8"), /bootout gui\/\d+\/com\.jstack\.dash\.plate\nbootstrap gui\/\d+ .*\.plist\nbootout gui\/\d+\/com\.jstack\.dash\.plate\n/);
  assert.equal(dash("status").status, 0);
  assert(!fs.existsSync(path.join(t, "security-calls")) && !fs.existsSync(path.join(t, "owner-key-calls")));
});
