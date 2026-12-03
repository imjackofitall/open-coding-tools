import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { frontMatter } from "../../packages/design/kit/header.ts";
import { isMain } from "../cli/entry.ts";
import { loadCard } from "../dashboard/core/cards/store.ts";
import { mainRoot, ORCH } from "../executive-chef/kitchen.ts";
import { kitchenConfig } from "../executive-chef/measure.ts";

type Check = { card: string | null; item: string | null; command: string };

const processExhausted = /\bEAGAIN\b|resource temporarily unavailable/i;
const exhaustionNote = " [process spawn failed: EAGAIN]";

function output(bin: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  const r = spawnSync(bin, args, { cwd, env, encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${bin} ${args.join(" ")}: ${r.stderr.trim() || r.signal || r.status}`);
  return r.stdout.trim();
}

async function checks(repo: string, root: string, menu?: string): Promise<Check[]> {
  const menus = ".plans/menus";
  // Kitchens whose plans are private track them outside the code repository.
  const records = fs.existsSync(path.join(repo, menus)) ? repo : root;
  const dir = path.join(records, menus);
  const choices = fs.readdirSync(dir).sort().filter(file => file.endsWith(".md")).flatMap(file => {
    const { data } = frontMatter(fs.readFileSync(path.join(dir, file), "utf8"));
    return Array.isArray(data.cards) && data.cards.length ? [{ file, key: data.key, status: data.status, cards: data.cards as unknown[] }] : [];
  });
  const active = choices.filter(m => m.status === "Approved" || m.status === "In progress");
  const selected = menu ? choices.filter(m => m.key === menu) : active.length ? active : records === repo ? choices : [];
  if (selected.length !== 1) throw new Error(`expected one menu with cards in ${dir}; choose one by key with --menu (${choices.map(m => m.key).join(", ") || "none"})`);
  const { file, cards } = selected[0];
  const jobs: Check[] = [];
  const seen = new Set<string>();
  for (const entry of cards) {
    if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string" || seen.has(entry.id))
      throw new Error(`${file}: expected unique card IDs`);
    seen.add(entry.id);
    const card = await loadCard(records, entry.id);
    for (const item of card.acceptance) {
      if (item.how !== "command") continue;
      if (!item.command?.trim()) throw new Error(`${card.file}: ${item.id} has no command`);
      jobs.push({ card: card.id, item: item.id, command: item.command });
    }
  }
  const config = path.join(repo, "kitchen.config");
  const { tests: { command } } = kitchenConfig(fs.readFileSync(fs.existsSync(config) ? config : path.join(root, "kitchen.config"), "utf8"));
  if (!command?.trim()) throw new Error("kitchen.config: add a [tests] command");
  jobs.push({ card: null, item: null, command });
  return jobs;
}

async function logged(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, log: string): Promise<number> {
  const fd = fs.openSync(log, "wx");
  try {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", fd, fd] });
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 + os.constants.signals[signal] : 1)));
    return await promise;
  } catch (e) {
    fs.writeSync(fd, `${e}\n`);
    return 127;
  } finally {
    fs.closeSync(fd);
  }
}

// Probe the adjacent port too: the dashboard's health server uses DASH_E2E_PORT + 1.
async function port(used: Set<number>, pair = false): Promise<number> {
  for (;;) {
    const first = createServer().listen(0, "127.0.0.1");
    await once(first, "listening");
    const { port } = first.address() as AddressInfo;
    try {
      if (used.has(port) || (pair && (port === 65535 || used.has(port + 1)))) continue;
      if (pair) {
        const second = createServer().listen(port + 1, "127.0.0.1");
        try {
          await once(second, "listening");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
          throw e;
        } finally {
          second.close();
        }
        used.add(port + 1);
      }
      used.add(port);
      return port;
    } finally {
      first.close();
    }
  }
}

async function taste(ref: string, by: string, menu?: string): Promise<number> {
  const root = mainRoot(process.cwd());
  const commit = output("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], process.cwd());
  const orch = path.join(root, ORCH);
  const receipts = path.join(orch, "receipts");
  const base = path.join(orch, "taste");
  const history = path.join(base, "durations.jsonl");
  fs.mkdirSync(receipts, { recursive: true });
  fs.mkdirSync(base, { recursive: true });
  const logs = fs.mkdtempSync(path.join(base, `${commit}-`));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-taste-"));
  const repo = path.join(work, "repo");
  try {
    output("git", ["clone", "--quiet", "--local", "--no-checkout", "--no-recurse-submodules", root, repo], work);
    output("git", ["checkout", "--quiet", "--detach", commit], repo);
    const tree = output("git", ["rev-parse", "HEAD^{tree}"], repo);
    const lock = fs.readFileSync(path.join(repo, "bun.lock"));
    const go = process.env.GO || "go";
    // Keep installed tool inputs available after replacing HOME for each job.
    const home = os.homedir();
    const browserCache = process.platform === "darwin" ? path.join(home, "Library", "Caches")
      : process.env.XDG_CACHE_HOME || path.join(home, ".cache");
    const env: NodeJS.ProcessEnv = { ...process.env, BUN: process.execPath, GO: go, COOK_ORCH: orch,
      BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? path.join(home, ".bun/install/cache"),
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(browserCache, "ms-playwright"),
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}` };
    delete env.JSTACK_NATIVE_DIR;
    delete env.JSTACK_INVARIANTS;
    delete env.DASH_E2E_URL;
    const toolchain = { bun: process.versions.bun!, go: output(go, ["version"], repo, env) };
    const inputs = createHash("sha256").update(`${tree}\0`).update(lock).update(`\0${toolchain.bun}\0${toolchain.go}`).digest("hex");
    for (const [name, bin, ...args] of [
      ["frozen-install", process.execPath, "--no-env-file", "jstack/harness/frozen-install.ts"],
      ["native-install", "bash", "jstack/harness/go/install.sh"],
    ]) {
      const log = path.join(logs, `${name}.log`);
      const exit = await logged(bin, args, repo, env, log);
      if (exit !== 0) {
        const reason = processExhausted.test(fs.readFileSync(log, "utf8")) ? exhaustionNote : "";
        throw new Error(`${name} exited ${exit}${reason}: ${log}`);
      }
    }
    const plan = await checks(repo, root, menu);
    const verify = path.join(repo, "jstack/harness/verify-cards.ts");
    // Only the tasted commit can say which of its commands provide equivalent evidence.
    const evidence: ((command: string) => string | undefined) | undefined = fs.existsSync(verify)
      ? (await import(pathToFileURL(verify).href)).sharedReplayEvidence : undefined;
    const durations = new Map<string, number>();
    if (fs.existsSync(history)) for (const line of fs.readFileSync(history, "utf8").trim().split("\n")) {
      if (!line) continue;
      const [command, ms]: [string, number] = JSON.parse(line);
      durations.set(command, ms);
    }
    const groups = new Map<string, Check[]>();
    const queue: Check[][] = [];
    for (const check of plan) {
      const key = evidence?.(check.command);
      const group = key ? groups.get(key) : undefined;
      if (group) group.push(check);
      else {
        const group = [check];
        queue.push(group);
        if (key) groups.set(key, group);
      }
    }
    const jobs = queue.map(group => ({
      group, ms: Math.max(...group.map(c => durations.get(c.command) ?? 0)),
      slots: /^bun jstack\/harness\/verify\.ts \S+ inventory$/.test(group[0].command) ? 1 : 2,
    }))
      .sort((a, b) => b.ms - a.ms);
    const used = new Set<number>();
    const ports: Record<string, string>[] = [];
    for (const _ of jobs) {
      const dashboard = String(await port(used, true));
      const docs = String(await port(used));
      ports.push({ DASH_E2E_PORT: dashboard, DASH_PORT: dashboard, DOCS_E2E_PORT: docs, PORT: docs });
    }
    let next = 0;
    let failed = 0;
    const label = ({ card, item }: Check) => card ? `${card}/${item}` : "kitchen tests";
    const run = async (i: number) => {
      const { group } = jobs[i];
      const { card, command } = group[0];
      const log = path.join(logs, `${i + 1}.log`);
      const checkout = path.join(work, `job-${i}`);
      const HOME = path.join(work, `home-${i}`);
      const TMPDIR = path.join(work, `tmp-${i}`);
      fs.mkdirSync(HOME);
      fs.mkdirSync(TMPDIR);
      console.log(`RUN ${group.map(label).join(", ")}: ${command}`);
      const started = performance.now();
      const exit = await logged("sh", ["-c", 'cp "$1" "$2" "$3" && cd "$3" && exec bash -c "$4"',
        "taste", process.platform === "darwin" ? "-cRp" : "-Rp", repo, checkout, command], work, { ...env, ...ports[i], HOME, TMPDIR }, log);
      const ms = Math.round(performance.now() - started);
      const at = new Date().toISOString();
      const hash = createHash("sha256");
      let reason = "";
      if (exit === 0) {
        for await (const chunk of fs.createReadStream(log)) hash.update(chunk);
      } else {
        const bytes = fs.readFileSync(log);
        hash.update(bytes);
        // The kitchen gate summarises failures; the fork error can be in its retained log.
        const details = path.join(checkout, ".scratch/test/jstack");
        if (processExhausted.test(bytes.toString()) || (card === null && fs.existsSync(details) &&
          fs.readdirSync(details).some(file => file.endsWith(".log") &&
            processExhausted.test(fs.readFileSync(path.join(details, file), "utf8"))))) reason = exhaustionNote;
      }
      const logSha256 = hash.digest("hex");
      for (const check of group) {
        fs.appendFileSync(path.join(receipts, `${commit}.jsonl`), JSON.stringify({ commit, tree, ...check, toolchain,
          inputs, exit, log: path.relative(root, log), logSha256, by, at }) + "\n");
        if (exit === 0) fs.appendFileSync(history, JSON.stringify([check.command, ms]) + "\n");
        console.log(`${exit === 0 ? "PASS" : `FAIL (${exit})${reason}`} ${label(check)}: ${log}`);
        if (exit !== 0) failed++;
      }
    };
    // Two build or replay jobs can already occupy the host with their own workers.
    const budget = 4;
    let available = budget;
    let released = Promise.withResolvers<void>();
    const worker = async () => {
      while (next < jobs.length) {
        const { slots } = jobs[next];
        if (available < slots) {
          await released.promise;
          continue;
        }
        available -= slots;
        try {
          await run(next++);
        } finally {
          available += slots;
          released.resolve();
          released = Promise.withResolvers<void>();
        }
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: Math.min(budget, os.availableParallelism(), jobs.length) }, worker));
    for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
    console.log(`${plan.length - failed}/${plan.length} checks passed at ${commit}. Logs: ${logs}`);
    return failed ? 1 : 0;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  try {
    const { positionals: [ref, ...extra], values: { by, menu } } = parseArgs({ allowPositionals: true,
      options: { by: { type: "string" }, menu: { type: "string" } } });
    if (!ref || extra.length || !by?.trim() || /[\r\n]/.test(by))
      throw new Error("usage: bun jstack/harness/taste.ts <commit> --by <taster> [--menu <key>]");
    process.exitCode = await taste(ref, by.trim(), menu);
  } catch (e) {
    console.error(`taste: ${(e as Error).message}`);
    process.exitCode = 2;
  }
}
