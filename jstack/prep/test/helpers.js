// Fixture checkouts and kitchens in a temp directory, prep run as a child or in process, and tree hashes.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Events } from "../src/events.js";

export const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const SRC = path.join(REPO, "jstack", "prep", "src");

export const tmp = (name = "prep-test-") => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));

// jstack's owner-key helper is found on the PATH, as an owner-key stub each test puts there, never the account's
// own: no prep test reaches the chef's key. With no stub, the probe finds no key.
process.env.DASH_OWNER_KEY = "owner-key";

export function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Chef");
  git(dir, "config", "user.email", "chef@example.com");
  git(dir, "config", "commit.gpgsign", "false");
}

export function commit(dir, msg = "fixture") {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", msg);
}

/** prep's own files, without the show, so a fixture checkout runs the plain face. */
function copyPrep(oct) {
  fs.cpSync(SRC, path.join(oct, "jstack", "prep", "src"), { recursive: true, filter: (p) => !p.startsWith(path.join(SRC, "show")) });
  fs.copyFileSync(path.join(REPO, "jstack", "prep", "prep"), path.join(oct, "jstack", "prep", "prep"));
}

// Keep the real copy CLI (including its argument parsing and output), but give the
// fixture executable an approval check that cannot reach the login user's grants.
export function copyFixture(parent) {
  const bin = path.join(parent, "fixture-bin");
  fs.mkdirSync(bin, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(bin, "build-"));
  const exe = path.join(bin, "jstack");
  const native = path.join(REPO, "jstack", "cli", "go");
  const source = "copy_fixture_test.go";
  const files = fs.readdirSync(native).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"));
  try {
    for (const f of files) fs.symlinkSync(path.join(native, f), path.join(cwd, f));
    // go:embed refuses a symlink, so the package's embedded files are copied.
    for (const f of fs.readdirSync(native).filter((f) => f.endsWith(".json"))) fs.copyFileSync(path.join(native, f), path.join(cwd, f));
    fs.copyFileSync(path.join(import.meta.dirname, source), path.join(cwd, source));
    execFileSync(process.env.GO ?? "go", ["test", "-c", "-o", exe, ...files, source], {
      cwd,
      env: { ...process.env, GO111MODULE: "off", CGO_ENABLED: "0", GOTOOLCHAIN: "local", GOENV: "off", GOFLAGS: "" },
      stdio: "inherit",
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  return exe;
}

function useFixtureCopy(oct) {
  const cli = path.join(oct, "jstack", "cli");
  // The kitchen's synced CLI must find the same fixture as the source CLI,
  // even when a gate has set JSTACK_NATIVE_DIR for the other native tools.
  fs.renameSync(path.join(cli, "entry.ts"), path.join(cli, "entry-production.ts"));
  fs.writeFileSync(path.join(cli, "entry.ts"), `import path from "node:path";
import { nativeTool as productionTool } from "./entry-production.ts";
export * from "./entry-production.ts";
export function nativeTool(name: string, entry: string): string {
  return name === "jstack"
    ? path.resolve(path.dirname(entry), "../../../fixture-bin/jstack")
    : productionTool(name, entry);
}
`);
}

/**
 * A checkout beside its kitchens, as a fresh public clone has it: <parent>/open-coding-tools with jstack/ as this
 * repo's working tree has it (the files git tracks or would add, so node_modules and builds stay out) and prep's
 * files, committed. Its ignored node_modules links to the installed packages (PREP_DEPS, or this repo's by default).
 * stub: a jstack.ts to use instead. installed: false leaves node_modules out.
 * approved: use fixture-only approval for sibling kitchens, never the login user's grant.
 */
export function checkout(parent = tmp(), { stub, installed = true, approved = false } = {}) {
  const oct = path.join(parent, "open-coding-tools");
  init(oct);
  if (stub) {
    fs.mkdirSync(path.join(oct, "jstack", "cli"), { recursive: true });
    fs.writeFileSync(path.join(oct, "jstack", "worker.md"), "# worker\n");
    fs.writeFileSync(path.join(oct, "jstack", "cli", "jstack.ts"), stub);
  } else {
    const files = git(REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "jstack", ":(exclude)jstack/prep").split("\0");
    for (const f of files.filter((f) => f && fs.existsSync(path.join(REPO, f)))) {
      fs.mkdirSync(path.dirname(path.join(oct, f)), { recursive: true });
      fs.cpSync(path.join(REPO, f), path.join(oct, f), { verbatimSymlinks: true });
    }
  }
  if (installed) {
    fs.symlinkSync(path.resolve(process.env.PREP_DEPS ?? path.join(REPO, "node_modules")), path.join(oct, "node_modules"));
    fs.appendFileSync(path.join(oct, ".git", "info", "exclude"), "/node_modules\n");
  }
  copyPrep(oct);
  const bin = path.join(parent, "fixture-bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "owner-key"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "launchctl"), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  if (approved) {
    const approval = path.join(oct, "jstack", "prep", "src", "approval.js");
    fs.renameSync(approval, path.join(path.dirname(approval), "approval-production.js"));
    fs.writeFileSync(approval, `import fs from "node:fs";
import path from "node:path";
import { installationNonce } from "./approval-production.js";
export { gitRoutingOverride, installationNonce } from "./approval-production.js";
const parent = path.resolve(import.meta.dirname, "../../../..");
export async function checkoutApproval(repo, expected) {
  if (path.dirname(fs.realpathSync(repo)) !== parent || path.basename(repo) === "open-coding-tools") {
    return { exit: 3, code: "checkout-approval-required", message: "not a fixture kitchen" };
  }
  const approval = await installationNonce(repo);
  return expected === undefined || expected === approval ? { approval }
    : { exit: 3, code: "checkout-approval-required", message: "fixture checkout approval changed" };
}
`);
    if (!stub) {
      copyFixture(parent);
      useFixtureCopy(oct);
    }
  }
  commit(oct);
  return { parent, oct };
}

/** A git repo beside the checkout, with one commit. ignore: its .gitignore. */
export function kitchen(parent, name = "plate", { ignore } = {}) {
  const dir = path.join(parent, name);
  init(dir);
  fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\n`);
  if (ignore) fs.writeFileSync(path.join(dir, ".gitignore"), ignore);
  commit(dir);
  return dir;
}

/** Run a checkout's prep as a child. Resolves {exit, out, err}. onOut sees stdout as it comes, with the child. */
export function prep(oct, args, { cwd, env = {}, onOut } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(oct, "jstack", "prep", "prep"), args, {
      cwd,
      env: { ...process.env, ...env, PATH: `${path.join(path.dirname(oct), "fixture-bin")}:${env.PATH ?? process.env.PATH}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.on("error", reject);
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => {
      out += d;
      onOut?.(out, child);
    });
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ exit: code, out, err }));
  });
}

/** Events that answer each ask from answers (by id), else with its default, and keep every event. */
export function scripted(answers = {}) {
  const events = new Events();
  const seen = [];
  events.on((ev) => {
    seen.push(ev);
    if (ev.type === "ask") ev.reply(ev.id in answers ? answers[ev.id] : ev.default);
  });
  return { events, seen };
}

/** Every file under dir as path -> sha256, leaving out the skip paths (relative, whole segments). */
export function tree(dir, skip = [".git"]) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (skip.some((s) => rel === s || rel.startsWith(s + path.sep))) continue;
      if (e.isDirectory()) walk(p);
      else out[rel] = e.isSymbolicLink() ? `link:${fs.readlinkSync(p)}` : crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** What git says about a repo: HEAD and every path's status, ignored ones too. */
export const gitState = (dir) => `${git(dir, "rev-parse", "HEAD")}\n${git(dir, "status", "--porcelain", "--ignored", "--untracked-files=all")}`;
