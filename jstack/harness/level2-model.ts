// The real cook for the level 2 runs: the debug Chipolata installed under home/.chipolata as jstack finds it, with a
// scripted Codex app-server standing in for its model. The model answers the handshake, then plays its steps as tool
// calls, one after each result, reporting priced usage for each response as Codex does, and completes the turn. Steps
// are one list for every cook, or by card, one list per cook that card gets in turn, found by the card ID the turn's
// brief starts with. A step may wait delayMs first, and may report context tokens used. A cook given no list never has
// its turn answered, as when the model is unavailable. Every message the model receives goes to the log file.
import fs from "node:fs";
import path from "node:path";
import { debugChipolata } from "./level2-kitchen.ts";

export type ModelStep = { tool: string; arguments: Record<string, unknown>; delayMs?: number; context?: number };

export function installChipolataCook(home: string, log: string, steps: ModelStep[] | Record<string, (ModelStep[] | "exit" | null)[]> | null, text = "Done, and the check passes.") {
  const cook = path.join(home, ".chipolata");
  fs.copyFileSync(debugChipolata, path.join(cook, "bin/chipolata"));
  fs.chmodSync(path.join(cook, "bin/chipolata"), 0o700);
  fs.writeFileSync(path.join(cook, "libexec/codex-code-mode-host"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  fs.writeFileSync(path.join(home, ".chipolata-codex/auth.json"), "{}\n", { mode: 0o600 });
  if (steps) fs.writeFileSync(path.join(cook, "libexec/model.json"), JSON.stringify({ log, steps, text }));
  else fs.rmSync(path.join(cook, "libexec/model.json"), { force: true });
  fs.writeFileSync(path.join(cook, "libexec/codex"), `#!${path.join(cook, "libexec/bun")}
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("codex-cli 0.172.0"); process.exit(0); }
const plan = fs.existsSync(__dirname + "/model.json") ? JSON.parse(fs.readFileSync(__dirname + "/model.json", "utf8")) : null;
let steps = Array.isArray(plan?.steps) ? plan.steps : null;
// The steps of this card's next cook: the card is the brief's first line, and a counter file per card names the cook.
const forTurn = (input) => {
  if (!plan || Array.isArray(plan.steps)) return;
  const card = /# ([A-Z][A-Z0-9]*-[0-9]+)/.exec(JSON.stringify(input))?.[1];
  const counter = __dirname + "/cooks-" + card;
  const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
  fs.writeFileSync(counter, String(n + 1));
  steps = (plan.steps[card] ?? [])[n] ?? null;
};
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const log = (m) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...m, at: new Date().toISOString() }) + "\\n");
const turn = (status) => ({ id: "turn-1", status, items: [], itemsView: "notLoaded", rootTurnId: null, error: null, startedAt: null, completedAt: null, durationMs: null });
const tokens = (n) => ({ totalTokens: 12 * n, inputTokens: 10 * n, outputTokens: 2 * n, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 });
// Each response's usage, then the thread's running total, as Codex reports a priced turn. A response's total tokens
// are the context it used, which stays once a step reports it, as a real thread's context only grows.
const sum = { ...tokens(0) };
let used = 0;
const respond = (id, context) => {
  used = context ?? used;
  const last = used ? { ...tokens(1), totalTokens: used, inputTokens: used - 2 } : tokens(1);
  for (const k of Object.keys(sum)) sum[k] += last[k];
  out({ method: "rawResponse/completed", params: { threadId: "thread-1", turnId: "turn-1", responseId: id, usage: last, usageMetadata: null } });
  out({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", turnId: "turn-1", tokenUsage: { total: { ...sum }, last, modelContextWindow: 32768 } } });
};
const step = (i) => {
  if (i < steps.length) {
    const call = () => {
      respond("response-" + i, steps[i].context);
      out({ id: "step-" + i, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", callId: "step-" + i, namespace: null, tool: steps[i].tool, arguments: steps[i].arguments } });
    };
    if (steps[i].delayMs) setTimeout(call, steps[i].delayMs);
    else call();
    return;
  }
  out({ method: "item/agentMessage/delta", params: { threadId: "thread-1", turnId: "turn-1", itemId: "message-1", delta: plan.text } });
  respond("response-end");
  out({ method: "turn/completed", params: { threadId: "thread-1", turn: turn("completed") } });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) >= 0; ) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    const m = JSON.parse(line);
    log(m);
    const reply = (result) => out({ id: m.id, result });
    switch (m.method) {
      case "initialize": reply({ userAgent: "fixture", codexHome: "fixture", platformFamily: "unix", platformOs: "macos" }); break;
      case "initialized": break;
      case "account/read": reply({ requiresOpenaiAuth: true, userId: null, workspaceRouting: null, account: { type: "chatgpt", email: null, planType: "plus", workspaceName: null } }); break;
      case "account/rateLimits/read": reply({ ordinaryUsageAllowed: true, rateLimits: { limitId: "codex", rateLimitReachedType: null }, rateLimitsByLimitId: null, accountId: null, rateLimitResetCredits: null, rateLimitUpsell: null }); break;
      case "model/list": reply({ data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", hidden: false, displayName: "GPT", description: "", supportedReasoningEfforts: [], defaultReasoningEffort: "medium", isDefault: true }], nextCursor: null }); break;
      case "config/read": reply({ config: { mcp_servers: {} }, origins: {}, layers: null }); break;
      case "thread/start": reply({ thread: { id: "thread-1", ephemeral: true, environments: [] }, cwd: process.cwd(), approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false }, modelProvider: "openai", model: "gpt-6.2-sol", runtimeWorkspaceRoots: [], instructionSources: [], serviceTier: null, reasoningEffort: null }); break;
      case "turn/start":
        reply({ turn: turn("inProgress") });
        forTurn(m.params?.input);
        // "exit" is a model that goes away mid-turn, so its cook ends with no word.
        if (steps === "exit") process.exit(1);
        if (steps) step(0);
        break;
      case "turn/interrupt": reply({}); out({ method: "turn/completed", params: { threadId: "thread-1", turn: turn("interrupted") } }); break;
      case "thread/unsubscribe": reply({}); break;
      default:
        if (typeof m.id === "string" && m.id.startsWith("step-") && !m.method) step(Number(m.id.slice(5)) + 1);
        else if (m.id !== undefined && m.method) reply({});
    }
  }
});
`, { mode: 0o700 });
}
