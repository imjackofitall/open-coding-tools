import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ID, type Card, type Item } from "./card.ts";
import { git } from "./proof.ts";
import { latestWork } from "./rules.ts";
import { change, loadCards } from "./store.ts";
import { DASHBOARD_VERIFIER, VERIFICATION_DIR, verificationRun, type VerificationRun } from "./verification.ts";

const actor = { kind: "agent", name: DASHBOARD_VERIFIER } as const;
const interval = 1_000;
const limit = 256 * 1024;
const details = 1_000;
const cliError = z.object({ errors: z.array(z.object({ message: z.string() })) });
const exec = promisify(execFile);
const bun = process.versions.bun ? process.execPath : "bun";

type Landing = { at: string; slice: string; to: string; card?: string; evidenced?: true };
type Check = VerificationRun["checks"][string];
type Runs = Record<string, VerificationRun>;
type Command = Item & { command: string };
type Task = { run: VerificationRun; item: Command };
type Tools = { entry: string; native: string; env: NodeJS.ProcessEnv; landings: () => Map<string, Landing> };
type Worker = {
  timer?: NodeJS.Timeout;
  turning: boolean;
  child?: Promise<void>;
  active?: Task;
  finished?: { task: Task; detail: string };
  probeAfter: string;
};

const key = Symbol.for("jstack.dashboard.verification");
const scope = globalThis as unknown as Record<symbol, Map<string, Worker> | undefined>;

function publish(dir: string, runs: Runs) {
  // Keep the live source bounded even if a kitchen has unusually many reviews or long commands.
  const rows: string[] = [];
  let size = 3;
  for (const [card, run] of Object.entries(runs)) {
    const row = `${JSON.stringify(card)}:${JSON.stringify(run)}`;
    const bytes = Buffer.byteLength(row) + 1;
    if (size + bytes > limit) continue;
    size += bytes;
    rows.push(row);
  }
  save(dir, "status.json", `{${rows.join(",")}}\n`);
}

function save(dir: string, name: string, bytes: string) {
  const file = path.join(dir, name);
  if (fs.statSync(file, { throwIfNoEntry: false })?.size === Buffer.byteLength(bytes) && fs.readFileSync(file, "utf8") === bytes) return;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(/* turbopackIgnore: true */ dir, `.${name}.${process.pid}`);
  try {
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readRun(dir: string, name: string, card: string, maxBytes: number, since = 0): VerificationRun | undefined {
  try {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > maxBytes || stat.mtimeMs < since) return;
    const parsed = verificationRun.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (parsed.success && parsed.data.card === card) return parsed.data;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

const review = (card: Card) => card.status === "review" && !card.archived && ID.test(card.id);
const commands = (card: Card): Command[] => card.acceptance.filter((item): item is Command =>
  item.how === "command" && Boolean(item.command) && /^a\d+$/.test(item.id));
const unsigned = (card: Card, item: Item) => !item.verified && ![card.agent, item.claim?.by].includes(actor.name);
const matching = (run: VerificationRun | undefined, item: Command) => {
  const check = run?.checks[item.id];
  return check?.command === item.command ? check : undefined;
};
const sameRun = (a: VerificationRun | undefined, b: VerificationRun) => a !== undefined && a.card === b.card && a.commit === b.commit && a.slice === b.slice;
const sameItem = (a: Command, b: Command) => a.id === b.id && a.command === b.command && a.text === b.text;
const at = (card: string, landing: Landing): VerificationRun => ({ card, slice: landing.slice, commit: landing.to, checks: {} });
const on = (root: string, commit: string, ref: string) => git(root, ["merge-base", "--is-ancestor", commit, ref]).status === 0;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const warn = (e: unknown) => console.warn(`verification: ${message(e)}`);

function latestLandings(rows: Landing[]) {
  const latest = new Map<string, Landing>();
  for (const row of rows) if (row.card && ID.test(row.card)) latest.set(row.card, row);
  return latest;
}

function approved(root: string, landing: Landing | undefined, since: number): landing is Landing {
  return landing?.evidenced === true && Date.parse(landing.at) >= since
    && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(landing.to) && typeof landing.slice === "string" && !!landing.slice
    && on(root, landing.to, "refs/heads/main");
}

async function fallback(tools: Tools, root: string, { run, item }: Task): Promise<string | undefined> {
  try {
    await exec(bun, ["--no-install", "--no-env-file", tools.entry, "card", "verify", run.card, item.id, "--agent", actor.name, "--at", run.commit, "--kitchen", root, "--json"], { cwd: root, env: tools.env });
  } catch (error) {
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string" && error.stdout) {
      try {
        const parsed = cliError.safeParse(JSON.parse(error.stdout));
        const reason = parsed.success && parsed.data.errors.map((e) => e.message).join("\n");
        if (reason) return reason.slice(-details);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
    }
    return message(error).slice(-details);
  }
}

async function probe(tools: Tools, root: string, card: string) {
  const child = spawn(tools.native, ["verify-review", card], { cwd: root, env: tools.env, stdio: ["ignore", "ignore", "pipe"] });
  let tail = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { tail = (tail + chunk).slice(-details); });
  const [code, signal] = await once(child, "close");
  // The native gate owns its check results, including real command failures.
  if (code !== 0 && code !== 3) throw new Error(`verify-review ${card}: ${tail.trim() || signal || `exit ${code}`}`);
}

function startChild(worker: Worker, job: Promise<void>) {
  worker.child = job.catch(warn).finally(() => { worker.child = undefined; });
}

function tools(root: string): Tools | undefined {
  // Next bundles this module. The executors must come from the app installation, not DASH_ROOT.
  const cwd = process.cwd();
  const framework = [path.resolve(/* turbopackIgnore: true */ cwd, ".."), path.resolve(/* turbopackIgnore: true */ cwd, "../kitchen")]
    .find((dir) => fs.statSync(path.join(dir, "cli/jstack.ts"), { throwIfNoEntry: false })?.isFile());
  if (!framework) return;
  const trusted = process.env.DASH_VERIFICATION_ROOT ?? path.dirname(framework);
  if (!path.isAbsolute(trusted)) return;
  const canonical = fs.realpathSync(root);
  if (canonical !== fs.realpathSync(trusted)) return;
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.status !== 0 || fs.realpathSync(path.dirname(common.stdout.trim())) !== canonical) return;
  const require = createRequire(path.join(cwd, "package.json"));
  const entry = path.join(framework, "cli/jstack.ts");
  const { landings }: { landings: (root: string) => Landing[] } = require(path.join(framework, "executive-chef/kitchen.ts"));
  const { nativeTool }: { nativeTool: (name: string, entry: string) => string } = require(path.join(framework, "cli/entry.ts"));
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX"]) delete env[name];
  return { entry, env, landings: () => latestLandings(landings(root)), native: path.resolve(nativeTool("go-core", entry)) };
}

async function turn(root: string, tools: Tools, worker: Worker) {
  const dir = path.join(root, VERIFICATION_DIR);
  const failureFile = (card: string, item: string) => `failure-${card}-${item}.json`;
  if (worker.finished) {
    const { task: { run, item }, detail } = worker.finished;
    const failed: VerificationRun = { ...run, checks: { [item.id]: { command: item.command, state: "failed", detail } } };
    save(dir, failureFile(run.card, item.id), `${JSON.stringify(failed)}\n`);
    worker.finished = undefined;
  }
  const { cards } = await loadCards(root);
  const rows = tools.landings();
  const ids = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { id } of cards) {
    if (ids.has(id)) ambiguous.add(id);
    ids.add(id);
  }
  const status: Runs = {};
  const candidates: string[] = [];
  let next: Task | undefined;
  for (const card of cards.filter(review).sort((a, b) => a.id.localeCompare(b.id))) {
    if (ambiguous.has(card.id)) continue;
    const checks = commands(card);
    if (!checks.length) continue;
    const since = latestWork(card);
    const gate = readRun(dir, `${card.id}.json`, card.id, limit, since);
    const landing = rows.get(card.id);
    const hasUnsigned = checks.some((item) => unsigned(card, item));
    const exact = hasUnsigned && approved(root, landing, since) ? at(card.id, landing) : undefined;
    const gateIsOlder = !!(gate && exact && gate.commit !== exact.commit && on(root, gate.commit, exact.commit));
    const landed = exact && (!gate || sameRun(gate, exact) || gateIsOlder) ? exact : undefined;
    const run = landed ?? gate;
    const currentGate = gateIsOlder ? undefined : gate;
    if (!landed && hasUnsigned) candidates.push(card.id);
    if (!run) continue;
    const show: VerificationRun = { ...run, landed: !!landed, checks: {} };
    const signs: Command[] = [];
    for (const item of checks) {
      const seen = matching(currentGate, item);
      const active = worker.active;
      let result: Check | undefined = seen;
      if (unsigned(card, item) && landed) {
        if (seen?.state === "passed") signs.push(item);
        if (!seen) {
          if (active && sameRun(active.run, run) && sameItem(active.item, item)) result = { command: item.command, state: "running" };
          else {
            const failed = readRun(dir, failureFile(card.id, item.id), card.id, Infinity, since);
            const failure = sameRun(failed, run) ? matching(failed, item) : undefined;
            result = failure ?? { command: item.command, state: "queued" };
            if (!failure) next ??= { run, item };
          }
        }
      }
      if (result) show.checks[item.id] = { ...result, ...(result.detail === undefined ? {} : { detail: result.detail.slice(-details) }) };
    }
    if (Object.keys(show.checks).length) status[card.id] = show;
    if (signs.length) {
      try {
        const note = `its command passed at ${run.commit.slice(0, 12)} in the independent integration gate`;
        await change(root, card.id, signs.map((item) => ({ do: "verify", item: item.id, result: "pass", note })), actor, {
          check(current) {
            const latest = tools.landings().get(card.id);
            const published = readRun(dir, `${card.id}.json`, card.id, limit, since);
            const items = commands(current);
            if (!review(current) || current.file !== card.file || latestWork(current) !== since
              || !approved(root, latest, since) || !sameRun(at(card.id, latest), run) || !sameRun(published, run)
              || !signs.every((item) => matching(published, item)?.state === "passed"
                && items.some((fresh) => sameItem(fresh, item) && unsigned(current, fresh)))) {
              throw new Error(`${card.id}: card or integration evidence changed before signing`);
            }
          },
        });
      } catch (e) {
        warn(e);
      }
    }
  }
  if (!worker.child && !worker.finished && next) {
    const task = next;
    status[task.run.card]!.checks[task.item.id] = { command: task.item.command, state: "running" };
    publish(dir, status);
    worker.active = task;
    startChild(worker, fallback(tools, root, task).then((detail) => {
      worker.active = undefined;
      if (detail) worker.finished = { task, detail };
    }));
  } else {
    publish(dir, status);
    if (!worker.child && !worker.finished && candidates.length && fs.existsSync(tools.native)) {
      const card = candidates[(candidates.indexOf(worker.probeAfter) + 1) % candidates.length]!;
      worker.probeAfter = card;
      startChild(worker, probe(tools, root, card));
    }
  }
}

/** Start with the stream, not when Next loads this route during a build. */
export function startVerification(root: string) {
  if (process.env.NEXT_PUBLIC_DASH_SAMPLE === "1") return;
  try {
    const executors = tools(root);
    if (!executors) return;
    const workers = scope[key] ??= new Map();
    const worker: Worker = workers.get(root) ?? { turning: false, probeAfter: "" };
    workers.set(root, worker);
    clearInterval(worker.timer);
    const tick = () => {
      if (worker.turning) return;
      worker.turning = true;
      void turn(root, executors, worker).catch(warn).finally(() => { worker.turning = false; });
    };
    worker.timer = setInterval(tick, interval);
    worker.timer.unref();
    tick();
  } catch (e) {
    warn(e);
  }
}
