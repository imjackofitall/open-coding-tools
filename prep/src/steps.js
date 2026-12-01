// The step table: each step's name, what it writes, and the docs' commands it runs (docs/jstack/adopting.md and
// docs/jstack/dashboard.md), plus only --json and the flags jstack added for prep (--dry-run, hooks, dash init's).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const KITCHEN = [
  { n: 1, name: "checks", title: "the checks", writes: "nothing" },
  { n: 2, name: "checkout", title: "the checkout", writes: "nothing" },
  { n: 3, name: "kitchen", title: "the kitchen", writes: "nothing" },
  { n: 4, name: "sync", title: "copy jstack in", writes: "kitchen/ (with kitchen/invariants-baseline.json), dashboard/" },
  { n: 5, name: "team", title: "the team", writes: "kitchen.config, and its [commit] once you say yes" },
  { n: 6, name: "board", title: "the board", writes: ".plans/kitchen/ and its first card, each its own commit; .git/jstack/card.key" },
  { n: 7, name: "gates", title: "the gates", writes: ".claude/settings.json, git's core.hooksPath" },
  { n: 8, name: "card", title: "the kitchen's card", writes: "dashboard/dash.config.ts, dashboard/.gitignore, .gitignore" },
  { n: 9, name: "build", title: "the build", writes: "dashboard/node_modules/, dashboard/.next/, a Keychain item, .git/jstack/owner.pub", network: true, mac: true },
  { n: 10, name: "key", title: "start the display", writes: ".scratch/dash/", mac: true },
  { n: 11, name: "login", title: "start at login", writes: "~/Library/LaunchAgents/", mac: true },
  { n: 12, name: "plate", title: "plate it", writes: "a commit" },
];

export const WORKSHOP = [
  ...KITCHEN.slice(0, 3),
  { n: 4, name: "install", title: "npm install", writes: "node_modules/", network: true },
  { n: 5, name: "docs", title: "the docs check", writes: "docs/_site/" },
  { n: 6, name: "tests", title: "jstack's tests", writes: ".scratch/test/" },
];

/** The paths a kitchen run writes. Uncommitted changes here refuse the run: undo couldn't tell them from prep's. */
export const WRITES = ["kitchen", "dashboard", ".claude/settings.json", ".gitignore", "kitchen.config"];

/** The board prep seeds: one area, whose README gives the card IDs their prefix, and a first idea for the chef. */
export const AREA = { name: "kitchen", dir: ".plans/kitchen", readme: ".plans/kitchen/README.md", prefix: "KIT", title: "The kitchen" };
export const FIRST_CARD = "Write the first order";

/** The sections of the checkout's own kitchen.config a new kitchen gets. */
const TEAM_SECTIONS = ["paths.shared", "team"];

/** kitchen.config for a new kitchen: the checkout's [paths.shared] and [team] as they are, under a line naming the
 *  kitchen. from: the checkout's kitchen.config. Null when it lacks either section. */
export function kitchenConfig(name, from) {
  const sections = new Map();
  let cur = null;
  for (const line of from.split("\n")) {
    const head = /^\[([^\]]+)\]/.exec(line);
    if (head) sections.set(head[1], (cur = TEAM_SECTIONS.includes(head[1]) ? [line] : null));
    else cur?.push(line);
  }
  const kept = TEAM_SECTIONS.map((s) => sections.get(s));
  if (kept.some((lines) => !lines)) return null;
  const body = kept.map((lines) => lines.join("\n").trimEnd()).join("\n\n");
  return `# ${name}'s kitchen: the shared paths and the team, as open-coding-tools' own kitchen.config sets them.\n\n${body}\n`;
}

/** The board's area README: the front matter card IDs take their prefix from. */
export const areaReadme = () =>
  `---\ntitle: ${AREA.title}\nprefix: ${AREA.prefix}\nstatus: active\n---\n\n# ${AREA.title}\n\nCards about the kitchen itself.\n`;

/** The first card, as orders.ts new reads it on stdin. JSON is YAML, so any chef's name goes in as it is. */
export const firstCard = (chef) => `title: ${FIRST_CARD}\narea: ${AREA.name}\nowner: ${JSON.stringify(chef)}\n`;

/** jstack's shared parts in the checkout, the ones sync refuses to copy while they hold uncommitted changes. */
export const SHARED = [
  "worker.md", "craft.md", "hooks", "git-hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal",
  ...["core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts", "proxy.ts", "vitest.config.ts", "VERSION"]
    .map((p) => `dashboard/${p}`),
].map((p) => `jstack/${p}`);

export const MODULES = "overview,git,machine";
export const KEYCHAIN = "jstack dash owner";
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
 * card: { name, chef, port, modules }. version: what sync reported, for the commit message. plate: the paths step 12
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
    seedBaseline: ["node", "kitchen/invariants/invariants.ts", "--tighten"],
    check: [...kcli, "check", "--kitchen", ".", "--json"],
    hooks: [...hooks, "--json"],
    hooksDry: [...hooks, "--dry-run", "--json"],
    gitHooks: [...kcli, "hooks", "--kitchen", ".", "--runtime", "git", "--json"],
    gitHooksDry: [...kcli, "hooks", "--kitchen", ".", "--runtime", "git", "--dry-run", "--json"],
    smoke: ["bash", "kitchen/hooks/archive-not-delete.sh"],
    init,
    initDry: [...init, "--dry-run"],
    // set -C: the shell refuses to write over a file that is there, so neither write ever clobbers the chef's own.
    team: ["sh", "-c", "set -C; cat > kitchen.config"],
    // How this repo commits, read off its history by the kitchen's own copy; appended only once the chef says yes.
    commitLearn: [...kcli, "commit", "learn", "--json"],
    commitAdd: ["sh", "-c", "cat >> kitchen.config"],
    area: ["sh", "-c", `mkdir -p ${AREA.dir} && set -C && cat > ${AREA.readme}`],
    checkIgnoreArea: ["git", "check-ignore", "-q", AREA.readme],
    areaAdd: ["git", "add", "--", AREA.readme],
    areaCommit: ["git", "commit", "-m", "Open the kitchen's board", "--", AREA.readme],
    // The checkout's orders.ts and card library: the kitchen's copy can't load until step 9 installs its packages.
    firstCard: ["node", `${j}/orders/orders.ts`, "new", "--kitchen", ".", "--json"],
    config: [DASH, "config", "--json"],
    checkIgnore: ["git", "check-ignore", "-q", ".scratch/dash/dash.log"],
    checkIgnoreLocks: ["git", "check-ignore", "-q", "card.md.lock"],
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

/**
 * The ignore lines a kitchen needs, shown as the command it is: .scratch/ (dashboard.md) and *.md.lock (card locks).
 * need: { scratch, locks }, true for each line the repo doesn't ignore yet. noNewline: .gitignore doesn't end in one.
 */
export function ignoreLine(noNewline, need = { scratch: true, locks: true }) {
  const lines = [need.scratch && ".scratch/", need.locks && "*.md.lock"].filter(Boolean);
  const text = (noNewline ? "\\n" : "") + lines.map((l) => `${l}\\n`).join("");
  return { argv: ["sh", "-c", `printf '${text}' >> .gitignore`], show: `printf '${text}' >> .gitignore`, lines };
}

/** The workshop route: the README's commands, run in the checkout. */
export const workshop = {
  install: ["npm", "install"],
  docs: ["npm", "run", "check"],
  tests: ["jstack/test.sh"],
};

/** One shell word as jstack's and dash's q() quote it: bare, or in single quotes with '"'"' for a quote. */
const WORD = String.raw`(?:[\w@%+=:,./-]+|'[^']*'|"'")+`;
const unquote = (w) => [...w.matchAll(/[\w@%+=:,./-]+|'([^']*)'|"(')"/g)].map((m) => m[1] ?? m[2] ?? m[0]).join("");

/** True when p is a file inside repo, through any symlinks on the way. */
function fileInside(repo, p) {
  try {
    const real = fs.realpathSync(path.resolve(repo, p));
    const rel = path.relative(fs.realpathSync(repo), real);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) && fs.statSync(real).isFile();
  } catch {
    return false;
  }
}

/**
 * The fixes prep runs for you, when you say yes ([f] in the show). Every other `fix:` line is printed and never run,
 * because prep can't tell from a shell string what it writes. Each entry: the error code; `message`, how to know it
 * when the command printed text instead of an envelope; `fix`, the exact shape its fix line must have; and `argv`,
 * the command built from that line, or null when it would write outside the repo.
 */
export const FIXES = [
  {
    // Step 4: sync won't copy over a kitchen file jstack now ships. The fix renames it to <file>.kitchen.
    code: "kitchen-file-in-the-way",
    fix: new RegExp(`^mv (${WORD}) (${WORD})$`),
    argv: (m, repo) => {
      const [from, to] = [unquote(m[1]), unquote(m[2])];
      if (to !== `${from}.kitchen` || !fileInside(repo, from) || fs.existsSync(path.resolve(repo, to))) return null;
      return ["mv", "-n", from, to];
    },
  },
  {
    // Step 10: dash start finds the port taken. The fix only reads: what listens there.
    code: "port-taken",
    message: /^something else answers on /,
    fix: /^lsof -nP -iTCP:(\d{1,5}) -sTCP:LISTEN$/,
    argv: (m) => ["lsof", "-nP", `-iTCP:${m[1]}`, "-sTCP:LISTEN"],
  },
];

/** The command to run for a failure's fix, or null when it isn't one of FIXES. failure: { code, message, fix }. */
export function knownFix({ code, message, fix }, repo) {
  const known = FIXES.find((f) => (code ? f.code === code : f.message?.test(message ?? "")));
  const m = known && fix ? known.fix.exec(fix) : null;
  return m ? known.argv(m, repo) : null;
}
