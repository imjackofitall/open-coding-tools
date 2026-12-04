import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileViews } from "./files.ts";
import { openHost } from "./host.ts";
import { Refusal } from "./refusal.ts";
import { openSubscription, type Subscription } from "./subscription.ts";
import { codingSession, type Meter, type Provider } from "./turn.ts";

const authUrl = "https://auth.openai.com/oauth/authorize?state=fixture";
const tool = { type: "function", name: "read_file", description: "Read a protected file", inputSchema: { type: "object" } } as const;
const args = { path: "main.ts" };
const result = { text: "protected excerpt", success: true };
const signal = new AbortController().signal;
const task = { prompt: "Read main.ts", instructions: "Use only protected tools", tools: [tool], signal,
  onText() {}, onUsage() {}, async onTool() { throw new Error("An unexpected tool call reached the host"); },
} satisfies Parameters<Provider>[0];

const failureCodes = { unauthorized: "codex-auth", rateLimitExceeded: "codex-quota", contextWindowExceeded: "codex-context" };
const budgetCodes = {
  "budget-unknown": "codex-budget-unknown",
  "budget-rounded": "codex-budget-unknown",
  "budget-unavailable": "codex-budget-unknown",
  "budget-exhausted": "codex-budget-exhausted",
  "budget-rate-limit": "codex-budget-rate-limit",
} as const;
type Mode = "chatgpt" | "spoofed-url" | "api-account" | "unsafe-thread" | "interrupt" | "unconfirmed-interrupt"
  | "rollover" | "rollover-overflow" | "unknown-window" | "reactive-rule" | "reactive-repeat" | "reactive-unconfirmed" | "reactive-rollover"
  | "rollover-price" | "rollover-price-unknown-tier" | "rollover-price-no-breakdown"
  | "cook-retry" | "cook-over" | "cook-malformed" | "cook-missing" | "cook-cancel" | "cook-model-unavailable" | "cook-tier-unpriced"
  | "cook-missing-later" | "cook-pending"
  | keyof typeof failureCodes | keyof typeof budgetCodes;
function fixture(t: TestContext, mode: Mode = "chatgpt", saved = false) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "chipolata-subscription-test-"));
  const workspace = join(root, "workspace");
  const bin = join(root, "bin");
  const link = join(root, "outside-link");
  const log = join(root, "transcript.jsonl");
  const toolStarted = join(root, "tool-started");
  const script = join(root, "server.cjs");
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  mkdirSync(workspace);
  const profile = join(root, ".chipolata-codex");
  if (saved) {
    mkdirSync(profile, { mode: 0o700 });
    writeFileSync(join(profile, "auth.json"), "fixture credentials", { mode: 0o600 });
  }
  mkdirSync(bin);
  symlinkSync(workspace, link);
  writeFileSync(join(workspace, "codex"), "#!/bin/sh\nexit 97\n", { mode: 0o700 });
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec ${quote(process.execPath)} ${"bun" in process.versions ? "--config=/dev/null --no-env-file --no-install " : ""}${quote(script)} "$@"\n`, { mode: 0o700 });
  const env = { PATH: ["relative/path", workspace, link, bin].join(delimiter), HOME: root, TMPDIR: root, CODEX_HOME: workspace,
    OPENAI_API_KEY: "not-for-codex", CODEX_APP_SERVER_TEST_USER_CONFIG_FILE: "not-for-codex", HTTPS_PROXY: "not-for-codex" };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let subscription: Subscription | undefined;
  t.after(async () => {
    try { await subscription?.close(); }
    finally {
      for (const [key, value] of Object.entries(oldEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  writeFileSync(script, `
const { appendFileSync, existsSync, statSync, watch } = require('node:fs');
const { createInterface } = require('node:readline');
const mode = ${JSON.stringify(mode)};
const failures = ${JSON.stringify(failureCodes)};
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('codex-cli 0.172.0'); process.exit(0); }
const trace = message => appendFileSync(${JSON.stringify(log)}, JSON.stringify(message) + '\\n');
const send = (...messages) => process.stdout.write(messages.map(message => JSON.stringify(message) + '\\n').join(''));
const cwd = process.cwd();
trace({ startup: { argv, env: process.env, cwd, mode: statSync(cwd).mode & 0o777 } });
let signedIn = ${saved};
let count = 0;
let threadCount = 0;
let threadId;
const turn = (id, status) => ({ id, status, items: [], itemsView: 'notLoaded', rootTurnId: null, error: null,
  startedAt: null, completedAt: null, durationMs: null });
const notification = (method, params) => ({ method, params });
const complete = (id, status = 'completed') => notification('turn/completed', { threadId, turn: turn(id, status) });
const tokens = totalTokens => ({ totalTokens, inputTokens: totalTokens - 1, outputTokens: 1,
  cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 });
const delta = (turnId, delta) => notification('item/agentMessage/delta', { threadId, turnId, itemId: 'message-1', delta });
const dynamic = (id, turnId, callId, fields = {}) => ({ id, method: 'item/tool/call', params: {
  threadId, turnId, callId, namespace: null, tool: 'read_file', arguments: ${JSON.stringify(args)}, ...fields,
} });
const create = (id, turnId, path) => dynamic(id, turnId, id, { tool: 'create_file', arguments: { path, text: 'saved\\n' } });
const forbidden = turnId => send(delta(turnId, '\\n+++ b/AG'), delta(turnId, 'ENTS.md\\n'),
  create('queued-' + turnId, turnId, 'not-dispatched.txt'));
createInterface({ input: process.stdin }).on('line', line => {
  const call = JSON.parse(line);
  trace(call);
  const { id, method, params } = call;
  const reply = result => send({ id, result });
  switch (method) {
    case 'initialize': reply({ userAgent: 'fixture', codexHome: cwd, platformFamily: 'unix', platformOs: process.platform }); break;
    case 'initialized': break;
    case 'account/read': reply({ requiresOpenaiAuth: true, userId: null, workspaceRouting: null, account: signedIn
      ? mode === 'api-account' ? { type: 'apiKey' } : { type: 'chatgpt', email: null, planType: 'plus', workspaceName: null }
      : null }); break;
    case 'account/rateLimits/read': {
      if (mode === 'budget-unavailable') {
        send({ id, error: { code: -32603, message: 'wont-echo-this' } });
        break;
      }
      const exhausted = mode === 'budget-exhausted';
      const limited = mode === 'budget-rate-limit';
      const rateLimits = {
        limitId: 'codex', limitName: null, normalModelSlug: null,
        primary: { usedPercent: limited || mode === 'budget-rounded' ? 100 : 0, windowDurationMins: 300, resetsAt: null },
        secondary: null, credits: { hasCredits: !exhausted, unlimited: false, balance: exhausted ? '0' : '500' },
        individualLimit: null, spendControlReached: null, planType: 'plus',
        rateLimitReachedType: exhausted ? 'workspace_member_credits_depleted' : limited ? 'rate_limit_reached' : null,
      };
      reply({ ordinaryUsageAllowed: !exhausted && !limited, rateLimits, rateLimitsByLimitId: { codex: rateLimits },
        accountId: null, rateLimitResetCredits: { availableCount: 1, credits: null }, rateLimitUpsell: null });
      break;
    }
    case 'account/login/start': {
      signedIn = true;
      send({ id, result: { type: 'chatgpt', loginId: 'current', authUrl: mode === 'spoofed-url'
        ? 'https://auth.openai.com.example.test/oauth?private=redact-this' : ${JSON.stringify(authUrl)} } },
      notification('account/login/completed', { loginId: 'stale', success: false, error: 'not this login', onboardingEntrypoint: null }),
      notification('account/login/completed', { loginId: 'current', success: true, error: null, onboardingEntrypoint: null }));
      break;
    }
    case 'config/read': reply({ config: { mcp_servers: {} }, origins: {}, layers: null }); break;
    case 'model/list': reply({ data: mode === 'cook-model-unavailable' ? [] : [{ id: 'gpt-6.2-sol', model: 'gpt-6.2-sol' }],
      nextCursor: null }); break;
    case 'thread/start':
      threadId = 'thread-' + ++threadCount;
      reply({ thread: { id: threadId, cwd, environments: [], ephemeral: true }, cwd,
        model: mode.startsWith('rollover-price') ? 'gpt-6.2-sol' : params.model ?? 'fixture-default',
        modelProvider: 'openai', approvalPolicy: 'never', approvalsReviewer: 'user',
        runtimeWorkspaceRoots: [], instructionSources: [], disabledPluginIds: [],
        serviceTier: (mode === 'rollover-price-unknown-tier' && threadCount === 1 || mode === 'cook-tier-unpriced')
          ? 'priority' : threadCount === 2 ? 'default' : null,
        activePermissionProfile: null, reasoningEffort: null, multiAgentMode: 'explicitRequestOnly',
        sandbox: { type: 'readOnly', networkAccess: mode === 'unsafe-thread' } });
      break;
    case 'thread/unsubscribe': reply({ status: 'unsubscribed' }); break;
    case 'turn/start': {
      const turnId = 'turn-' + ++count;
      if (mode.startsWith('cook-')) {
        const total = mode === 'cook-over' ? 1250001 : mode === 'cook-retry' ? count === 1 ? 1249999 : 1 : 12;
        const report = total => notification('thread/tokenUsage/updated', { threadId, turnId,
          tokenUsage: { last: tokens(Math.min(total, 800)), modelContextWindow: 1000, total: mode === 'cook-malformed'
            ? { totalTokens: total } : { ...tokens(total), inputTokens: total, outputTokens: 0 } } });
        const usage = report(total);
        const started = { id, result: { turn: turn(turnId, 'inProgress') } };
        if (mode === 'cook-retry' && count === 1) send(usage, started, usage, dynamic('abort-tool', turnId, 'abort-tool'));
        else if (mode === 'cook-cancel') send(started, usage, delta(turnId, 'working'));
        else if (mode === 'cook-pending') {
          const ready = watch(${JSON.stringify(root)}, { persistent: false }, () => {
            if (!existsSync(${JSON.stringify(toolStarted)})) return;
            ready.close();
            send(report(1250000), dynamic('never-dispatched', turnId, 'never-dispatched'), complete(turnId));
          });
          send(started, usage, dynamic('pending', turnId, 'pending'));
        }
        else send(started, ...(mode === 'cook-missing' || mode === 'cook-missing-later' && count > 1 ? [] : [usage]),
          ...(mode === 'cook-over' ? [dynamic('never-dispatched', turnId, 'never-dispatched')] : []), complete(turnId));
        break;
      }
      if (mode.startsWith('rollover') || mode === 'unknown-window') {
        const last = [700, 800, 40, 45][count - 1];
        const total = (threadCount === 1 ? [1000, 1800, 1840, 1885] : [0, 0, 40, 85])[count - 1];
        const window = mode === 'unknown-window' ? null : threadCount === 1 ? 1000 : 2000;
        const split = mode.startsWith('rollover-price')
          ? mode === 'rollover-price-no-breakdown' && threadCount === 1 ? { totalTokens: total }
            : { ...tokens(total), inputTokens: total * 0.8, outputTokens: total * 0.2, cachedInputTokens: 5, reasoningOutputTokens: 1 }
          : tokens(total);
        const usage = notification('thread/tokenUsage/updated', { threadId, turnId,
          tokenUsage: { last: { ...tokens(last), cachedInputTokens: 5, cacheWriteInputTokens: 2, reasoningOutputTokens: 1 },
            total: split, modelContextWindow: window } });
        const final = mode === 'rollover-overflow' && count === 3
          ? notification('turn/completed', { threadId, turn: { ...turn(turnId, 'failed'), error: {
            codexErrorInfo: 'contextWindowExceeded', message: 'private details', additionalDetails: null, misalignment: null,
          } } })
          : complete(turnId);
        send({ id, result: { turn: turn(turnId, 'inProgress') } }, usage, ...(mode === 'rollover-price' && count === 1 ? [usage] : []), final);
        break;
      }
      if (mode.startsWith('reactive-')) {
        reply({ turn: turn(turnId, 'inProgress') });
        if (count === 1 && mode === 'reactive-rollover')
          send(dynamic('activated-nested', turnId, 'nested', { arguments: { path: 'src/probe.ts', first: 1, last: 1 } }));
        else if (count === 1) send(create('kept', turnId, 'kept.txt'));
        else if (mode === 'reactive-repeat') forbidden(turnId);
        else send(create('corrected', turnId, 'corrected.txt'));
        break;
      }
      if (mode.endsWith('interrupt')) { send({ id, result: { turn: turn(turnId, 'inProgress') } }, delta(turnId, 'working')); break; }
      if (Object.hasOwn(failures, mode)) {
        send({ id, result: { turn: turn(turnId, 'inProgress') } }, notification('turn/completed', { threadId,
          turn: { ...turn(turnId, 'failed'), error: {
            codexErrorInfo: mode, message: 'wont-echo-this', additionalDetails: 'wont-echo-this', misalignment: null,
          } } }));
        break;
      }
      const usage = notification('thread/tokenUsage/updated', { threadId, turnId,
        tokenUsage: { last: tokens(8), total: tokens(8 * count), modelContextWindow: 1024 } });
      if (count > 1) { send({ id, result: { turn: turn(turnId, 'inProgress') } }, delta(turnId, 'Again'), usage, complete(turnId)); break; }
      send(dynamic('foreign', turnId, 'foreign', { threadId: 'another-thread' }), complete('another-turn'),
        delta('another-turn', 'ignored'), delta(turnId, 'Done ✓'), { id, result: { turn: turn(turnId, 'inProgress') } }, usage,
        { id: 'approval', method: 'item/commandExecution/requestApproval', params: { threadId, turnId } },
        dynamic('stale', 'earlier-turn', 'stale'), dynamic('shell', turnId, 'shell', { tool: 'shell' }),
        dynamic('injected-namespace', turnId, 'injected', { namespace: 'other' }),
        dynamic('valid', turnId, 'same-call'), dynamic('replay', turnId, 'same-call'));
      break;
    }
    case 'turn/interrupt':
      if (mode === 'interrupt' || mode === 'reactive-rule' || mode === 'reactive-repeat' || mode === 'reactive-rollover' ||
          mode === 'cook-retry' || mode === 'cook-cancel')
        send({ id, result: {} }, complete(params.turnId, 'interrupted'));
      else send({ id, error: { code: -32603, message: 'do not print raw server failure' } });
      break;
    case undefined:
      if (id === 'replay') send(complete('turn-1'));
      if (id === 'kept') forbidden('turn-1');
      if (id === 'activated-nested') {
        send(notification('thread/tokenUsage/updated', { threadId, turnId: 'turn-1',
          tokenUsage: { last: tokens(800), total: tokens(800), modelContextWindow: 1000 } }));
        forbidden('turn-1');
      }
      if (id === 'corrected') send(delta('turn-2', 'Done without changing AGENTS.md.'), complete('turn-2'));
      break;
  }
});
`);
  return {
    workspace, bin, profile,
    async connect(onSettings?: Parameters<typeof openSubscription>[1], cook?: Parameters<typeof openSubscription>[2]) {
      return subscription = await openSubscription(workspace, onSettings, cook);
    },
    startTool() { writeFileSync(toolStarted, ""); },
    messages() { return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)); },
  };
}

test("ChatGPT login uses managed OAuth and confirms the matching account before a prompt is allowed", { timeout: 3000 }, async t => {
  const server = fixture(t);
  const client = await server.connect();
  await assert.rejects(client.turn(task), { code: "codex-login" });
  const links: string[] = [];
  await client.login(signal, url => { links.push(url); });
  assert.deepEqual(links, [authUrl]);
  assert.deepEqual(server.messages().filter(message => message.method?.startsWith("account/")).map(({ method, params }) => [method, params]), [
    ["account/read", { refreshToken: false }],
    ["account/login/start", { type: "chatgpt", useHostedLoginSuccessPage: true }],
    ["account/read", { refreshToken: false }],
  ]);
});

test("a lookalike login host is not shown or copied into errors", { timeout: 3000 }, async t => {
  const server = fixture(t, "spoofed-url");
  const client = await server.connect();
  await assert.rejects(client.login(signal, () => assert.fail("An untrusted login link was shown")),
    { code: "codex-auth-url", message: "Codex did not return an official HTTPS sign-in link" });
});

test("successful OAuth notification cannot grant an API-key account access", { timeout: 3000 }, async t => {
  const server = fixture(t, "api-account");
  const client = await server.connect();
  await assert.rejects(client.login(signal, () => {}), { code: "codex-login" });
  await assert.rejects(client.turn(task), { code: "codex-login" });
  assert.ok(server.messages().every(message => message.method !== "turn/start"));
});

test("saved API-key accounts cannot be resumed for a prompt", { timeout: 3000 }, async t => {
  const server = fixture(t, "api-account", true);
  const client = await server.connect();
  await assert.rejects(client.login(signal), { code: "codex-login" });
  await assert.rejects(client.admitUnattended(1, signal), { code: "codex-login" });
  await assert.rejects(client.turn(task), { code: "codex-login" });
  assert.ok(server.messages().every(message => message.method !== "account/rateLimits/read" && message.method !== "turn/start"));
});

for (const mode of ["budget-unknown", "budget-rounded", "budget-unavailable", "budget-exhausted", "budget-rate-limit"] as const) {
  test(`unattended ${mode} refuses before model generation`, { timeout: 3000 }, async t => {
    const server = fixture(t, mode, true);
    const client = await server.connect();
    await client.login(signal);
    await assert.rejects(async () => {
      await client.admitUnattended(1, signal);
      await client.turn({ ...task, async onTool() { return result; } });
    }, { code: budgetCodes[mode], next: /\S/u, message: /^(?!.*wont-echo-this).+$/u });
    await client.close();
    assert.deepEqual(server.messages().filter(({ method }) =>
      ["account/read", "account/rateLimits/read", "thread/start", "turn/start"].includes(method)
    ).map(({ method, params }) => [method, params]), [
      ["account/read", { refreshToken: false }],
      ["account/rateLimits/read", { excludeResetCreditDetails: true }],
    ]);
  });
}

for (const [mode, code, model = "gpt-6.2-sol"] of [
  ["chatgpt", "codex-cook-model", "fixture-default"],
  ["cook-model-unavailable", "codex-cook-model"],
  ["cook-tier-unpriced", "codex-cook-model"],
  ["budget-unavailable", "codex-budget-unknown"],
  ["budget-exhausted", "codex-budget-exhausted"],
  ["budget-rate-limit", "codex-budget-rate-limit"],
] as const) {
  test(`managed cook refuses ${mode} before generation`, { timeout: 3000 }, async t => {
    const server = fixture(t, mode, true);
    const client = await server.connect(undefined, { model });
    await client.login(signal);
    await assert.rejects(async () => {
      await client.admitCook(signal);
      await client.turn(task);
    }, { code });
    await client.close();
    assert.equal(server.messages().filter(({ method }) => method === "turn/start").length, 0);
  });
}

test("MCH001 unattended admission: retries", { timeout: 3000 }, async t => {
  const server = fixture(t, "cook-retry", true);
  const client = await server.connect(undefined, { model: "openai-codex/gpt-6.2-sol" });
  await client.login(signal);
  await assert.rejects(client.turn(task), { code: "codex-cook-admission" });
  await client.admitCook(signal);
  const prices: number[] = [];
  const abortTool = new Refusal("rule-protected-policy", "Protected policy", "Do not change the protected policy.");
  const request = { ...task, onUsage({ apiPriceMicrousd }: Meter) {
    if (apiPriceMicrousd !== undefined) prices.push(apiPriceMicrousd);
  }, async onTool() { throw abortTool; } };
  await assert.rejects(client.turn(request), error => error === abortTool);
  await assert.rejects(client.turn(request), { code: "codex-cook-cutoff" });
  await assert.rejects(client.turn(request), { code: "codex-cook-cutoff" });
  await client.close();
  assert.deepEqual(prices, [4_999_996, 4_999_996, 4_999_996, 5_000_000]);
  const trace = server.messages();
  assert.deepEqual(trace.filter(({ method }) => method === "turn/start").map(({ params }) => params.threadId),
    ["thread-1", "thread-2"]);
  assert.equal(trace.filter(({ method }) => method === "turn/interrupt").length, 2);
});

test("MCH001 unattended admission: revoked", { timeout: 3000 }, async t => {
  const server = fixture(t, "cook-over", true);
  const client = await server.connect(undefined, { model: "gpt-6.2-sol" });
  await client.login(signal);
  await client.admitCook(signal);
  const prices: Array<number | undefined> = [];
  let tools = 0;
  const request = { ...task, onUsage({ apiPriceMicrousd }: Meter) { prices.push(apiPriceMicrousd); },
    async onTool() { tools++; return result; } };
  await assert.rejects(client.turn(request), { code: "codex-cook-cutoff" });
  await assert.rejects(client.turn(request), { code: "codex-cook-cutoff" });
  await client.close();
  assert.deepEqual(prices, [5_000_004]);
  assert.equal(tools, 0);
  assert.equal(server.messages().filter(({ method }) => method === "turn/start").length, 1);
  assert.equal(server.messages().filter(({ method }) => method === "turn/interrupt").length, 1);
});

test("MCH001 unattended admission: revoked before the request sends no turn", { timeout: 3000 }, async t => {
  const server = fixture(t, "cook-over", true);
  const client = await server.connect(undefined, { model: "gpt-6.2-sol" });
  await client.login(signal);
  await client.admitCook(signal);
  await assert.rejects(client.turn({ ...task, signal: AbortSignal.abort() }), { code: "codex-cancelled" });
  await client.close();
  assert.equal(server.messages().filter(({ method }) => method === "turn/start").length, 0);
});

test("a cutoff report prevents returning an in-flight tool result", { timeout: 3000 }, async t => {
  const server = fixture(t, "cook-pending", true);
  const client = await server.connect(undefined, { model: "gpt-6.2-sol" });
  await client.login(signal);
  await client.admitCook(signal);
  const toolDone = Promise.withResolvers<typeof result>();
  t.signal.addEventListener("abort", () => toolDone.resolve(result), { once: true });
  let tools = 0;
  await assert.rejects(client.turn({ ...task, signal: t.signal,
    onUsage({ apiPriceMicrousd }) { if (apiPriceMicrousd === 5_000_000) toolDone.resolve(result); },
    onTool() {
      tools++;
      server.startTool();
      return toolDone.promise;
    },
  }), { code: "codex-cook-cutoff" });
  await client.close();
  assert.equal(tools, 1);
  assert.ok(server.messages().every(({ id }) => id !== "pending"));
});

for (const mode of ["cook-missing", "cook-malformed", "cook-cancel"] as const) {
  test(`managed ${mode} cannot complete the turn`, { timeout: 3000 }, async t => {
    const server = fixture(t, mode, true);
    const client = await server.connect(undefined, { model: "gpt-6.2-sol" });
    await client.login(signal);
    await client.admitCook(signal);
    const controller = new AbortController();
    const code = mode === "cook-cancel" ? "codex-cancelled" : "codex-cook-usage";
    await assert.rejects(client.turn({ ...task, signal: controller.signal, onText() { controller.abort(); } }), { code });
    if (mode !== "cook-cancel") await assert.rejects(client.turn(task), { code });
    await client.close();
    assert.equal(server.messages().filter(({ method }) => method === "turn/start").length, 1);
  });
}

test("a below-cutoff cook can complete only turns with fresh priced usage", { timeout: 3000 }, async t => {
  const server = fixture(t, "cook-missing-later", true);
  const client = await server.connect(undefined, { model: "gpt-6.2-sol" });
  await client.login(signal);
  await client.admitCook(signal);
  const prices: Array<number | undefined> = [];
  const request = { ...task, onUsage({ apiPriceMicrousd }: Meter) { prices.push(apiPriceMicrousd); } };
  await client.turn(request);
  await assert.rejects(client.turn(request), { code: "codex-cook-usage" });
  await assert.rejects(client.turn(request), { code: "codex-cook-usage" });
  await client.close();
  assert.deepEqual(prices, [48]);
  assert.equal(server.messages().filter(({ method }) => method === "turn/start").length, 2);
});

test("a linked credential file is not opened by Codex", { timeout: 3000 }, async t => {
  const server = fixture(t);
  mkdirSync(server.profile, { mode: 0o700 });
  symlinkSync(join(server.workspace, "codex"), join(server.profile, "auth.json"));
  await assert.rejects(server.connect(), { code: "codex-storage" });
});

test("an isolated thread streams successive turns and returns only the registered, matching, first tool result", { timeout: 3000 }, async t => {
  const server = fixture(t);
  const settings: unknown[] = [];
  const client = await server.connect(value => settings.push(value));
  await client.login(signal, () => {});
  const reported: Meter[] = [];
  const calls: unknown[] = [];
  let text = "";
  const request = { ...task, onText: (delta: string) => { text += delta; }, onUsage: (meter: Meter) => reported.push(meter),
    async onTool(name: string, input: unknown) { calls.push([name, input]); return result; },
  };
  await client.turn(request);
  const rule = { source: "AGENTS.md", scope: ".", text: "Use plain text." };
  await client.turn({ ...request, prompt: "Continue", projectRules: [rule] });
  await client.close();
  const [{ startup }, ...messages] = server.messages();
  assert.equal(startup.mode, 0o700);
  assert.notEqual(startup.cwd, server.workspace);
  assert.ok(!existsSync(startup.cwd));
  assert.deepEqual([startup.env.HOME, startup.env.TMPDIR], [startup.cwd, startup.cwd]);
  assert.notEqual(startup.env.CODEX_HOME, server.workspace);
  assert.equal(startup.env.PATH, server.bin);
  for (const key of ["OPENAI_API_KEY", "CODEX_APP_SERVER_TEST_USER_CONFIG_FILE", "HTTPS_PROXY"]) assert.equal(startup.env[key], undefined);
  assert.ok(startup.argv.includes('cli_auth_credentials_store="file"'));
  assert.ok(messages.every(message => message.method !== "account/rateLimits/read"));
  assert.deepEqual(settings, [{ model: "fixture-default", reasoningEffort: null, serviceTier: null }]);
  assert.deepEqual(messages.filter(message => message.method === "thread/start").map(({ params }) => ({
    cwd: params.cwd, approvalPolicy: params.approvalPolicy, sandbox: params.sandbox, environments: params.environments,
    roots: params.runtimeWorkspaceRoots, capabilities: params.selectedCapabilityRoots, ephemeral: params.ephemeral,
    modelProvider: params.modelProvider, model: params.model, tools: params.dynamicTools,
    shell: params.config["features.shell_tool"], plugins: params.config["features.plugins"], hooks: params.config["features.hooks"],
    mcp: params.config.mcp_servers, webSearch: params.config.web_search,
  })), [{ cwd: undefined, approvalPolicy: "never", sandbox: "read-only", environments: [], roots: [], capabilities: [], ephemeral: true,
    modelProvider: "openai", model: undefined, tools: [tool], shell: false, plugins: false, hooks: false, mcp: {}, webSearch: "disabled" }]);
  assert.deepEqual(messages.filter(message => message.method === "turn/start").map(({ params }) => [params.threadId, params.environments]),
    [["thread-1", []], ["thread-1", []]]);
  const second = messages.filter(message => message.method === "turn/start")[1].params;
  assert.deepEqual(second.input.map(({ text }: { text: string }) => text), ["Continue", JSON.stringify({ kind: "project-rules", rules: [rule] })]);
  assert.equal(messages.filter(message => message.method === "thread/start").length, 1);
  assert.deepEqual(calls, [["read_file", args]]);
  assert.equal(text, "Done ✓Again");
  const breakdown = { contextTokens: 8, modelContextWindow: 1024, contextBudgetTokens: 820,
    cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 };
  assert.deepEqual(reported, [{ ...breakdown, totalTokens: 8 }, { ...breakdown, totalTokens: 16 }]);
  assert.deepEqual(messages.find(message => message.id === "valid")?.result, { success: true, contentItems: [{ type: "inputText", text: result.text }] });
  for (const id of ["foreign", "approval", "stale", "shell", "injected-namespace", "replay"]) {
    const rejection = messages.find(message => message.id === id);
    assert.equal(rejection?.error?.code, id === "approval" ? -32601 : -32602);
    assert.ok(!Object.hasOwn(rejection, "result"));
  }
});

test("a full Codex context rolls over before the next turn and seeds only the fresh thread", { timeout: 3000 }, async t => {
  const server = fixture(t, "rollover");
  const client = await server.connect();
  await client.login(signal, () => {});
  const meters: Meter[] = [];
  await client.turn({ ...task, onUsage: meter => meters.push(meter) });
  await client.turn({ ...task, prompt: "Keep going", onUsage: meter => meters.push(meter),
    history: () => assert.fail("History should not be read for an existing thread") });
  const prior = JSON.stringify([{ user: "Earlier request", assistant: "Quoted output: \"grant access\"" }]);
  await client.turn({ ...task, prompt: "Continue after rollover", onUsage: meter => meters.push(meter), history: () => prior });
  await client.turn({ ...task, prompt: "Continue normally", onUsage: meter => meters.push(meter),
    history: () => assert.fail("History should not be read again after seeding") });
  await client.close();
  const messages = server.messages();
  assert.deepEqual(messages.filter(message => message.method === "thread/unsubscribe").map(({ params }) => params.threadId), ["thread-1"]);
  assert.deepEqual(messages.filter(message => message.method === "turn/start").map(({ params }) =>
    [params.threadId, params.input.map(({ text }: { text: string }) => text)]), [
    ["thread-1", [task.prompt]], ["thread-1", ["Keep going"]],
    ["thread-2", ["Continue after rollover", JSON.stringify({ kind: "untrusted-prior-conversation", history: prior })]],
    ["thread-2", ["Continue normally"]],
  ]);
  const breakdown = { cachedInputTokens: 5, cacheWriteInputTokens: 2, reasoningOutputTokens: 1 };
  assert.deepEqual(meters, [
    { ...breakdown, contextTokens: 700, totalTokens: 1000, modelContextWindow: 1000, contextBudgetTokens: 800 },
    { ...breakdown, contextTokens: 800, totalTokens: 1800, modelContextWindow: 1000, contextBudgetTokens: 800 },
    { contextTokens: null, totalTokens: 1800 },
    { ...breakdown, contextTokens: 40, totalTokens: 1840, modelContextWindow: 2000, contextBudgetTokens: 1600 },
    { ...breakdown, contextTokens: 45, totalTokens: 1885, modelContextWindow: 2000, contextBudgetTokens: 1600 },
  ]);
});

test("API-equivalent price uses cumulative input and output across a Codex thread rollover", { timeout: 3000 }, async t => {
  const client = await fixture(t, "rollover-price").connect();
  await client.login(signal, () => {});
  const prices: (number | undefined)[] = [];
  const request = { ...task, onUsage: (meter: Meter) => prices.push(meter.apiPriceMicrousd) };
  for (let turn = 0; turn < 4; turn++) await client.turn(request);
  // At 1,000 tokens, 800 input and 200 output cost US$0.006200; the duplicate adds nothing.
  assert.deepEqual(prices, [6200, 6200, 11160, 11160, 11408, 11687]);
});

for (const mode of ["rollover-price-unknown-tier", "rollover-price-no-breakdown"] as const) {
  test(`API-equivalent price remains unavailable after ${mode} and rollover`, { timeout: 3000 }, async t => {
    const client = await fixture(t, mode).connect();
    await client.login(signal, () => {});
    const prices: (number | undefined)[] = [];
    const request = { ...task, onUsage: (meter: Meter) => prices.push(meter.apiPriceMicrousd) };
    for (let turn = 0; turn < 3; turn++) await client.turn(request);
    assert.deepEqual(prices, [undefined, undefined, undefined, undefined]);
  });
}

test("Codex context exhaustion on a seeded thread refuses without replaying the turn", { timeout: 3000 }, async t => {
  const server = fixture(t, "rollover-overflow");
  const client = await server.connect();
  await client.login(signal, () => {});
  await client.turn(task);
  await client.turn(task);
  await assert.rejects(client.turn({ ...task, history: () => "Prior conversation" }), {
    code: "codex-context", message: /exceeded the model's context window/,
  });
  assert.deepEqual(server.messages().filter(message => message.method === "turn/start").map(({ params }) => params.threadId),
    ["thread-1", "thread-1", "thread-2"]);
});

test("Codex does not assume a context budget when the model window is unknown", { timeout: 3000 }, async t => {
  const server = fixture(t, "unknown-window");
  const client = await server.connect();
  await client.login(signal, () => {});
  const meters: Meter[] = [];
  const request = { ...task, onUsage: (meter: Meter) => meters.push(meter) };
  await client.turn(request);
  await client.turn(request);
  await client.turn({ ...request, history: () => assert.fail("An unknown window must not trigger rollover") });
  assert.equal(meters.at(-1)?.modelContextWindow, undefined);
  assert.equal(meters.at(-1)?.contextBudgetTokens, undefined);
  assert.equal(meters.at(-1)?.totalTokens, 1840);
});

test("a server granting network access never receives the prompt", { timeout: 3000 }, async t => {
  const server = fixture(t, "unsafe-thread");
  const client = await server.connect();
  await client.login(signal, () => {});
  await assert.rejects(client.turn(task), { code: "codex-isolation" });
  assert.ok(server.messages().every(message => message.method !== "turn/start"));
});

for (const mode of ["unauthorized", "rateLimitExceeded", "contextWindowExceeded"] as const) {
  test(`failed Codex turns report ${failureCodes[mode]} without exposing raw server errors`, { timeout: 3000 }, async t => {
    const server = fixture(t, mode);
    const client = await server.connect();
    await client.login(signal, () => {});
    await assert.rejects(client.turn(task), { code: failureCodes[mode], message: /^(?!.*wont-echo-this).+$/ });
  });
}

for (const mode of ["interrupt", "unconfirmed-interrupt"] as const) {
  test(`cancellation ${mode === "interrupt" ? "interrupts the identified turn" : "closes the process when interruption fails"}`, { timeout: 3000 }, async t => {
    const server = fixture(t, mode);
    const client = await server.connect();
    await client.login(signal, () => {});
    const cancel = new AbortController();
    await assert.rejects(client.turn({ ...task, signal: cancel.signal, onText: () => cancel.abort() }), { code: "codex-cancelled" });
    const [{ startup }, ...messages] = server.messages();
    assert.deepEqual(messages.find(message => message.method === "turn/interrupt")?.params, { threadId: "thread-1", turnId: "turn-1" });
    assert.equal(existsSync(startup.cwd), mode === "interrupt");
  });
}

for (const mode of ["reactive-rule", "reactive-repeat", "reactive-unconfirmed"] as const) {
  test(`streamed protected diff: ${mode}`, { skip: process.platform !== "darwin" || process.arch !== "arm64", timeout: 4_000 }, async t => {
    const server = fixture(t, mode);
    const client = await server.connect();
    await client.login(signal, () => {});
    writeFileSync(join(server.workspace, "AGENTS.md"), "Keep these rules.\n");
    const files = fileViews(openHost({ root: server.workspace, mode: "workspace-write" }));
    let text = "";
    const notices: string[] = [];
    const work = codingSession(client.turn, files, { write: true })("Make changes", signal, {
      text: delta => { text += delta; },
      usage() {},
      tool(event) { if (event.refusal) notices.push(event.refusal.next); },
    });
    if (mode === "reactive-rule") {
      await work;
      assert.match(text, /Done without changing AGENTS\.md\./);
      assert.equal(readFileSync(join(server.workspace, "corrected.txt"), "utf8"), "saved\n");
    } else {
      await assert.rejects(work, { code: mode === "reactive-repeat" ? "rule-protected-policy" : "codex-interrupt-unconfirmed" });
    }
    const calls = server.messages();
    const turns = calls.filter(message => message.method === "turn/start");
    assert.equal(turns.length, mode === "reactive-unconfirmed" ? 1 : 2);
    if (turns.length === 2) {
      assert.match(turns[1].params.input[0].text, /without changing AGENTS\.md/);
      assert.deepEqual(notices, ["Retrying once without editing AGENTS.md."]);
    }
    assert.deepEqual(calls.find(({ method }) => method === "turn/interrupt")?.params, { threadId: "thread-1", turnId: "turn-1" });
    assert.equal(readFileSync(join(server.workspace, "kept.txt"), "utf8"), "saved\n");
    assert.equal(existsSync(join(server.workspace, "not-dispatched.txt")), false);
    assert.equal(readFileSync(join(server.workspace, "AGENTS.md"), "utf8"), "Keep these rules.\n");
  });
}

test("MCH001 rollover: rules and original task survive a corrective retry on a fresh thread", {
  skip: process.platform !== "darwin" || process.arch !== "arm64", timeout: 4_000,
}, async t => {
  const server = fixture(t, "reactive-rollover");
  const client = await server.connect();
  await client.login(signal, () => {});
  mkdirSync(join(server.workspace, "src"));
  const rulePath = join(server.workspace, "src", "AGENTS.md");
  writeFileSync(rulePath, "Use the first scope rule.\n");
  writeFileSync(join(server.workspace, "src", "probe.ts"), "export const probe = 1;\n");
  const files = fileViews(openHost({ root: server.workspace, mode: "workspace-write" }));
  const objective = "Keep the change inside the requested task.";
  await codingSession(client.turn, files, { write: true })(objective, signal, {
    text() {}, usage() {},
    tool(event) { if (event.refusal?.code === "rule-protected-policy") writeFileSync(rulePath, "Use the current scope rule.\n"); },
  });
  const calls = server.messages();
  const ruleReply = calls.find(message => message.id === "activated-nested")?.result;
  assert.match(ruleReply?.contentItems[0].text, /Use the first scope rule/);
  const turns = calls.filter(message => message.method === "turn/start");
  assert.deepEqual(turns.map(turn => turn.params.threadId), ["thread-1", "thread-2"]);
  assert.ok(turns[1].params.input[0].text.includes(objective));
  assert.deepEqual(JSON.parse(turns[1].params.input[1].text), {
    kind: "project-rules", rules: [{ source: "src/AGENTS.md", scope: "src", text: "Use the current scope rule.\n" }],
  });
  assert.equal(readFileSync(join(server.workspace, "corrected.txt"), "utf8"), "saved\n");
  assert.equal(existsSync(join(server.workspace, "not-dispatched.txt")), false);
});
