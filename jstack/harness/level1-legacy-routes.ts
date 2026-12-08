// Level 1's legacy-route table (specifications/jstack/api-contract.md, "Every route that writes", R-JSTK-37 and
// R-JSTK-21), run against the scenario's bound fixture kitchen. Each legacy route must be refused before any effect.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The scenario's stage, as level1-scenario.ts builds it. */
export type Stage = {
  repo: string; // this checkout
  S: string; // the stage folder
  code: string; // the bound code checkout, a clone of this repo
  plans: string; // its plans checkout
  home: string; // the throwaway login HOME
  inst: string; // the fixture account's jstack folder, home/Library/Application Support/jstack
  remote: string; // the clone's bare origin
  launcher: string; // the installed fixture-jstack
  issuer: string; // the fixture chef's key seed, hex
  kitchenId: string;
  gitEnv: Record<string, string>;
  git: (dir: string, ...args: string[]) => string;
  note: (step: string, ok: boolean, detail?: string) => void;
};

export function legacyRoutes(st: Stage): void {
  const { repo, S, code, plans, home, inst, remote, gitEnv, git, note } = st;
  const native = path.join(repo, ".scratch/jstack-bin");
  const digestTree = (dir: string, skip: (rel: string) => boolean = () => false): string => {
    const h = createHash("sha256");
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = path.join(d, e.name), rel = path.relative(dir, p);
        if (skip(rel)) continue;
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) h.update(`${rel}\0`).update(fs.readFileSync(p));
        else h.update(`${rel}\0link\0`);
      }
    };
    walk(dir);
    return h.digest("hex");
  };
  const ourProcesses = () => spawnSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.includes(S) && !l.includes("/bin/ps")).sort().join("\n");
  const snapshot = () => ({
    codeRefs: git(code, "for-each-ref", "--format=%(refname) %(objectname)"),
    // Git's objects may gain a loose object from a read, and any status refreshes the index's stat data: the staged
    // entries are compared instead of the index file. Refs, logs, config and jstack's records may not change at all.
    codeGit: digestTree(path.join(code, ".git"), (rel) => rel.startsWith("objects") || rel === "FETCH_HEAD" || rel === "index"),
    codeIndex: git(code, "ls-files", "--stage"),
    codeTree: git(code, "status", "--porcelain=v1", "--untracked-files=all", "--ignored").split("\n").filter((l) => !/ \.scratch\/hooks\//.test(l)).join("\n"),
    plansRefs: git(plans, "for-each-ref", "--format=%(refname) %(objectname)"),
    plansGit: digestTree(path.join(plans, ".git"), (rel) => rel.startsWith("objects") || rel === "index"),
    plansIndex: git(plans, "ls-files", "--stage"),
    plansTree: git(plans, "status", "--porcelain=v1", "--untracked-files=all", "--ignored"),
    account: digestTree(inst),
    remote: git(remote, "for-each-ref", "--format=%(refname) %(objectname)"),
    processes: ourProcesses(),
  });
  type Snapshot = ReturnType<typeof snapshot>;
  const changes = (a: Snapshot, b: Snapshot) => (Object.keys(a) as (keyof Snapshot)[]).filter((k) => a[k] !== b[k]);
  const env = { ...gitEnv, HOME: home, JSTACK_NATIVE_DIR: native };
  // The TypeScript routes run from this checkout, whose display dependencies are installed, against the kitchen.
  const bunTs = (file: string, ...args: string[]) => [process.execPath, "--no-install", "--no-env-file", path.join(repo, file), ...args];
  const specRequest = path.join(S, "spec-request.json");
  fs.writeFileSync(specRequest, JSON.stringify({ code, plans, project: "pilot", ref: "refs/heads/main", spec: "spec.md", requirement: "REQ-1", check: "true" }));
  const bound = /bound kitchen|is refused in a bound|from jstack level|binding/i;
  const table: { route: string; argv: string[]; input?: string; says?: RegExp }[] = [
    { route: "card propose (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "propose", "work", "--title", "A legacy card", "--agent", "smoke", "--json"), says: bound },
    { route: "card move (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "move", "PIL-1", "doing", "--chef", "smoke", "--json"), says: bound },
    { route: "orders new (Go)", argv: [path.join(native, "jstack"), "orders", "new", "--kitchen", code], input: "title: X\narea: work\nowner: Ben\n", says: bound },
    { route: "orders new (TypeScript)", argv: bunTs("jstack/orders/orders.ts", "new", "--kitchen", code), input: "title: X\narea: work\nowner: Ben\n", says: bound },
    { route: "trail append (Go)", argv: [path.join(native, "jstack"), "trail", "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"], says: bound },
    { route: "trail append (TypeScript)", argv: bunTs("jstack/trail/trail.ts", "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"), says: bound },
    { route: "detective-chip.ts publish", argv: bunTs("jstack/executive-chef/detective-chip.ts", "publish", code), input: JSON.stringify({ area: "work", findings: [] }), says: bound },
    // approve asks for a terminal before anything else, so without one it never reaches the Keychain.
    { route: "spec-card-owner.ts approve (no terminal)", argv: bunTs("jstack/executive-chef/spec-card-owner.ts", "approve", specRequest, "0".repeat(64), "nobody") },
    { route: "integrate (CLI)", argv: bunTs("jstack/cli/jstack.ts", "integrate", "S1", "--json"), says: bound },
    { route: "integrate (go-core)", argv: [path.join(native, "go-core"), "integrate", "S1"], says: bound },
    { route: "station land", argv: bunTs("jstack/cli/jstack.ts", "station", "land", "S1", "--json"), says: bound },
    { route: "station new", argv: bunTs("jstack/cli/jstack.ts", "station", "new", "S1", "--holder", "smoke", "--json"), says: bound },
    { route: "station reclaim", argv: bunTs("jstack/cli/jstack.ts", "station", "reclaim", "S1", "--json"), says: bound },
    { route: "station done", argv: bunTs("jstack/cli/jstack.ts", "station", "done", "S1", "--json"), says: bound },
    { route: "station lease", argv: bunTs("jstack/cli/jstack.ts", "station", "lease", "S1", "--holder", "smoke", "--json"), says: bound },
    { route: "jstack launch", argv: [path.join(native, "jstack"), "launch", "cook"], says: bound },
    { route: "open-cook.ts", argv: bunTs("jstack/executive-chef/open-cook.ts", "S1", "--card", "PIL-1", "--brief", "kitchen.config", "--check", "kitchen.config", "--area", "Work", "--title", "A cook"), says: bound },
    { route: "commit apply", argv: bunTs("jstack/cli/jstack.ts", "commit", "apply", "--json"), says: bound },
    // The checkout's own launcher, not the installed one: refused before any grant is signed or the Keychain is read.
    { route: "init --image (checkout launcher)", argv: [path.join(native, "jstack"), "init", "--image", `sha256:${"a".repeat(64)}`, "--cook-agent", "approved-cook", "--model", "openai-codex/gpt-6.2-sol", "--owner", "nobody"] },
    { route: "init --remove (checkout launcher)", argv: [path.join(native, "jstack"), "init", "--remove"] },
    { route: "__project-allocation (absent until level 5)", argv: [path.join(native, "jstack"), "__project-allocation", code] },
    { route: "__project-launch-cook (absent until level 5)", argv: [path.join(native, "jstack"), "__project-launch-cook", code] },
  ];
  for (const { route: name, argv, input, says } of table) {
    const before = snapshot();
    const out = spawnSync(argv[0]!, argv.slice(1), { cwd: code, env, encoding: "utf8", timeout: 120_000, input: input ?? "" });
    const text = `${out.stdout}${out.stderr}`;
    const changed = changes(before, snapshot());
    note(`legacy ${name}: fails before any effect${says ? ", naming the binding" : ""}`, out.status !== 0 && changed.length === 0 && (!says || says.test(text)),
      `exit ${out.status}${changed.length ? `, changed ${changed.join(", ")}` : ""}\n${text.slice(0, 500)}`);
  }
  // The Git gate is not a route: run with nothing staged, it may write only its own logs.
  const hookBefore = snapshot();
  const hook = spawnSync("/bin/bash", [path.join(code, "jstack/git-hooks/pre-commit")], { cwd: code, env, encoding: "utf8", timeout: 120_000 });
  const hookChanged = changes(hookBefore, snapshot());
  note("the Git gate with nothing staged changes nothing but its own logs", hookChanged.length === 0, `exit ${hook.status}${hookChanged.length ? `, changed ${hookChanged.join(", ")}` : ""}\n${hook.stdout}${hook.stderr}`.slice(0, 600));
}
