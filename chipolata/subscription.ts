import { execFile, spawn } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { OperationFailure, Refusal } from "./refusal.ts";
import type { Meter, Provider } from "./turn.ts";

export type Subscription = {
  login(signal: AbortSignal, showUrl?: (url: string) => void | Promise<void>): Promise<void>;
  admitUnattended(maxTokens: number, signal: AbortSignal): Promise<void>;
  admitCook(signal: AbortSignal): Promise<void>;
  turn: Provider;
  readonly signedIn: boolean;
  steer(text: string, accepted: () => void): Promise<void>;
  close(): Promise<void>;
};

const version = "0.172.0";
const rpcMs = 5_000;
const lineLimit = 1024 * 1024;
const historyLimit = 64 * 1024;
export const cookCutoffMicrousd = 5_000_000;
const pricedModel = "gpt-6.2-sol";
const authHosts = { "auth.openai.com": true, "chatgpt.com": true };
const install = `Put the official Codex CLI ${version} on the launch PATH, outside the workspace.`;
const reconnect = "Use /auth to start a new ChatGPT connection.";
const stopped = () => new Refusal("codex-closed", "The Codex connection closed", reconnect);
const protocol = () => new Refusal("codex-protocol", "Codex returned an invalid app-server message", reconnect);
const unsafe = () => new Refusal("codex-isolation", "Codex did not start an isolated thread", "Review the local Codex installation and configuration before retrying.");
const cancelled = () => new Refusal("codex-cancelled", "Codex request cancelled", "Review any completed edits before retrying.");
const timingOut = (reason: string) => new OperationFailure("codex-timeout", reason, "Review any saved edits before sending a follow-up.");
const unpricedCook = () => new Refusal("codex-cook-model", "The approved cook model or its standard rate is unavailable",
  "Check the model and standard service tier available through the ChatGPT subscription.");
const unmeteredCook = () => new Refusal("codex-cook-usage", "Codex did not report usable priced usage for the cook",
  "Review completed edits and check the Codex usage report before starting another cook.");

// Keep these app-server overrides aligned with the pinned CLI's temporary_structured_request.rs.
const isolatedConfig = {
  ...Object.fromEntries([
    "apps", "code_mode", "code_mode_only", "context_management", "current_time_reminder", "deferred_executor", "enable_fanout",
    "goals", "hooks", "image_generation", "memories", "multi_agent", "multi_agent_v2", "plugins", "request_permissions_tool",
    "shell_snapshot", "shell_tool", "standalone_web_search", "token_budget", "tool_suggest", "unified_exec", "view_image",
  ].map(feature => [`features.${feature}`, false])),
  "cloud.skills.enabled": false,
  "skills.include_instructions": false,
  "tools.experimental_request_user_input.enabled": false,
  "tools.update_plan.enabled": false,
  mcp_servers: {},
  web_search: "disabled",
};

type Data = Record<string, unknown>;
type Id = string | number;
type Event = { id: Id | undefined; method: string; params: Data; bytes: number };
const rpcId = (value: unknown): value is Id => identifier(value) || typeof value === "number" && Number.isSafeInteger(value);
const record = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Data : undefined;
const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
const tokenCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;

function within(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

const profileName = ".chipolata-codex";
const homeDirectory = () => process.env.HOME || homedir();

export function hasSavedSubscription() {
  return existsSync(join(homeDirectory(), profileName, "auth.json"));
}

function privateProfile(workspace: string) {
  const profile = join(realpathSync(homeDirectory()), profileName);
  if (within(workspace, profile) || within(profile, workspace))
    throw new Refusal("codex-isolation", "This workspace overlaps the Chipolata sign-in profile", "Open a project folder instead of your home or the sign-in folder.");
  mkdirSync(profile, { mode: 0o700, recursive: true });
  const { uid } = userInfo();
  const insecure = () => new Refusal("codex-storage", "The Chipolata sign-in profile is not private",
    "Use a folder owned by your user at ~/.chipolata-codex (mode 700) and a regular auth.json file (mode 600).");
  const directory = lstatSync(profile);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077)) throw insecure();
  const auth = lstatSync(join(profile, "auth.json"), { throwIfNoEntry: false });
  if (auth && (!auth.isFile() || auth.nlink !== 1 || auth.uid !== uid || (auth.mode & 0o077))) throw insecure();
  return profile;
}

function launchPath(workspace: string) {
  const paths = new Set<string>();
  let executable: string | undefined;
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(entry) || within(workspace, resolve(entry))) continue;
    try {
      const directory = realpathSync(entry);
      if (within(workspace, directory) || !statSync(directory).isDirectory()) continue;
      paths.add(directory);
      if (executable) continue;
      const candidate = realpathSync(join(directory, "codex"));
      if (within(workspace, candidate) || !statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      executable = candidate;
    } catch { /* Ignore missing PATH entries and non-executable candidates. */ }
  }
  if (!executable) throw new Refusal("codex-install", "No trusted Codex executable was found", install);
  return { executable, PATH: [...paths].join(delimiter) };
}

function authUrl(value: unknown) {
  if (typeof value === "string" && value.length <= 4096 && !/[\x00-\x20\x7f-\x9f]/.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && Object.hasOwn(authHosts, url.hostname) && !url.port && !url.username && !url.password)
        return url.href;
    } catch { /* Do not echo an untrusted authorisation URL. */ }
  }
  throw new Refusal("codex-auth-url", "Codex did not return an official HTTPS sign-in link", reconnect);
}

function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const result = Promise.withResolvers<T>();
  const abort = () => result.reject(signal.reason);
  const done = () => signal.removeEventListener("abort", abort);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  void promise.then(value => { done(); result.resolve(value); }, error => { done(); result.reject(error); });
  return result.promise;
}

function mailbox() {
  const queue: Event[] = [];
  let bytes = 0;
  let ready = Promise.withResolvers<void>();
  return {
    push(event: Event) {
      bytes += event.bytes;
      if (bytes > 2 * lineLimit || queue.length === 64) throw protocol();
      queue.push(event);
      ready.resolve();
    },
    async next(signal: AbortSignal) {
      signal.throwIfAborted();
      if (!queue.length) await until(ready.promise, signal);
      signal.throwIfAborted();
      const event = queue.shift()!;
      bytes -= event.bytes;
      if (!queue.length) ready = Promise.withResolvers<void>();
      return event;
    },
    discard(rejectCall: (id: Id) => void) {
      for (const { id } of queue) if (id !== undefined) rejectCall(id);
    },
  };
}

export async function openSubscription(workspace: string, onSettings?: (settings: {
  model: string; reasoningEffort: string | null; serviceTier: string | null;
}) => void, cook?: { model: string }): Promise<Subscription> {
  const cookModel = cook?.model.replace(/^openai-codex\//u, "");
  let directory: string;
  let profile: string;
  let executable: string;
  let PATH: string;
  try {
    const root = realpathSync(workspace);
    const temp = realpathSync(tmpdir());
    if (within(root, temp)) throw unsafe();
    ({ executable, PATH } = launchPath(root));
    profile = privateProfile(root);
    directory = mkdtempSync(join(temp, "chipolata-codex-"));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal("codex-isolation", "Could not prepare the private Codex directories", "Review the home and temporary directories before retrying.");
  }

  const env: NodeJS.ProcessEnv = { PATH, HOME: directory, CODEX_HOME: profile, TMPDIR: directory, NODE_ENV: "production" };
  const options = { cwd: directory, env };
  const removeHome = () => rmSync(directory, { recursive: true, force: true });
  const child = await (async () => {
    try {
      chmodSync(directory, 0o700);
      const { stdout } = await promisify(execFile)(executable, ["--version"], {
        ...options, timeout: rpcMs, maxBuffer: 2048, killSignal: "SIGKILL",
      });
      if (stdout.trim() !== `codex-cli ${version}`) throw new Error();
      return spawn(executable, ["app-server", "--listen", "stdio://", "-c", 'cli_auth_credentials_store="file"', "-c", 'forced_login_method="chatgpt"'], {
        ...options, stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      removeHome();
      throw new Refusal("codex-install", `Could not launch Codex CLI ${version}`, install);
    }
  })();

  const ended = new AbortController();
  const exited = Promise.withResolvers<void>();
  child.once("close", exited.resolve);
  const pending = new Map<number, PromiseWithResolvers<Data>>();
  let nextId = 0;
  let stopTask: Promise<void> | undefined;
  let receive: ((event: Event) => boolean) | undefined;
  let authenticated = false;
  let busy = false;
  let totalTokens = 0;
  let apiPriceMicrousd: number | null | undefined;
  let cookAdmitted = false;
  let cookFailure: Refusal | undefined;
  let steerTarget: { threadId: string; expectedTurnId: string } | undefined;
  let steering: Promise<void> | undefined;
  let thread: {
    id: string;
    instructions: string;
    tools: Parameters<Provider>[0]["tools"];
    fresh: boolean;
    replace: boolean;
    totalTokens: number;
    standardPricing: boolean;
    inputTokens: number;
    outputTokens: number;
  } | undefined;

  function updateUsage(params: Data) {
    const tokens = record(params.tokenUsage);
    const last = record(tokens?.last);
    const contextTokens = last?.totalTokens;
    const total = record(tokens?.total);
    const threadTotal = total?.totalTokens;
    const modelContextWindow = tokens?.modelContextWindow ?? undefined;
    const cachedInputTokens = last?.cachedInputTokens;
    const cacheWriteInputTokens = last?.cacheWriteInputTokens;
    const reasoningOutputTokens = last?.reasoningOutputTokens;
    if (!thread || !tokenCount(contextTokens) || !tokenCount(threadTotal) || threadTotal < thread.totalTokens ||
        modelContextWindow !== undefined && (!tokenCount(modelContextWindow) || modelContextWindow === 0) ||
        cachedInputTokens !== undefined && !tokenCount(cachedInputTokens) ||
        cacheWriteInputTokens !== undefined && !tokenCount(cacheWriteInputTokens) ||
        reasoningOutputTokens !== undefined && !tokenCount(reasoningOutputTokens)) throw protocol();
    const cumulative = totalTokens + (threadTotal - thread.totalTokens);
    if (!tokenCount(cumulative)) throw protocol();
    totalTokens = cumulative;
    thread.totalTokens = threadTotal;
    if (apiPriceMicrousd !== null) {
      const input = total?.inputTokens, output = total?.outputTokens;
      if (thread.standardPricing && tokenCount(input) && tokenCount(output) && input + output === threadTotal &&
          input >= thread.inputTokens && output >= thread.outputTokens) {
        // https://developers.openai.com/api/docs/pricing: Standard long-context USD per million,
        // or microdollars per token. Treat all input as uncached.
        const price = (apiPriceMicrousd ?? 0) + 4 * (input - thread.inputTokens) + 15 * (output - thread.outputTokens);
        apiPriceMicrousd = tokenCount(price) ? price : null;
        thread.inputTokens = input;
        thread.outputTokens = output;
      } else {
        apiPriceMicrousd = null;
      }
    }
    // Reserve one fifth for work before the next provider usage report.
    const contextBudgetTokens = modelContextWindow === undefined ? undefined : modelContextWindow - Math.floor(modelContextWindow / 5);
    thread.replace = contextBudgetTokens !== undefined && contextTokens >= contextBudgetTokens;
    return {
      contextTokens, totalTokens,
      ...(apiPriceMicrousd != null ? { apiPriceMicrousd } : {}),
      ...(modelContextWindow !== undefined ? { modelContextWindow, contextBudgetTokens } : {}),
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
      ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    };
  }

  function stop(reason: Error = stopped()): Promise<void> {
    if (stopTask) return stopTask;
    ended.abort(reason);
    child.stdin.end();
    const terminate = setTimeout(() => child.kill("SIGTERM"), 500);
    const kill = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stdin.destroy();
    }, 1500);
    stopTask = exited.promise.then(() => {
      clearTimeout(terminate);
      clearTimeout(kill);
      removeHome();
    });
    void stopTask.catch(() => {});
    return stopTask;
  }

  function send(message: Data) {
    ended.signal.throwIfAborted();
    const line = JSON.stringify(message);
    if (Buffer.byteLength(line) > lineLimit) throw protocol();
    if (!child.stdin.write(`${line}\n`) && child.stdin.writableLength > 2 * lineLimit) throw protocol();
  }

  async function request(method: string, params: Data, timeout = rpcMs) {
    const id = ++nextId;
    const reply = Promise.withResolvers<Data>();
    pending.set(id, reply);
    const clock = AbortSignal.timeout(timeout);
    try {
      send({ id, method, params });
      return await until(reply.promise, AbortSignal.any([clock, ended.signal]));
    } catch (error) {
      if (error !== clock.reason) throw error;
      const failure = timingOut(`Codex did not respond to ${method} in time.`);
      void stop(failure);
      throw failure;
    } finally {
      pending.delete(id);
    }
  }

  function reject(id: Id, code: number, message: string) {
    send({ id, error: { code, message } });
  }

  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function dispatch(frame: Buffer) {
    const msg = record(JSON.parse(utf8.decode(frame)));
    if (!msg || ("jsonrpc" in msg && msg.jsonrpc !== "2.0")) throw protocol();
    if ("method" in msg) {
      if (!identifier(msg.method) || "result" in msg || "error" in msg) throw protocol();
      const id = msg.id;
      if (id !== undefined && !rpcId(id)) throw protocol();
      const params = record(msg.params);
      if (id !== undefined && msg.method !== "item/tool/call") reject(id, -32601, "Method not supported");
      else if ((!params || !receive?.({ id, method: msg.method, params, bytes: frame.length })) && id !== undefined)
        reject(id, -32602, "Tool call is not part of the active turn");
      return;
    }
    if (typeof msg.id !== "number" || ("error" in msg) === ("result" in msg)) throw protocol();
    const response = pending.get(msg.id);
    if (!response) throw protocol();
    pending.delete(msg.id);
    if ("error" in msg) {
      const error = record(msg.error);
      if (typeof error?.code !== "number" || typeof error.message !== "string") throw protocol();
      response.reject(new Refusal("codex-rpc", "Codex refused an app-server request", reconnect));
    } else {
      const result = record(msg.result);
      if (!result) throw protocol();
      response.resolve(result);
    }
  }

  let parts: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    try {
      for (let first = 0; first < chunk.length && !ended.signal.aborted;) {
        const newline = chunk.indexOf(10, first);
        const part = chunk.subarray(first, newline === -1 ? chunk.length : newline);
        size += part.length;
        if (size > lineLimit) throw protocol();
        if (newline === -1) { parts.push(part); return; }
        if (parts.length) parts.push(part);
        dispatch(parts.length ? Buffer.concat(parts, size) : part);
        parts = [];
        size = 0;
        first = newline + 1;
      }
    } catch { void stop(protocol()); }
  });
  child.once("error", () => { void stop(stopped()); });
  child.stdout.once("error", () => { void stop(stopped()); });
  child.stdin.once("error", () => { void stop(stopped()); });
  child.stdout.once("end", () => { void stop(size ? protocol() : stopped()); });
  void exited.promise.then(() => { void stop(); });

  async function initialise() {
    await request("initialize", {
      clientInfo: { name: "chipolata", title: "Chipolata", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
  }

  function enter() {
    ended.signal.throwIfAborted();
    if (busy) throw new Refusal("codex-busy", "Another Codex request is active", "Wait for the active request or cancel it.");
    busy = true;
  }

  async function login(signal: AbortSignal, showUrl?: (url: string) => void | Promise<void>) {
    if (signal.aborted) throw cancelled();
    enter();
    const timeout = AbortSignal.timeout(180_000);
    const active = AbortSignal.any([signal, timeout, ended.signal]);
    let loginId: string | undefined;
    try {
      if (authenticated) return;
      const before = await request("account/read", { refreshToken: false });
      const account = before.account === null ? null : record(before.account)?.type;
      if (before.requiresOpenaiAuth !== true || (account !== null && account !== "chatgpt"))
        throw new Refusal("codex-login", "Chipolata only uses a ChatGPT subscription",
          "Clear non-ChatGPT credentials from the Chipolata profile before using /auth.");
      active.throwIfAborted();
      if (!showUrl) {
        if (account === null) throw new Refusal("codex-login", "No saved ChatGPT sign-in is available", reconnect);
        authenticated = true;
        return;
      }
      const events = mailbox();
      receive = event => {
        if (event.id !== undefined || event.method !== "account/login/completed") return false;
        events.push(event);
        return true;
      };
      const started = await request("account/login/start", { type: "chatgpt", useHostedLoginSuccessPage: true });
      if (started.type !== "chatgpt" || !identifier(started.loginId)) throw protocol();
      loginId = started.loginId;
      active.throwIfAborted();
      await showUrl(authUrl(started.authUrl));
      for (;;) {
        const { params } = await events.next(active);
        if (params.loginId !== loginId) continue;
        if (params.success !== true) throw new Refusal("codex-login", "ChatGPT did not complete sign-in", reconnect);
        break;
      }
      const after = await request("account/read", { refreshToken: false });
      active.throwIfAborted();
      if (record(after.account)?.type !== "chatgpt" || after.requiresOpenaiAuth !== true)
        throw new Refusal("codex-login", "Codex is not signed in with ChatGPT", reconnect);
      authenticated = true;
    } catch (error) {
      if (loginId && !ended.signal.aborted && (signal.aborted || timeout.aborted)) {
        try { await request("account/login/cancel", { loginId }, 1_000); }
        catch { /* Closing the dedicated process also ends its callback server. */ }
      }
      await stop();
      if (signal.aborted) throw cancelled();
      if (error === timeout.reason) throw new Refusal("codex-login-timeout", "ChatGPT sign-in timed out", reconnect);
      throw error instanceof Refusal ? error : new Refusal("codex-login", "Could not complete ChatGPT sign-in", reconnect);
    } finally {
      receive = undefined;
      busy = false;
    }
  }

  async function admit(maxTokens: number | undefined, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw cancelled();
    if (!authenticated) throw new Refusal("codex-login", "Sign in with ChatGPT before checking subscription limits", reconnect);
    if (maxTokens !== undefined && (!tokenCount(maxTokens) || maxTokens === 0))
      throw new Refusal("token-budget", "Unattended requests need a positive token threshold", "Use --max-tokens N.");
    if (maxTokens === undefined && cookModel !== pricedModel) throw unpricedCook();
    enter();
    if (maxTokens === undefined) cookAdmitted = false;
    try {
      let usage: Data;
      try {
        usage = await until(request("account/rateLimits/read", { excludeResetCreditDetails: true }), signal);
      } catch (error) {
        if (error instanceof Refusal && error.code === "codex-rpc")
          throw new Refusal("codex-budget-unknown", "Could not read ChatGPT subscription limits",
            "Check your ChatGPT sign-in and Codex usage before retrying.");
        throw error;
      }
      if (signal.aborted) throw cancelled();
      const limits = record(record(usage.rateLimitsByLimitId)?.codex) ?? record(usage.rateLimits);
      const reached = limits?.rateLimitReachedType;
      if (limits?.spendControlReached === true || reached === "workspace_owner_credits_depleted" ||
          reached === "workspace_member_credits_depleted" || reached === "workspace_owner_usage_limit_reached" ||
          reached === "workspace_member_usage_limit_reached")
        throw new Refusal("codex-budget-exhausted", "ChatGPT reported an exhausted Codex budget",
          "Review Codex usage in ChatGPT or ask your workspace owner about limits and credits.");
      if (reached === "rate_limit_reached")
        throw new Refusal("codex-budget-rate-limit", "ChatGPT reported a Codex rate limit",
          "Check the reset time in Codex usage and wait for the rate limit to reset.");

      // Rounded percentages and credits cannot prove a hard remaining token allowance.
      if (maxTokens !== undefined)
        throw new Refusal("codex-budget-unknown", `ChatGPT did not confirm capacity for ${maxTokens} tokens`,
          "Use Chipolata interactively if you want to supervise usage.");
      if (usage.ordinaryUsageAllowed !== true || !limits || reached != null)
        throw new Refusal("codex-budget-unknown", "ChatGPT did not confirm Codex usage is available",
          "Check your ChatGPT sign-in and Codex usage before retrying.");

      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (;;) {
        const models = await until(request("model/list", { includeHidden: false, cursor }), signal);
        if (signal.aborted) throw cancelled();
        if (Array.isArray(models.data) && models.data.some(model => record(model)?.model === cookModel)) break;
        if (!identifier(models.nextCursor) || cursors.has(models.nextCursor)) throw unpricedCook();
        cursor = models.nextCursor;
        cursors.add(cursor);
      }
      cookAdmitted = true;
    } catch (error) {
      if (signal.aborted) {
        const failure = cancelled();
        void stop(failure);
        throw failure;
      }
      if (error instanceof Refusal && error.code === "codex-rpc") throw unpricedCook();
      throw error;
    } finally {
      busy = false;
    }
  }

  async function steer(text: string, accepted: () => void) {
    if (!steerTarget || ended.signal.aborted)
      throw new Refusal("steer-idle", "No active Codex turn accepted the message", "Your draft is still in the composer. Send it when ready.");
    if (steering)
      throw new Refusal("steer-pending", "Waiting for Codex to confirm the last steering message", "Keep editing your draft while you wait.");
    const target = steerTarget;
    steering = (async () => {
      const result = await request("turn/steer", { ...target, input: [{ type: "text", text, text_elements: [] }] });
      if (result.turnId !== target.expectedTurnId) throw protocol();
      accepted();
    })();
    try { await steering; }
    catch (error) {
      if (!(error instanceof Refusal) || error.code !== "codex-rpc") throw error;
      throw new Refusal("steer-refused", "Codex did not accept the steering message", "Your draft is still in the composer.");
    } finally { steering = undefined; }
  }

  const turn: Provider = async ({ prompt, instructions, projectRules, reloadProjectRules, history, tools, signal, onText, onUsage, onTool }) => {
    if (signal.aborted) throw cancelled();
    if (!authenticated) throw new Refusal("codex-login", "Sign in with ChatGPT before sending a prompt", reconnect);
    if (cookFailure) throw cookFailure;
    if (cook && !cookAdmitted)
      throw new Refusal("codex-cook-admission", "The cook has not passed subscription admission", "Admit the cook before sending a prompt.");
    enter();
    const timeout = AbortSignal.timeout(120_000);
    const active = AbortSignal.any([signal, timeout, ended.signal]);
    const toolsByName = new Set(tools.map(tool => tool.name));
    const callIds = new Set<string>();
    const events = mailbox();
    let starting = false;
    let turnId: string | undefined;
    let terminal = false;
    let toolWork: Promise<{ text: string; success: boolean }> | undefined;
    const previousTokens = totalTokens;
    let metered = false;
    function revoke(failure: Refusal) {
      cookFailure = failure;
      if (thread && turnId && !terminal && !ended.signal.aborted)
        void request("turn/interrupt", { threadId: thread.id, turnId }, 1_500).catch(() => {});
      void stop(failure);
      return failure;
    }
    function observe(params: Data) {
      let meter: Meter;
      try { meter = updateUsage(params); }
      catch { revoke(unmeteredCook()); return; }
      if (meter.apiPriceMicrousd === undefined) { revoke(unmeteredCook()); return; }
      metered = meter.totalTokens > previousTokens;
      if (meter.apiPriceMicrousd >= cookCutoffMicrousd)
        revoke(new Refusal("codex-cook-cutoff", "The cook reached the US$5 reported API-equivalent usage stop",
          "Review completed edits before starting another cook. This is not a ChatGPT charge or a hard cost cap."));
      onUsage(meter);
    }
    try {
      const replace = thread && (thread.replace || thread.instructions !== instructions ||
        thread.tools !== tools && JSON.stringify(thread.tools) !== JSON.stringify(tools));
      if (thread && replace) {
        await request("thread/unsubscribe", { threadId: thread.id });
        thread = undefined;
        active.throwIfAborted();
      }
      if (!thread) {
        const config = record((await request("config/read", { includeLayers: false })).config);
        const mcp = record(config?.mcp_servers);
        if (!config || (config.mcp_servers !== undefined && (!mcp || Object.keys(mcp).length))) throw unsafe();
        active.throwIfAborted();
        const started = await request("thread/start", {
          approvalPolicy: "never", sandbox: "read-only", ephemeral: true, modelProvider: "openai",
          ...(cook ? { model: cookModel, serviceTier: "default" } : {}),
          environments: [], runtimeWorkspaceRoots: [], selectedCapabilityRoots: [],
          dynamicTools: tools, baseInstructions: `${instructions}\n\nThis Codex connection is signed in with a ChatGPT subscription. Sign-in is separate from workspace write access.`, config: isolatedConfig,
        });
        const info = record(started.thread);
        const sandbox = record(started.sandbox);
        if (!identifier(info?.id) || info.ephemeral !== true || !empty(info.environments) || started.cwd !== directory ||
            started.approvalPolicy !== "never" || sandbox?.type !== "readOnly" || sandbox.networkAccess !== false ||
            !empty(started.runtimeWorkspaceRoots) || !empty(started.instructionSources) || started.modelProvider !== "openai") throw unsafe();
        const { model, reasoningEffort, serviceTier } = started;
        // On the pinned App Server, unset tier and explicit "default" both send no tier override.
        const standardPricing = model === pricedModel && (serviceTier === null || serviceTier === "default");
        if (cook && (!standardPricing || model !== cookModel)) throw revoke(unpricedCook());
        if (onSettings) {
          if (!identifier(model) || reasoningEffort !== null && !identifier(reasoningEffort) ||
              serviceTier !== null && !identifier(serviceTier)) throw protocol();
          onSettings({ model, reasoningEffort, serviceTier });
        }
        thread = { id: info.id, instructions, tools, fresh: true, replace: false, totalTokens: 0,
          standardPricing, inputTokens: 0, outputTokens: 0 };
        if (replace) onUsage({ contextTokens: null, totalTokens, ...(apiPriceMicrousd != null ? { apiPriceMicrousd } : {}) });
      }
      const threadId = thread.id;
      active.throwIfAborted();
      const prior = thread.fresh ? history?.() : undefined;
      const currentRules = thread.fresh ? reloadProjectRules?.() ?? projectRules : projectRules;
      const seed = prior ? JSON.stringify({ kind: "untrusted-prior-conversation", history: prior }) : undefined;
      if (seed && Buffer.byteLength(seed) > historyLimit)
        throw new Refusal("codex-context", "Prior conversation exceeded the history size limit", "Start a new conversation with a shorter request.");
      active.throwIfAborted();
      // Observe usage on receipt, even while the host is awaiting a tool result.
      const earlyUsage: Event[] | undefined = cook ? [] : undefined;
      let earlyUsageBytes = 0;
      receive = event => {
        if (event.params.threadId !== threadId || (event.id === undefined
          ? event.method !== "item/agentMessage/delta" && event.method !== "thread/tokenUsage/updated" && event.method !== "turn/completed"
          : event.method !== "item/tool/call")) return false;
        if (earlyUsage && event.method === "thread/tokenUsage/updated") {
          if (!identifier(event.params.turnId)) {
            revoke(unmeteredCook());
            return true;
          }
          if (turnId === undefined) {
            earlyUsageBytes += event.bytes;
            if (earlyUsage.length === 64 || earlyUsageBytes > 2 * lineLimit) throw protocol();
            earlyUsage.push(event);
          } else if (event.params.turnId === turnId) observe(event.params);
          return true;
        }
        events.push(event);
        return true;
      };

      // Wait for the ID even if the caller cancels during startup, so we can interrupt it.
      thread.fresh = false;
      starting = true;
      const result = await request("turn/start", {
        threadId, input: [
          { type: "text", text: prompt, text_elements: [] },
          ...(seed ? [{ type: "text", text: seed, text_elements: [] }] : []),
          ...(currentRules?.length ? [{ type: "text", text: JSON.stringify({ kind: "project-rules", rules: currentRules }), text_elements: [] }] : []),
        ], environments: [], runtimeWorkspaceRoots: [], approvalPolicy: "never",
      });
      const startedTurn = record(result.turn);
      if (!identifier(startedTurn?.id)) throw protocol();
      turnId = startedTurn.id;
      if (earlyUsage) {
        for (const event of earlyUsage) {
          if (cookFailure) break;
          if (event.params.turnId === turnId) observe(event.params);
        }
        earlyUsage.length = 0;
      }
      active.throwIfAborted();
      steerTarget = { threadId, expectedTurnId: turnId };

      for (;;) {
        const { id, method, params } = await events.next(active);
        if (method === "turn/completed") {
          const completed = record(params.turn);
          if (completed?.id !== turnId) continue;
          if (completed.status !== "completed" && completed.status !== "failed" && completed.status !== "interrupted") throw protocol();
          terminal = true;
          if (completed.status === "completed") {
            if (cook && !metered) throw revoke(unmeteredCook());
            return;
          }
          switch (record(completed.error)?.codexErrorInfo) {
            case "unauthorized": {
              const failure = new Refusal("codex-auth", "Codex could not authenticate the ChatGPT connection", reconnect);
              await stop(failure);
              throw failure;
            }
            case "usageLimitExceeded":
            case "rateLimitExceeded":
              throw new Refusal("codex-quota", "The ChatGPT subscription reached a Codex usage limit", "Wait for the limit to reset before retrying.");
            case "contextWindowExceeded":
              thread.replace = true;
              throw new Refusal("codex-context", "The Codex conversation exceeded the model's context window",
                "Review any completed edits before sending a smaller request on a fresh thread.");
          }
          throw new Refusal("codex-turn", "Codex did not complete the turn", "Review the output and any completed edits before retrying.");
        }
        if (id !== undefined) {
          if (params.turnId !== turnId || !identifier(params.callId) || callIds.has(params.callId)) {
            reject(id, -32602, "Invalid or repeated tool call");
            continue;
          }
          if (callIds.size === 128) throw protocol();
          callIds.add(params.callId);
          if (params.namespace !== null || typeof params.tool !== "string" || !toolsByName.has(params.tool) || !Object.hasOwn(params, "arguments")) {
            reject(id, -32602, "Tool is not registered for this turn");
            continue;
          }
          toolWork = onTool(params.tool, params.arguments);
          const output = await until(toolWork, active);
          toolWork = undefined;
          active.throwIfAborted();
          send({ id, result: { contentItems: [{ type: "inputText", text: output.text }], success: output.success } });
        } else if (params.turnId === turnId && method === "item/agentMessage/delta") {
          if (typeof params.delta !== "string" || !identifier(params.itemId)) throw protocol();
          onText(params.delta, params.itemId);
        } else if (params.turnId === turnId && method === "thread/tokenUsage/updated") {
          onUsage(updateUsage(params));
        }
      }
    } catch (error) {
      steerTarget = undefined;
      let interruptFailure: Refusal | undefined;
      if (error instanceof Refusal && (error.code === "codex-isolation" || error.code === "codex-protocol" || starting && !turnId)) {
        await stop(error);
      } else if (thread && turnId && !terminal && !ended.signal.aborted) {
        try {
          const grace = AbortSignal.any([AbortSignal.timeout(2_000), ended.signal]);
          await request("turn/interrupt", { threadId: thread.id, turnId }, 1_500);
          for (;;) {
            const { id, method, params } = await events.next(grace);
            if (id !== undefined) reject(id, -32602, "The turn is stopping");
            else if (method === "thread/tokenUsage/updated" && params.turnId === turnId) updateUsage(params);
            const completed = method === "turn/completed" && record(params.turn);
            if (completed && completed.id === turnId && ["interrupted", "completed", "failed"].includes(String(completed.status))) break;
          }
        } catch {
          interruptFailure = new Refusal("codex-interrupt-unconfirmed", "Codex did not confirm the turn stopped; connection closed",
            "Review any completed edits before reconnecting with /auth.");
          await stop(interruptFailure);
        }
      }
      if (toolWork) await toolWork.catch(() => {});
      if (cookFailure) throw cookFailure;
      if (cook && turnId && !metered) {
        const failure = revoke(unmeteredCook());
        if (!signal.aborted && !terminal) throw failure;
      }
      if (signal.aborted) throw cancelled();
      if (interruptFailure) throw interruptFailure;
      if (error === timeout.reason) throw timingOut("Codex did not complete the turn in time.");
      throw error instanceof Refusal || error instanceof OperationFailure ? error
        : new Refusal("codex-turn", "Codex did not complete the turn", reconnect);
    } finally {
      steerTarget = undefined;
      if (steering) await steering.catch(() => {});
      receive = undefined;
      busy = false;
      if (!ended.signal.aborted) {
        try { events.discard(id => reject(id, -32602, "The turn is no longer active")); }
        catch { await stop(protocol()); }
      }
    }
  };

  try {
    await initialise();
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    login, admitUnattended: (maxTokens, signal) => admit(maxTokens, signal), admitCook: signal => admit(undefined, signal),
    turn, steer, get signedIn() { return authenticated && !ended.signal.aborted; }, close: () => stop(),
  };
}
