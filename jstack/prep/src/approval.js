import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { capture, shq } from "./run.js";

const gitRouting = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS)$/;
export const gitRoutingOverride = () => Object.keys(process.env).find((key) => gitRouting.test(key));

function readNonce(marker) {
  let fd;
  try {
    fd = fs.openSync(marker, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (st.isFile() && st.size === 65) {
      const bytes = fs.readFileSync(fd, "utf8");
      if (/^[0-9a-f]{64}\n$/.test(bytes)) return bytes.slice(0, 64);
    }
    throw new Error(`invalid checkout installation marker: ${marker}`);
  } finally {
    fs.closeSync(fd);
  }
}

export async function installationNonce(repo, allowPending = false) {
  const common = await capture(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repo, env: {} });
  if (common.code !== 0) throw new Error(common.err.trim() || "cannot locate the Git common directory");
  const dir = common.out.trimEnd();
  const live = readNonce(path.join(dir, "jstack-installation"));
  return live ?? (allowPending ? readNonce(path.join(dir, "jstack-removal-pending")) : null);
}

export async function checkoutApproval(repo, expected) {
  const argv = [path.join(os.userInfo().homedir, "Library/Application Support/jstack/bin/jstack"), "init", "--adoption-status"];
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
  const override = gitRoutingOverride();
  if (override) return refusal(`unset ${override} before running prep so Git writes to the approved checkout`);
  const r = await capture(argv, { cwd: repo, env: {} });
  if (r.code !== 0) return refusal(`checkout approval required for ${repo}: ${r.err.trim() || `status exited ${r.code}`}`);
  try {
    const approval = await installationNonce(repo);
    if (approval !== null && (expected === undefined || approval === expected)) return { approval };
    return refusal(`checkout approval changed for ${repo}; run prep again under the current approval`);
  } catch (e) {
    return refusal(e.message);
  }
}
