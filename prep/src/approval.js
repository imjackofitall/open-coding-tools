import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { capture, shq } from "./run.js";

const gitRouting = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS)$/;

export async function checkoutApproval(repo) {
  const argv = [path.join(os.userInfo().homedir, "Library/Application Support/jstack/bin/jstack"), "init", "--status"];
  const cmd = shq(argv);
  const fix = `cd ${shq([repo])} && ${cmd}`;
  const refusal = (message) => ({ exit: 3, cmd, code: "checkout-approval-required", message, fix });
  const uid = process.getuid?.();
  if (process.platform !== "darwin" || uid === undefined || uid === 0) return refusal("checkout approval requires your local Mac login user");
  for (let p = argv[0]; ; p = path.dirname(p)) {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st || (st.uid !== 0 && st.uid !== uid) || (st.mode & 0o022) !== 0 ||
        !(p === argv[0] ? st.uid === uid && st.isFile() : st.isDirectory()))
      return refusal(`checkout approval requires your installed user-owned jstack: ${p} is missing or writable by others`);
    if (p === "/") break;
  }
  const override = Object.keys(process.env).find((key) => gitRouting.test(key));
  if (override) return refusal(`unset ${override} before running prep so Git writes to the approved checkout`);
  const r = await capture(argv, { cwd: repo, env: {} });
  return r.code === 0 ? null : refusal(`checkout approval required for ${repo}: ${r.err.trim() || `status exited ${r.code}`}`);
}
