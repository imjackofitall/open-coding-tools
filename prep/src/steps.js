// The step table: each step's name, what it writes, and the docs' commands it runs (docs/jstack/adopting.md and
// docs/jstack/dashboard.md), plus only --json and the flags jstack added for prep (--dry-run, hooks, dash init's).
import os from "node:os";
import path from "node:path";

export const KITCHEN = [
  { n: 1, name: "checks", title: "the checks", writes: "nothing" },
  { n: 2, name: "checkout", title: "the checkout", writes: "nothing" },
  { n: 3, name: "kitchen", title: "the kitchen", writes: "nothing" },
  { n: 4, name: "sync", title: "copy jstack in", writes: "kitchen/, dashboard/" },
  { n: 5, name: "gates", title: "the gates", writes: ".claude/settings.json" },
  { n: 6, name: "card", title: "the kitchen's card", writes: "dashboard/dash.config.ts, dashboard/.gitignore, .gitignore" },
  { n: 7, name: "build", title: "the build", writes: "dashboard/node_modules/, dashboard/.next/", network: true, mac: true },
  { n: 8, name: "key", title: "the owner key", writes: ".scratch/dash/, a Keychain item", mac: true },
  { n: 9, name: "login", title: "start at login", writes: "~/Library/LaunchAgents/", mac: true },
  { n: 10, name: "plate", title: "plate it", writes: "a commit" },
];

export const WORKSHOP = [
  ...KITCHEN.slice(0, 3),
  { n: 4, name: "install", title: "npm install", writes: "node_modules/", network: true },
  { n: 5, name: "docs", title: "the docs check", writes: "docs/_site/" },
  { n: 6, name: "tests", title: "jstack's tests", writes: ".scratch/test/" },
];

/** The paths a kitchen run writes. Uncommitted changes here refuse the run: undo couldn't tell them from prep's. */
export const WRITES = ["kitchen", "dashboard", ".claude/settings.json", ".gitignore"];

/** jstack's shared parts in the checkout, the ones sync refuses to copy while they hold uncommitted changes. */
export const SHARED = [
  "worker.md", "hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal",
  ...["core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts", "proxy.ts", "vitest.config.ts", "VERSION"]
    .map((p) => `dashboard/${p}`),
].map((p) => `jstack/${p}`);

export const MODULES = "overview,git,machine";
export const KEYCHAIN = "jstack dash";
const DASH = "dashboard/bin/dash";

/** The LaunchAgent dash writes for a kitchen (bin/dash's label()). */
export function plist(kitchen) {
  const label = `com.jstack.dash.${kitchen.toLowerCase().replace(/[^a-z0-9.-]+/g, "-")}`;
  return path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
}

/** The payload hooks/test/archive-not-delete.test.sh already refuses: git clean, as Claude Code's Bash. */
export function smokePayload(repo) {
  return JSON.stringify({ tool_name: "Bash", cwd: repo, tool_input: { command: "git clean -fdx" } });
}

/**
 * Every command a kitchen run can run, from the kitchen's root.
 * j: the checkout's jstack folder relative to the kitchen (../open-coding-tools/jstack when it sits beside it).
 * card: { name, chef, port, modules }. version: what sync reported, for the commit message. plate: the paths step 10
 * commits, WRITES less any the repo ignores.
 */
export function commands({ j, card = {}, version = "", plate = WRITES }) {
  const jcli = ["node", `${j}/cli/jstack.ts`];
  const kcli = ["node", "kitchen/cli/jstack.ts"];
  const hooks = [...kcli, "hooks", "--kitchen", ".", "--runtime", "claude-code"];
  const init = [DASH, "init", "--kitchen", String(card.name), "--chef", String(card.chef), "--port", String(card.port),
    "--modules", String(card.modules)];
  return {
    sync: [...jcli, "sync", "--from", j, "--to", ".", "--json"],
    syncDry: [...jcli, "sync", "--from", j, "--to", ".", "--dry-run", "--json"],
    check: [...kcli, "check", "--kitchen", ".", "--json"],
    hooks: [...hooks, "--json"],
    hooksDry: [...hooks, "--dry-run", "--json"],
    smoke: ["bash", "kitchen/hooks/archive-not-delete.sh"],
    init,
    initDry: [...init, "--dry-run"],
    config: [DASH, "config", "--json"],
    checkIgnore: ["git", "check-ignore", "-q", ".scratch/dash/dash.log"],
    install: [DASH, "install"],
    start: [DASH, "start"],
    stop: [DASH, "stop"],
    status: [DASH, "status"],
    serviceInstall: [DASH, "service", "install"],
    serviceRemove: [DASH, "service", "remove"],
    keychain: ["security", "find-generic-password", "-s", KEYCHAIN, "-a", String(card.name)],
    keychainDelete: ["security", "delete-generic-password", "-s", KEYCHAIN, "-a", String(card.name)],
    plateStatus: ["git", "status", "--short", "--", ...plate],
    add: ["git", "add", "--", ...plate],
    commit: ["git", "commit", "-m", `Build the kitchen from jstack ${version}`],
  };
}

/** The ignore line dashboard.md asks for, shown as the command it is. noNewline: .gitignore doesn't end in one. */
export function ignoreLine(noNewline) {
  const text = noNewline ? "\\n.scratch/\\n" : ".scratch/\\n";
  return { argv: ["sh", "-c", `printf '${text}' >> .gitignore`], show: `printf '${text}' >> .gitignore` };
}

/** The workshop route: the README's commands, run in the checkout. */
export const workshop = {
  install: ["npm", "install"],
  docs: ["npm", "run", "check"],
  tests: ["jstack/test.sh"],
};
