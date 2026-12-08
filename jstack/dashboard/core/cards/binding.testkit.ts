// Test fixtures for the older routes a bound kitchen refuses: a binding record in a checkout's Git common folder,
// and the cutover's fence, an exclusive hold of the old source lock in another process.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { SYSTEM_LIBC } from "../account.ts";
import type { BindingState } from "./binding.ts";

const commonDir = (root: string) => spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).stdout.trim();

/** Writes the checkout's binding record in `state`, its integration ref `ref`. */
export function bind(root: string, state: BindingState, ref = "refs/heads/main"): void {
  const dir = path.join(commonDir(root), "jstack");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "binding.json"), JSON.stringify({ state, binding: { kitchen: "test", integration_ref: ref } }));
}

/** Holds the old source lock exclusively in another process, as the cutover's fence does, until `ms` pass; then it
 *  writes the binding `then` and lets go. Resolves once the lock is held. */
export async function fence(root: string, then: BindingState, ms = 400): Promise<void> {
  const dir = path.join(commonDir(root), "jstack");
  fs.mkdirSync(dir, { recursive: true });
  // A Bun child takes the same BSD lock jstack takes, so it stands in for the cutover.
  const script = `const { dlopen, FFIType } = require("bun:ffi"); const fs = require("node:fs");
const { flock } = dlopen(${JSON.stringify(SYSTEM_LIBC)}, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols;
const fd = fs.openSync(process.env.LOCK, "a"); if (flock(fd, 2) !== 0) process.exit(9);
process.stdout.write("held\\n");
setTimeout(() => { fs.writeFileSync(process.env.BINDING, process.env.RECORD); fs.closeSync(fd); }, Number(process.env.MS));`;
  const env = { ...process.env, LOCK: path.join(dir, "old-source.lock"), BINDING: path.join(dir, "binding.json"), RECORD: JSON.stringify({ state: then, binding: { kitchen: "test" } }), MS: String(ms) };
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"], env });
  const [first] = await Promise.race([once(child.stdout, "data"), once(child, "exit")]);
  if (!String(first).includes("held")) throw new Error(`the fence exited ${first} before holding the lock`);
}
