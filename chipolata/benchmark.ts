import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileViews } from "./files.ts";
import { openHost, type DirectoryListing } from "./host.ts";
import { Refusal, type Excerpt } from "./refusal.ts";
import { hasSavedSubscription, openSubscription, type Subscription } from "./subscription.ts";
import { codingSession, type Meter, type Provider } from "./turn.ts";

type Task = "search" | "edit";
type ToolSet = "bounded" | "compact";
type Mode = "offline" | "live";
type Settings = { model: string; reasoningEffort: string | null; serviceTier: string | null };

const gate = "flag=checkout-v2; enabled=true";
const checkout: Record<string, number> = { billing: 6, delivery: 19, identity: 0, inventory: 0, orders: 11, returns: 0 };
const expectedSearch = "RESULT billing.conf:6,delivery.conf:19,orders.conf:11";
const dispatchPaths = ["country.conf", "metro.conf"];
const retryTargets: Record<number, string> = { 3: "initial", 14: "deferred", 25: "requeue" };
const dispatchRule = /^(express\.[a-z]+\.retry_limit = )2$/;
const prompts = {
  search: `Audit every service .conf file for the exact case-sensitive marker \`${gate}\`. Ignore disabled gates, preview flags and other lookalikes. Report all matching file:line locations, sorted by path, in one plain final line: RESULT path:line,path:line (no spaces after commas). Do not change files.`,
  edit: "Raise every express delivery retry_limit currently set to 2 to 4 in country.conf and metro.conf. Leave every other setting unchanged, including non-express rules and express rules already on other limits. Run the authorised check after the last edit and report its status.",
};

function serviceConfig(service: string, enabledLine: number) {
  return Array.from({ length: 24 }, (_, i) => {
    const route = `${service}.${i + 1}`;
    const flag = enabledLine === i + 1 ? gate : i % 3 === 0 ? "flag=checkout-v2; enabled=false" :
      i % 3 === 1 ? "flag=checkout-v2-preview; enabled=true" : "flag=standard-checkout; enabled=true";
    return `route=${route}; ${flag}; timeout_ms=${900 + 50 * i}; policy=same-region\n`;
  }).join("");
}

function dispatchConfig(path: string, limit: number) {
  const region = path.slice(0, -5);
  return Array.from({ length: 26 }, (_, i) => {
    const rule = retryTargets[i + 1];
    if (rule) return `express.${rule}.retry_limit = ${limit}\n`;
    if (i === 3) return "express.manual.retry_limit = 1\n";
    if (i === 20) return "standard.initial.retry_limit = 2\n";
    return `dispatch.${region}.lane_${i + 1} = priority:${i % 5}; timeout_ms:${1400 + 50 * i}; policy:same-region\n`;
  }).join("");
}

// Deterministic tool traffic, not a simulated model or a source of provider usage.
function replay(task: Task): Provider {
  return async ({ onTool, onText, tools }) => {
    const declared = new Set(tools.map(({ name }) => name));
    const call = async <T>(name: string, args: unknown): Promise<T> => {
      if (!declared.has(name)) throw new Error(`${name} is not available in this toolset`);
      const result = await onTool(name, args);
      if (!result.success) throw new Error(`${name}: ${result.text}`);
      return JSON.parse(result.text);
    };
    const read = (path: string) => call<Excerpt>("read_file", { path, first: 1, last: 40 });
    if (task === "search") {
      const matches = [];
      const search = declared.has("search_files");
      const pages = search ? (await call<{ matches: Excerpt[] }>("search_files", { path: ".", query: gate })).matches : [];
      if (!search) {
        const { entries } = await call<DirectoryListing>("list_files", { path: "." });
        for (const { path, kind } of entries) if (kind === "file" && path.endsWith(".conf")) pages.push(await read(path));
      }
      for (const { path, lines } of pages)
        for (const { line, text } of lines) if (text.includes(gate)) matches.push(`${path}:${line}`);
      onText(`RESULT ${matches.sort().join(",")}\n`);
    } else {
      for (const path of dispatchPaths) {
        const { tag, lines } = await read(path);
        const ranges: { first: number; last: number; insert: false; replacement: string }[] = [];
        for (const { line, text } of lines) {
          const match = dispatchRule.exec(text.trimEnd());
          if (match) ranges.push({ first: line, last: line, insert: false, replacement: `${match[1]}4` });
        }
        if (!ranges.length) throw new Error(`No express retry settings in ${path}`);
        if (declared.has("edit_ranges")) await call("edit_ranges", { path, tag, ranges });
        else {
          // One contiguous save per file avoids extra snapshot reads in the baseline.
          const first = ranges[0]!.first, last = ranges.at(-1)!.last;
          let next = 0;
          const replacement = lines.slice(first - 1, last).map(({ line, text }) =>
            line === ranges[next]?.first ? ranges[next++]!.replacement + "\n" : text).join("").slice(0, -1);
          await call("edit_file", { path, tag, first, last, insert: false, replacement });
        }
      }
      const { status } = await call<{ status: number }>("run_check", {});
      onText(`Verification: ${status === 0 ? "passed" : "failed"}\n`);
    }
  };
}

function sameSettings(a: Settings, b: Settings) {
  return a.model === b.model && a.reasoningEffort === b.reasoningEffort && a.serviceTier === b.serviceTier;
}

async function run(task: Task, mode: Mode, toolSet: ToolSet) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "chipolata-benchmark-"));
  const edit = task === "edit";
  const telemetry: {
    providerReportedTokens: number | null;
    providerLastUsage: Omit<Meter, "totalTokens"> | null;
    settings: Settings | null;
    settingsChanged: boolean;
  } = { providerReportedTokens: null, providerLastUsage: null, settings: null, settingsChanged: false };
  let subscription: Subscription | undefined;
  let toolCalls = 0, toolPayloadBytes = 0;
  let started: number | undefined, elapsedMs: number | null = null;
  let verified = false;
  let error: { code: string; reason: string; next: string } | undefined;
  try {
    if (edit) for (const path of dispatchPaths) writeFileSync(join(root, path), dispatchConfig(path, 2));
    else for (const [service, enabledLine] of Object.entries(checkout)) writeFileSync(join(root, `${service}.conf`), serviceConfig(service, enabledLine));
    const host = openHost({ root, mode: edit ? "workspace-write" : "read-only" });
    const editsMatch = () => readdirSync(root).length === dispatchPaths.length &&
      dispatchPaths.every(path => host.read(path).text === dispatchConfig(path, 4));
    const signal = AbortSignal.timeout(120_000);
    let provider: Provider;
    if (mode === "live") {
      subscription = await openSubscription(root, observed => {
        if (telemetry.settings && !sameSettings(telemetry.settings, observed)) telemetry.settingsChanged = true;
        telemetry.settings = observed;
      });
      await subscription.login(signal);
      provider = subscription.turn;
    } else provider = replay(task);
    let text = "";
    const measure: Provider = request => {
      text = "";
      toolPayloadBytes += Buffer.byteLength(JSON.stringify(request.tools));
      let lastItem: string | undefined;
      return provider({
        ...request,
        onText(delta, item) {
          request.onText(delta, item);
          if (edit) return;
          if (item !== lastItem) text = "";
          lastItem = item;
          text += delta;
        },
        async onTool(name, args) {
          toolCalls++;
          toolPayloadBytes += Buffer.byteLength(JSON.stringify({ name, args }));
          const result = await request.onTool(name, args);
          toolPayloadBytes += Buffer.byteLength(result.text);
          return result;
        },
      });
    };
    const turn = codingSession(measure, fileViews(host), {
      write: edit, toolSet,
      check: edit ? async () => editsMatch() ? { status: 0, stdout: "Express retry limits updated; unrelated settings unchanged.\n", stderr: "" } :
        { status: 1, stdout: "", stderr: "Expected only express retry limits of 2 to change to 4.\n" } : undefined,
    });
    started = performance.now();
    const verification = await turn(prompts[task], signal, {
      text() {}, tool() {},
      usage({ totalTokens, ...last }) {
        if (mode !== "live" || last.contextTokens === null) return;
        telemetry.providerReportedTokens = totalTokens;
        telemetry.providerLastUsage = last;
      },
    });
    verified = edit ? verification === "passed" && editsMatch() : text.trimEnd() === expectedSearch;
  } catch (failure) {
    if (mode === "offline" || !(failure instanceof Refusal)) throw failure;
    error = { code: failure.code, reason: failure.message, next: failure.next };
  } finally {
    if (started !== undefined) elapsedMs = performance.now() - started;
    try { await subscription?.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
  return { toolSet, verified, elapsedMs, toolCalls, toolPayloadBytes, estimatedToolPayloadTokens: Math.ceil(toolPayloadBytes / 4),
    ...telemetry, error };
}

async function benchmark(task: Task, mode: Mode) {
  const bounded = await run(task, mode, "bounded");
  const compact = await run(task, mode, "compact");
  const verified = bounded.verified && compact.verified;
  const comparable = bounded.settings && compact.settings && !bounded.settingsChanged && !compact.settingsChanged &&
    sameSettings(bounded.settings, compact.settings);
  const reportedSavings = verified && comparable && bounded.providerReportedTokens !== null && compact.providerReportedTokens !== null ?
    bounded.providerReportedTokens - compact.providerReportedTokens : null;
  const providerComparisonUnavailable = mode === "offline" ? "Offline runs do not contact a model provider" :
    !verified ? "A task did not pass verification" :
    !comparable ? "Both runs must report matching model, reasoning effort and service tier" :
    reportedSavings === null ? "Provider token usage was not reported for both runs" : null;
  return {
    task, mode, provider: mode === "live" ? "Codex / ChatGPT subscription" : "none (scripted tool calls)",
    grant: task === "edit" ? "workspace-write" : "read-only", ponytail: "full",
    verification: task === "edit" ? "Passing authorised check after the last write and exact final fixture contents" : "Exact final location list",
    estimateMethod: "ceil((tool schema, call and result UTF-8 bytes) / 4); excludes other text, protocol framing and context replay",
    elapsedMethod: "Coding turn and verification only; excludes fixture setup, sign-in and cleanup",
    providerUsageMethod: "Reported total is cumulative for the run; last usage is the latest notification, not a cumulative breakdown. Input and output counts are not exposed by this adapter.",
    quotaAndCost: "Not available; provider-reported usage is not billing or remaining quota",
    bounded, compact,
    estimatedToolPayloadTokensSaved: verified && (mode === "offline" || comparable) ?
      bounded.estimatedToolPayloadTokens - compact.estimatedToolPayloadTokens : null,
    providerReportedTokensSaved: reportedSavings,
    providerComparisonUnavailable,
  };
}

async function main() {
  const usage = "Usage: bun --config=/dev/null --no-env-file --no-install chipolata/benchmark.ts --offline|--live search|edit";
  const [option, task, extra] = process.argv.slice(2);
  if (option === "--help" && !task) return console.log(usage);
  if (extra !== undefined || option !== "--offline" && option !== "--live" || task !== "search" && task !== "edit") throw new Error(usage);
  const live = option === "--live";
  if (live) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("Live benchmarks require an interactive terminal and operator confirmation.");
    if (!hasSavedSubscription()) throw new Error("Use /auth in Chipolata first; benchmarks only use saved ChatGPT sign-in.");
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await prompt.question(`Run the ${task} task once with each toolset using your ChatGPT subscription? Remaining quota and cost are unknown. Type yes: `);
      if (answer !== "yes") throw new Error("Live benchmark not authorised.");
    } finally { prompt.close(); }
  }
  const report = await benchmark(task, live ? "live" : "offline");
  console.log(JSON.stringify(report, null, 2));
  if (!report.bounded.verified || !report.compact.verified || live && report.providerReportedTokensSaved === null) process.exitCode = 1;
}

try { await main(); }
catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
