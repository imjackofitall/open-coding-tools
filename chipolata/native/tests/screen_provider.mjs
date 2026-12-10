// An offline stand-in for the installed Codex app-server, speaking to real Chipolata over stdio.
import { createInterface } from "node:readline";

const [scenario, arg] = process.argv.slice(2);
if (arg === "--version") {
  console.log("codex-cli 0.172.0");
  process.exit(0);
}
if (arg !== "app-server") throw new Error(`Unexpected provider command: ${arg}`);

const threadId = "screen-thread";
let turns = 0;
let turnId = "";
const model = "gpt-6.2-sol";
const tasks = [
  { task: "Pick a drink", done: true },
  { task: "Choose a time", done: false },
];
const emit = (message) => console.log(JSON.stringify(message));
const reply = (id, result) => emit({ id, result });
const notice = (method, params) => emit({ method, params: { threadId, turnId, ...params } });
const call = (id, tool, args) => emit({
  id, method: "item/tool/call",
  params: { threadId, turnId, callId: id, namespace: null, tool, arguments: args },
});
const turn = (status) => ({
  id: turnId, status, items: [], itemsView: "notLoaded", rootTurnId: null,
  error: null, startedAt: null, completedAt: null, durationMs: null,
});
const complete = (status) => notice("turn/completed", { turn: turn(status) });
const say = (delta) => notice("item/agentMessage/delta", { itemId: `screen-reply-${turns}`, delta });

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  switch (method ?? id) {
    case "initialize":
      reply(id, { userAgent: "screen fixture", codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "macos" });
      break;
    case "initialized": break;
    case "account/read":
      reply(id, { requiresOpenaiAuth: true, userId: null, workspaceRouting: null,
        account: { type: "chatgpt", email: null, planType: "plus", workspaceName: null } });
      break;
    case "config/read":
      reply(id, { config: { mcp_servers: {} }, origins: {}, layers: null });
      break;
    case "thread/start":
      reply(id, { thread: { id: threadId, ephemeral: true, environments: [] },
        cwd: process.cwd(), approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false },
        modelProvider: "openai", model, runtimeWorkspaceRoots: [], instructionSources: [],
        serviceTier: null, reasoningEffort: null });
      break;
    case "turn/start": {
      turnId = `screen-turn-${++turns}`;
      reply(id, { turn: turn("inProgress") });
      if (scenario === "refusal" && turns === 2) {
        if (!params.input[0].text.endsWith(`\nCurrent checklist: ${JSON.stringify(tasks)}`)) {
          throw new Error("The reminder did not carry the open checklist item");
        }
        say("The break still needs a time.\n");
        complete("completed");
        break;
      }
      if (scenario === "anchors") {
        say(Array.from({ length: 40 }, (_, i) => `Chat anchor ${i + 1}\n`).join(""));
        break;
      }
      const tokens = { totalTokens: 2400, inputTokens: 2000, outputTokens: 400,
        cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 };
      notice("thread/tokenUsage/updated", {
        tokenUsage: { total: tokens, last: tokens, modelContextWindow: 32768 },
      });
      call("tasks", "update_todos", { items: tasks });
      break;
    }
    case "tasks":
      if (!result?.success) throw new Error(`Checklist failed: ${line}`);
      say("Tea is picked. Next, choose a time.\n");
      if (scenario === "refusal") complete("completed");
      break;
    case "turn/interrupt":
      reply(id, {});
      complete("interrupted");
      break;
    default: throw new Error(`Unexpected provider message: ${line}`);
  }
}
