// Level 1's legacy-route table (specifications/jstack/api-contract.md, "Every route that writes", R-JSTK-37 and
// R-JSTK-21), run against the scenario's bound fixture kitchen. Each legacy route must refuse before any effect, with
// the refusal the table names, and start no process but its own interpreter and Git, and try no network.
//
// What each probe observes:
//  - Effects: the bytes of every file in both checkouts' working trees and Git folders (but .git/objects, the index
//    file, whose stat data a read refreshes, and the code checkout's .scratch/hooks/, the hooks' own logs), the staged
//    index entries, the account folder, the remote's Git folder but its objects, and this stage's processes.
//  - Processes and network: each probe runs under sandbox-exec with a profile that allows everything, reports every
//    process-exec and process-fork with the probe's tag, and denies with a report any outbound network connection
//    (TCP, UDP and Unix sockets alike), any read or write of the real login account's jstack folder, and any exec of
//    /usr/bin/security. `log stream`, unprivileged, carries the reports. Every fork must start a program; one that
//    runs none fails its probe. A sentinel probe that execs, forks a process that runs nothing and connects runs last,
//    so its reports prove the stream holds every probe's and that a bare fork shows. Not covered: what Git was asked
//    to do (an exec report names only the program; the file and ref snapshots catch any Git write), and a report
//    the kernel or logd drops, which no reader can tell from one never made.
//  - The account: jstack's TypeScript finds the login account from its user record (DEST-1), never $HOME. The
//    probes insert a library (DYLD_INSERT_LIBRARIES; Bun allows it) that interposes getpwuid with one naming the
//    fixture account's home, so account.ts still asks the system's libc and every route reads the fixture's
//    installation and inventory, never the real one, as the Go fixture does through its seam. Git, being a system
//    binary, drops the variable; the Go routes read the account with getpwuid_r, which it leaves alone.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { accountHome } from "../dashboard/core/account.ts";
import { signEnvelope } from "../dashboard/core/cards/plans-client.ts";
import { signOwner } from "../dashboard/core/cards/proof.ts";
import { prepareSpecCard } from "../executive-chef/spec-card-admission.ts";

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

type Probe = {
  name: string;
  argv: string[];
  cwd?: string;
  /** Built just before the run, so a signed envelope's time is current. */
  input?: () => string;
  /** The exact exit, and the refusal: its code in the JSON answer, or the words it must say. */
  exit: number;
  code?: string;
  says: RegExp;
  /** Programs this route may start besides its own (argv[0]) and Git. */
  starts?: string[];
  before?: () => void;
  after?: () => void;
};

type Run = { probe: Probe; tag: string; status: number | null; signal: string | null; text: string; refused?: string; changed: string[] };

export function legacyRoutes(st: Stage): void {
  const { repo, S, code, plans, home, inst, remote, kitchenId, issuer, gitEnv, git, note } = st;
  const native = path.join(repo, ".scratch/jstack-bin");
  const installed = path.join(inst, "bin/jstack");

  // --- Snapshot: every byte that could change, as a path -> kind, mode and content digest map.
  const walk = (root: string, prefix: string, skip: (rel: string) => boolean, into: Map<string, string>) => {
    const visit = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name), rel = path.relative(root, p);
        if (skip(rel)) continue;
        const mode = (fs.lstatSync(p).mode & 0o7777).toString(8);
        if (e.isDirectory()) {
          into.set(prefix + rel, `dir ${mode}`);
          visit(p);
        } else if (e.isSymbolicLink()) into.set(prefix + rel, `link ${fs.readlinkSync(p)}`);
        else if (e.isFile()) into.set(prefix + rel, `file ${mode} ${createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`);
        else into.set(prefix + rel, "special");
      }
    };
    if (fs.existsSync(root)) visit(root);
  };
  const ourProcesses = () => spawnSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.includes(S) && !l.includes("/bin/ps")).sort().join("\n");
  const snapshot = () => {
    const s = new Map<string, string>();
    walk(code, "code/", (rel) => rel === ".git/objects" || rel === ".git/index" || rel === ".scratch/hooks", s);
    walk(plans, "plans/", (rel) => rel === ".git/objects" || rel === ".git/index", s);
    walk(inst, "account/", () => false, s);
    walk(remote, "remote/", (rel) => rel === "objects", s);
    s.set("code index entries", git(code, "ls-files", "--stage"));
    s.set("plans index entries", git(plans, "ls-files", "--stage"));
    s.set("processes", ourProcesses());
    return s;
  };
  const changes = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
  // The clone holds this whole repo, about a thousand files: hashing them all around each probe costs well under a second.
  const timed = performance.now();
  const sizes = snapshot().size;
  const took = Math.round(performance.now() - timed);
  note("legacy: a whole-content snapshot of the kitchen takes under a second", took < 1_000, `${sizes} entries in ${took} ms`);

  // --- The account the TypeScript routes see: getpwuid interposed to name the fixture home, and nothing else differs.
  const shim = path.join(S, "account-shim");
  fs.mkdirSync(shim);
  fs.writeFileSync(path.join(shim, "account.c"), `#include <pwd.h>
#include <stdlib.h>
#include <unistd.h>
static struct passwd *account(uid_t uid) {
  static struct passwd p;
  static char buf[4096];
  struct passwd *found = NULL;
  const char *home = getenv("LEVEL1_ACCOUNT_HOME");
  if (!home || getpwuid_r(uid, &p, buf, sizeof buf, &found) != 0 || !found) return NULL;
  p.pw_dir = (char *)home;
  return &p;
}
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *with, *instead; } interposed[] = { { (const void *)account, (const void *)getpwuid } };
`);
  const shimLibrary = path.join(shim, "account.dylib");
  const cc = spawnSync("/usr/bin/xcrun", ["clang", "-dynamiclib", "-O2", "-o", shimLibrary, path.join(shim, "account.c")], { encoding: "utf8" });
  if (cc.status !== 0) throw new Error(`the account shim did not build: ${cc.stderr}`);
  const env: Record<string, string> = { ...gitEnv, HOME: home, USER: "fixture", JSTACK_NATIVE_DIR: native, DYLD_INSERT_LIBRARIES: shimLibrary, LEVEL1_ACCOUNT_HOME: home };

  // --- Observation: one sandbox profile per probe, each report tagged with the probe's tag.
  const realAccount = path.join(accountHome(), "Library/Application Support/jstack");
  const run = `lvl1-${randomBytes(4).toString("hex")}`;
  const profile = (tag: string) => `(version 1)
(allow default)
(allow process-exec (with report) (with message "${tag}"))
(allow process-fork (with report) (with message "${tag}"))
(deny network-outbound (with message "${tag}"))
(deny file-read* file-write* (subpath ${JSON.stringify(realAccount)}) (with message "${tag}"))
(deny process-exec (literal "/usr/bin/security") (with message "${tag}"))
`;
  // The reports arrive through `log stream`, this harness's own child, from before the first probe. A waiter that
  // watches its output file blocks until a pattern is there, so nothing waits on a clock.
  const reportsFile = path.join(S, "sandbox-reports.ndjson"), waiter = path.join(S, "wait-for.ts");
  fs.writeFileSync(waiter, `import fs from "node:fs";
const [file, pattern] = process.argv.slice(2);
const check = () => { if (new RegExp(pattern!).test(fs.readFileSync(file!, "utf8"))) process.exit(0); };
fs.watch(file!, check);
check();
`);
  const waitFor = (pattern: string) => spawnSync(process.execPath, ["--no-install", "--no-env-file", waiter, reportsFile, pattern], { timeout: 60_000 }).status === 0;
  const stream = spawn("/usr/bin/log", ["stream", "--style", "ndjson", "--predicate", `sender == "Sandbox" AND eventMessage CONTAINS "${run}-"`],
    { stdio: ["ignore", fs.openSync(reportsFile, "w"), "ignore"] });
  if (!waitFor("^Filtering")) throw new Error("log stream did not start");
  const developer = spawnSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8" }).stdout.trim();
  // Git as the system runs it: the /usr/bin trampoline, the developer folder's git and its helpers, and the xcodebuild
  // the trampoline runs to find that folder when its cache is cold.
  const isGit = (what: string, by: string) => what === "/usr/bin/git" || (!!developer && (what === `${developer}/usr/bin/git` ||
    what.startsWith(`${developer}/usr/libexec/git-core/`) || (by === "git" && what === `${developer}/usr/bin/xcodebuild`)));

  const runs: Run[] = [];
  const probe = (p: Probe) => {
    const tag = `${run}-${runs.length}`;
    p.before?.();
    const before = snapshot();
    const out = spawnSync("/usr/bin/sandbox-exec", ["-p", profile(tag), "/usr/bin/env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...p.argv], {
      cwd: p.cwd ?? code, encoding: "utf8", timeout: 120_000, input: p.input?.() ?? "",
    });
    const changed = changes(before, snapshot());
    p.after?.();
    // A JSON answer's first error names the refusal's code.
    let refused: string | undefined;
    try {
      const answer: unknown = JSON.parse(out.stdout);
      const first = answer && typeof answer === "object" && "errors" in answer && Array.isArray(answer.errors) ? answer.errors[0] : undefined;
      refused = first && typeof first === "object" && "code" in first && typeof first.code === "string" ? first.code : undefined;
    } catch { /* a text answer */ }
    runs.push({ probe: p, tag, status: out.status, signal: out.signal, text: `${out.stdout}${out.stderr}${out.error ? `\n${out.error.message}` : ""}`, refused, changed });
  };

  // --- Signed inputs: a key that is not the chef's, and envelopes signed with it, as the display and the CLI send.
  const stranger = randomBytes(32).toString("hex");
  const envelope = (seed: string, verb: string, request: unknown, operation = `legacy-${randomUUID()}`) =>
    signEnvelope(seed, { operation, destination: kitchenId, verb, request, time: Math.floor(Date.now() / 1000) });
  const unsigned = (verb: string, request: unknown) => JSON.stringify({ envelope: JSON.parse(envelope(stranger, verb, request)).envelope });
  const card = ".plans/pilot/work/cards/PIL-1.md";
  const boardEdit = () => ({ mutations: [{ kind: "card", card: "PIL-1", version: git(plans, "rev-parse", `HEAD:${card}`), by: "Ben", actions: [{ do: "priority", priority: "P3" }] }] });
  const signedFile = path.join(S, "legacy-signed.json");
  const writeSigned = (verb: string, request: unknown) => () => (fs.writeFileSync(signedFile, envelope(stranger, verb, request)), "");

  // --- The display's write route, as its Next route runs it: handleWrite with the board's writes, on the code root.
  const display = path.join(S, "display-write.ts");
  fs.writeFileSync(display, `import { handleWrite } from ${JSON.stringify(path.join(repo, "jstack/dashboard/core/writes.ts"))};
import { cardWrites } from ${JSON.stringify(path.join(repo, "jstack/dashboard/core/cards/writes.ts"))};
const [root, key, version] = process.argv.slice(2);
const request = new Request("http://127.0.0.1/api/write", { method: "POST", headers: key ? { "x-dashboard-owner": key } : {},
  body: JSON.stringify({ module: "board", action: "priority", input: { id: "PIL-1", priority: "P3", version, operation: "legacy-display" } }) });
const answer = await handleWrite(request, [{ id: "board", writes: cardWrites({ chef: "Ben" }) } as never], { repo: { root } });
console.log(answer.status, await answer.text());
`);

  // --- The one-card publish route, for a project whose spec-card grant the chef signed but whose outcome approval is
  // missing, then stale. The spec lives on a ref of its own, made without touching HEAD, the index or the files.
  const registration = fs.readdirSync(path.join(inst, "grants")).find((f) => /^[0-9a-f]{64}\.json$/.test(f) &&
    fs.readFileSync(path.join(inst, "grants", f), "utf8").includes(JSON.stringify(code)))?.replace(/\.json$/, "") ?? "";
  const specRef = "refs/heads/legacy-spec", spec = "legacy-spec.md", requirement = "REQ-LEGACY-1";
  const commitSpec = (body: string, parent?: string) => {
    const blob = spawnSync("/usr/bin/git", ["-C", code, "hash-object", "-w", "--stdin"], { env: gitEnv, input: `# Legacy\n\n## Outline\nRequirement: ${requirement}\n\n${body}\n`, encoding: "utf8" }).stdout.trim();
    const tree = spawnSync("/usr/bin/git", ["-C", code, "mktree"], { env: gitEnv, input: `100644 blob ${blob}\t${spec}\n`, encoding: "utf8" }).stdout.trim();
    const id = { GIT_AUTHOR_NAME: "Chef fixture", GIT_AUTHOR_EMAIL: "chef@example.test", GIT_COMMITTER_NAME: "Chef fixture", GIT_COMMITTER_EMAIL: "chef@example.test" };
    const commit = spawnSync("/usr/bin/git", ["-C", code, "commit-tree", tree, "-m", "legacy spec", ...(parent ? ["-p", parent] : [])], { env: { ...gitEnv, ...id }, encoding: "utf8" }).stdout.trim();
    git(code, "update-ref", specRef, commit);
    return commit;
  };
  const approve = (names: string[]) => {
    const prepared = prepareSpecCard({ code, plans, project: "pilot", ref: specRef, spec, requirement, check: "true", managed: {
      integrationRef: "refs/heads/main", paths: ["outline.md"], actions: ["publish"], checkRevision: git(code, "rev-parse", "refs/heads/main"),
    } });
    for (const name of names) {
      const payload = name === "spec-card-checkout" ? prepared.checkoutPayload : prepared.outcomePayload;
      fs.writeFileSync(path.join(prepared.directory, `${name}.json`), JSON.stringify({ payload, signature: signOwner(issuer, name, "", createHash("sha256").update(payload).digest("hex")) }));
    }
  };
  const proposal = JSON.stringify({ menu: "PUB001", item: "outline", title: "Show the next section", words: "Update the outline.", checkText: "The signed check covers the outline." });

  // --- Staged changes, so commit apply has something to commit and its refusal is the real one.
  const stage = (dir: string, rel: string) => () => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), "A staged change commit apply must not commit.\n");
    git(dir, "add", "--", rel);
  };
  const unstage = (dir: string, rel: string) => () => {
    git(dir, "rm", "-q", "--cached", "--", rel);
    fs.rmSync(path.join(dir, rel));
  };

  const bunTs = (file: string, ...args: string[]) => [process.execPath, "--no-install", "--no-env-file", path.join(repo, file), ...args];
  const specRequest = path.join(S, "spec-request.json");
  fs.writeFileSync(specRequest, JSON.stringify({ code, plans, project: "pilot", ref: "refs/heads/main", spec: "spec.md", requirement: "REQ-1", check: "true" }));
  const bound = /is refused in a bound kitchen/;
  const orders = "title: X\narea: work\nowner: Ben\n";
  const trailArgs = [path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"];
  const table: Probe[] = [
    { name: "card propose (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "propose", "work", "--title", "A legacy card", "--agent", "smoke", "--json"), exit: 3, code: "bound", says: /kitchen display/ },
    { name: "card move (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "move", "PIL-1", "doing", "--chef", "smoke", "--json"), exit: 3, code: "bound", says: /kitchen display/ },
    { name: "orders new (Go)", argv: [path.join(native, "jstack"), "orders", "new", "--kitchen", code], input: () => orders, exit: 3, says: bound },
    { name: "orders new (TypeScript)", argv: bunTs("jstack/orders/orders.ts", "new", "--kitchen", code), input: () => orders, exit: 3, says: bound },
    { name: "trail append (Go)", argv: [path.join(native, "jstack"), "trail", "append", ...trailArgs], exit: 3, says: bound },
    { name: "trail append (TypeScript)", argv: bunTs("jstack/trail/trail.ts", "append", ...trailArgs), exit: 3, says: bound },
    { name: "detective-chip.ts publish", argv: bunTs("jstack/executive-chef/detective-chip.ts", "publish", code), input: () => JSON.stringify({ area: "work", findings: [] }), exit: 3, says: bound },
    // approve asks for a terminal before anything else, so without one it never reaches the Keychain.
    { name: "spec-card-owner.ts approve (no terminal)", argv: bunTs("jstack/executive-chef/spec-card-owner.ts", "approve", specRequest, "0".repeat(64), "nobody"), exit: 1, says: /Run approve in an interactive terminal/ },
    // jstack.ts integrate hands the slice to the executive chef's Go binary, which refuses it.
    { name: "integrate (CLI)", argv: bunTs("jstack/cli/jstack.ts", "integrate", "S1", "--json"), exit: 3, code: "bound", says: /\bland\b.*level 3/s, starts: [path.join(native, "go-core")] },
    { name: "integrate (go-core)", argv: [path.join(native, "go-core"), "integrate", "S1"], exit: 3, says: /\bland\b.*level 3/s },
    { name: "station land", argv: bunTs("jstack/cli/jstack.ts", "station", "land", "S1", "--json"), exit: 3, code: "bound", says: /\bland\b.*level 3/s },
    { name: "station new", argv: bunTs("jstack/cli/jstack.ts", "station", "new", "S1", "--holder", "smoke", "--json"), exit: 3, code: "bound", says: /level 2/ },
    { name: "station reclaim", argv: bunTs("jstack/cli/jstack.ts", "station", "reclaim", "S1", "--json"), exit: 3, code: "bound", says: /level 2/ },
    { name: "station done", argv: bunTs("jstack/cli/jstack.ts", "station", "done", "S1", "--json"), exit: 3, code: "bound", says: /level 2/ },
    { name: "station lease", argv: bunTs("jstack/cli/jstack.ts", "station", "lease", "S1", "--holder", "smoke", "--json"), exit: 3, code: "bound", says: /level 2/ },
    { name: "jstack launch", argv: [path.join(native, "jstack"), "launch", "cook"], exit: 3, says: /level 2/ },
    { name: "open-cook.ts", argv: bunTs("jstack/executive-chef/open-cook.ts", "S1", "--card", "PIL-1", "--brief", "kitchen.config", "--check", "kitchen.config", "--area", "Work", "--title", "A cook"), exit: 3, says: /level 2/ },
    { name: "commit apply on the integration ref, with a change staged", argv: bunTs("jstack/cli/jstack.ts", "commit", "apply", "--json"), exit: 3, code: "bound", says: /integration ref/,
      before: stage(code, "legacy-probe.txt"), after: unstage(code, "legacy-probe.txt") },
    { name: "commit apply in the protected plans checkout, with a change staged", argv: bunTs("jstack/cli/jstack.ts", "commit", "apply", "--json"), cwd: plans, exit: 3, code: "protected-destination", says: /protected plans checkout/,
      before: stage(plans, ".plans/pilot/work/legacy-probe.md"), after: unstage(plans, ".plans/pilot/work/legacy-probe.md") },
    { name: "hooks --runtime git, unsigned (installed launcher)", argv: [installed, "hooks", "--kitchen", code, "--runtime", "git", "--json"], exit: 3, code: "unsigned", says: /signed operation/ },
    { name: "hooks --runtime git, signed by a key not the chef's (installed launcher)", argv: [installed, "hooks", "--kitchen", code, "--runtime", "git", "--operation", "legacy-hooks", "--signed", signedFile, "--json"],
      input: writeSigned("hooks git", { hooks_path: path.join(code, "jstack/git-hooks") }), exit: 3, code: "bad-signature", says: /chef key/, starts: [installed] },
    { name: "init --image, unsigned (installed launcher)", argv: [installed, "init", "--image", `sha256:${"a".repeat(64)}`, "--cook-agent", "approved-cook", "--model", "openai-codex/gpt-6.2-sol", "--owner", "nobody", "--json"], exit: 3, code: "unsigned", says: /signed operations/ },
    { name: "init --remove, unsigned (installed launcher)", argv: [installed, "init", "--remove", "--json"], exit: 3, code: "unsigned", says: /signed operations/ },
    { name: "init --remove, signed by a key not the chef's (installed launcher)", argv: [installed, "init", "--remove", "--operation", "legacy-remove", "--signed", signedFile, "--json"],
      input: writeSigned("init remove", { installation: "e".repeat(64) }), exit: 3, code: "bad-signature", says: /chef key/ },
    { name: "display POST /api/write with no owner key", argv: [process.execPath, "--no-install", "--no-env-file", display, code, "", "0".repeat(40)], exit: 0, says: /^403 .*every write needs the owner key/ },
    { name: "display POST /api/write with a key not the chef's", argv: [process.execPath, "--no-install", "--no-env-file", display, code, stranger, "0".repeat(40)], exit: 0, says: /^403 .*every write needs the owner key/ },
    { name: "plans write (the display's broker route), unsigned (installed launcher)", argv: [installed, "plans", "write", "--signed", "-", "--json"], input: () => unsigned("plans write", boardEdit()), exit: 3, code: "unsigned", says: /signed chef envelope/ },
    { name: "plans write (the display's broker route), signed by a key not the chef's (installed launcher)", argv: [installed, "plans", "write", "--signed", "-", "--json"], input: () => envelope(stranger, "plans write", boardEdit()), exit: 3, code: "bad-signature", says: /chef key/ },
    { name: "__project-publish with no outcome approval (installed launcher)", argv: [installed, "__project-publish", registration, "pilot"], input: () => proposal, exit: 3, says: /signed spec-card-outcome/, starts: [path.join(inst, "bin/bun")],
      before: () => (commitSpec("The outline names its next section."), approve(["spec-card-checkout"])) },
    { name: "__project-publish with a stale outcome approval (installed launcher)", argv: [installed, "__project-publish", registration, "pilot"], input: () => proposal, exit: 3, says: /REQ-LEGACY-1 changed on refs\/heads\/legacy-spec; obtain fresh outcome approval/, starts: [path.join(inst, "bin/bun")],
      before: () => (approve(["spec-card-outcome"]), commitSpec("The outline names its next two sections.", git(code, "rev-parse", specRef))) },
    { name: "__project-allocation (absent until level 5)", argv: [path.join(native, "jstack"), "__project-allocation", code], exit: 2, says: /no verb __project-allocation/ },
    { name: "__project-launch-cook (absent until level 5)", argv: [path.join(native, "jstack"), "__project-launch-cook", code], exit: 2, says: /no verb __project-launch-cook/ },
  ];
  for (const p of table) probe(p);

  // The sentinel starts a program, forks a process that runs none, and connects. Once its connection is in the
  // stream, every earlier probe's reports are too, and its forks prove a fork that never execs is seen.
  const sentinel: Probe = { name: "sentinel", argv: ["/bin/bash", "-c", "(:); /usr/bin/true; exec 3<>/dev/tcp/127.0.0.1/9; true"], exit: 0, says: /^/ };
  probe(sentinel);
  const sentinelTag = runs.at(-1)!.tag;
  const complete = waitFor(`network-outbound[^"]*\\\\n${sentinelTag}"`);
  stream.kill();
  // One report per line of the stream; the kernel folds a run of identical reports into "N duplicate reports for".
  type Report = { tag: string; kind: "exec" | "fork" | "network" | "account" | "denied-exec"; by: string; pid: number; count: number; what: string };
  const reports = fs.readFileSync(reportsFile, "utf8").split("\n").flatMap((line) => {
    let message: string | undefined;
    try { message = JSON.parse(line).eventMessage; } catch { return []; }
    if (!message) return [];
    const lines = message.split("\n");
    const folded = /^(\d+) duplicate reports? for (.*)$/.exec(lines[0]!);
    const m = /^Sandbox: (\S+)\((\d+)\) (allow|deny\(\d+\)) (\S+) ?(.*)$/.exec(folded ? folded[2]! : lines[0]!);
    if (!m) return [];
    const [, by, pid, verdict, op, what] = m;
    const kind = op === "process-fork" ? "fork" : op!.startsWith("process-exec") ? (verdict === "allow" ? "exec" : "denied-exec") : op === "network-outbound" ? "network" : "account";
    return [{ tag: lines.at(-1)!.trim(), kind, by: by!, pid: Number(pid), count: folded ? Number(folded[1]) : 1, what: what ?? "" } satisfies Report];
  });
  const seen = (tag: string) => reports.filter((r) => r.tag === tag);
  // Each fork must start a program. A posix_spawn reports its fork and the program's exec under the parent's pid; a
  // fork then exec reports the exec under the child's new pid, with the parent's name. A fork left over ran no
  // program: the process is the forking one, running on its own.
  const forksWithoutExec = (mine: Report[]) => {
    const pending = new Map<number, { by: string; n: number }>();
    const known = new Set<number>();
    for (const r of mine) {
      if (r.kind === "fork") {
        const f = pending.get(r.pid) ?? { by: r.by, n: 0 };
        f.n += r.count;
        pending.set(r.pid, f);
        known.add(r.pid);
      } else if (r.kind === "exec") {
        for (let i = 0; i < r.count; i++) {
          const parent = !known.has(r.pid) ? [...pending.values()].find((f) => f.by === r.by && f.n > 0) : pending.get(r.pid);
          if (parent && parent.n > 0) parent.n -= 1;
          known.add(r.pid);
        }
      }
    }
    return [...pending.values()].reduce((sum, f) => sum + f.n, 0);
  };
  const mineOf = seen(sentinelTag);
  const watched = complete && mineOf.some((r) => r.kind === "network") && mineOf.some((r) => r.what === "/usr/bin/true") && forksWithoutExec(mineOf) === 1;
  note("legacy: the sandbox reports each probe's process starts, forks and network attempts (the sentinel's program, its fork that runs none and its connection are read back)",
    watched, JSON.stringify(mineOf));
  runs.pop();

  for (const r of runs) {
    const p = r.probe;
    const own = new Set(["/usr/bin/env", p.argv[0]!, fs.realpathSync(p.argv[0]!), ...(p.starts ?? []).flatMap((s) => [s, fs.realpathSync(s)])]);
    const mine = seen(r.tag);
    const execs = mine.filter((x) => x.kind === "exec");
    const forks = mine.filter((x) => x.kind === "fork").reduce((sum, x) => sum + x.count, 0);
    const unexecuted = forksWithoutExec(mine);
    const starts = execs.map((x) => x.what);
    const stray = execs.filter((x) => !own.has(x.what) && !isGit(x.what, x.by)).map((x) => `${x.what} (from ${x.by})`);
    const network = mine.filter((x) => x.kind === "network").map((x) => x.what);
    const reached = mine.filter((x) => x.kind === "account" || x.kind === "denied-exec").map((x) => x.what);
    const refusal = !p.code || r.refused === p.code;
    const failures = [
      r.signal !== null || r.status !== p.exit ? `exit ${r.status} signal ${r.signal}, not ${p.exit}` : "",
      !refusal ? `refusal ${r.refused}, not ${p.code}` : "",
      !p.says.test(r.text) ? `does not say ${p.says}` : "",
      r.changed.length ? `changed ${r.changed.slice(0, 8).join(", ")}${r.changed.length > 8 ? ` and ${r.changed.length - 8} more` : ""}` : "",
      watched && !starts.length ? "no process start was reported" : "",
      unexecuted ? `${unexecuted} of ${forks} forks ran no program` : "",
      stray.length ? `started ${[...new Set(stray)].join(", ")}` : "",
      network.length ? `tried the network: ${[...new Set(network)].join(", ")}` : "",
      reached.length ? `reached ${[...new Set(reached)].join(", ")}` : "",
    ].filter(Boolean);
    note(`legacy ${p.name}: refused${p.code ? ` (${p.code})` : ""} before any effect, starting only its own process and Git, with no network`, watched && failures.length === 0,
      `${failures.join("; ")}${failures.length ? "\n" : ""}starts: ${[...new Set(starts)].join(", ")}; forks: ${forks}\n${r.text.slice(0, 600)}`);
  }

  // The Git gate is not a route: run with nothing staged, it may write only its own logs.
  const hookBefore = snapshot();
  const hook = spawnSync("/bin/bash", [path.join(code, "jstack/git-hooks/pre-commit")], { cwd: code, env, encoding: "utf8", timeout: 120_000 });
  const hookChanged = changes(hookBefore, snapshot());
  note("the Git gate with nothing staged changes nothing but its own logs", hook.status === 0 && hook.signal === null && hookChanged.length === 0,
    `exit ${hook.status}${hookChanged.length ? `, changed ${hookChanged.join(", ")}` : ""}\n${hook.stdout}${hook.stderr}`.slice(0, 600));
}
