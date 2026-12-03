import { spawnSync } from "node:child_process";
import path from "node:path";
import { hereAt, NodetermError, recorded, tidy } from "../canvas.ts";
import { NODES } from "../kitchen.ts";

const [root, shim] = process.argv.slice(2);
const run = (call: string[]) => {
  const r = spawnSync("sh", [shim, ...call], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new NodetermError("canvas-call", `nodeterm ${call.join(" ")} failed: ${(r.stderr || r.stdout || r.error?.message || "").trim()}`);
  return r.stdout;
};
try {
  tidy(run, false, recorded(path.join(root, NODES)), hereAt(root));
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = e instanceof NodetermError ? (e.code === "moved-other" ? 42 : 41) : 1;
}
