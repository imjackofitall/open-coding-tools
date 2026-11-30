import fs from "node:fs";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { latest, now, peek, ranLog, register, setRoot } from "./run";

const scratch = path.resolve(import.meta.dirname, "../../../../.scratch/test/d2");
fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, "run-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
setRoot(root);

// node itself is the program, so the tests need nothing installed and no shell.
const node = process.execPath;
const echo = [node, "-e", "process.stdout.write(process.argv.slice(1).join('|'))"];
register({
  echoAny: { argv: echo, arg: /^.+$/, ttl: 0 },
  echoId: { argv: echo, arg: /^[A-Z]+-\d+$/, ttl: 60_000 },
  plain: { argv: echo, ttl: 60_000 },
  save: { argv: [node, "-e", "process.stdin.pipe(process.stdout)"], input: true, ttl: 0 },
  cwd: { argv: [node, "-e", "process.stdout.write(process.cwd())"], ttl: 60_000 },
});

test("a command line, a shell script or an unregistered name is refused", () => {
  expect(() => register({ bad: { argv: ["git log | head"], ttl: 1 } })).toThrow(/not a command line/);
  expect(() => register({ bad: { argv: ["/bin/sh", "-c", "git log"], ttl: 1 } })).toThrow(/no shell scripts/);
  expect(() => register({ bad: { argv: ["bash", "-c", "rm -rf ~"], ttl: 1 } })).toThrow(/no shell scripts/);
  expect(() => register({ plain: { argv: ["git", "status"], ttl: 1 } })).toThrow(/already registered/);
  expect(() => latest("git status; rm -rf ~")).toThrow(/not an allowed command/);
  expect(() => peek("rm")).toThrow(/not an allowed command/);
  return expect(now("rm")).rejects.toThrow(/not an allowed command/);
});

test("an argument outside the pattern, a missing one or one the command takes none of is refused before anything runs", async () => {
  const ran = ranLog.length;
  for (const arg of ["INV-1; rm -rf ~", "INV-1\n--exec=x", "--upload-pack=x", ""]) expect(() => latest("echoId", arg)).toThrow(/not allowed/);
  expect(() => latest("echoId")).toThrow(/not allowed/);
  expect(() => latest("plain", "x")).toThrow(/not allowed/);
  await expect(now("echoId", "$(id)")).rejects.toThrow(/not allowed/);
  expect(ranLog.length).toBe(ran);
});

test("an allowed argument reaches the program as one literal entry, never through a shell", async () => {
  const r = await now("echoAny", "a; echo pwned $(id) `id` > x");
  expect(r).toMatchObject({ code: 0, stdout: "a; echo pwned $(id) `id` > x" });
  expect(fs.existsSync(path.join(root, "x"))).toBe(false);
});

test("a write runs only through now(), with its input on stdin", async () => {
  expect(() => latest("save")).toThrow(/only through now/);
  expect(() => latest("echoAny", "x")).toThrow(/only through now/);
  await expect(now("save")).rejects.toThrow(/missing input/);
  await expect(now("plain", undefined, "text")).rejects.toThrow(/unexpected/);
  expect(await now("save", undefined, "the plan")).toMatchObject({ code: 0, stdout: "the plan" });
});

test("a read runs once per TTL from the root, and the cached result is served in between", async () => {
  expect(latest("cwd")).toEqual({ done: false });
  const runs = () => ranLog.filter((l) => l.includes("process.stdout.write(process.cwd())")).length;
  await expect.poll(() => latest("cwd").done).toBe(true);
  expect(latest("cwd")).toMatchObject({ code: 0, stdout: fs.realpathSync(root) });
  expect(runs()).toBe(1);
  // A shorter pace from the caller refreshes it.
  latest("cwd", undefined, -1);
  expect(runs()).toBe(2);
});
