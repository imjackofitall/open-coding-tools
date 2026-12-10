export const exampleMeter = {
  total_tokens: 1200,
  context_tokens: 1200,
  model_context_window: 32768,
  api_price_microusd: 10000,
};

const block = (kind: string, text: string) => ({ kind, text, file: null });
// Idle replay does not start the live trail animation. Pin the native reduced-motion hint.
const thinking = { activity: "Working", progress: "On the scent...", meter: exampleMeter };
const activePrompt = [block("Prompt", "Find the refusal guidance in notes.\n")];
const chef = { access: "Executive chef", kitchen: { name: "Demo", switch: "on", working: 0, parked: 0 } };
const queuedText = "Include a link to the handbook.";
const queueError = "Could not send the queued message";

const todos = [
  { task: "Mark the first step done", done: true },
  { task: "Highlight the next step", done: false },
  { task: "List a later step", done: false },
  { task: "Keep one more step in the preview", done: false },
  { task: "Show this step only in /todo", done: false },
];
// The idle replay cannot run /todo; reproduce its Tool text from the preview's data.
const fullChecklist = `Todo · ${todos.filter(({ done }) => done).length}/${todos.length} done\n` +
  todos.map(({ task, done }) => `  ${done ? "✓" : "○"} ${task}\n`).join("");

export const stateScenes = [
  {
    name: "pending",
    blocks: activePrompt,
    state: { ...thinking, queue: { text: queuedText, error: null } },
    markers: ["⌘Enter Send now", queuedText],
  },
  {
    name: "pending-error",
    blocks: activePrompt,
    state: { ...thinking, queue: { text: queuedText, error: queueError } },
    markers: [queueError, queuedText],
  },
  {
    name: "checklist",
    blocks: [block("Prompt", "/todo\n"), block("Tool", fullChecklist)],
    state: { todos },
    markers: ["Tasks · 1/5 done", "› Highlight the next step", "Todo · 1/5 done", "○ Show this step only in /todo"],
  },
  {
    name: "thinking",
    config: chef,
    blocks: activePrompt,
    state: thinking,
    markers: ["Find the refusal guidance in notes."],
  },
  {
    name: "needs-you", blocks: [],
    state: {
      activity: "NeedsYou", sign_in: "not signed in",
      notice: {
        title: "Connect ChatGPT",
        detail: "Finish in your browser or open the sign-in link.",
        note: null, tone: "Action",
        link: { url: "https://example.invalid/sign-in", label: "Open ChatGPT sign-in" },
      },
    },
    markers: ["Connect ChatGPT", "Open ChatGPT sign-in"],
  },
  {
    name: "scoped",
    config: { access: "Scoped", card: "Index the refusal notes", kitchen: null, path: "~/handbook" },
    // The worker loads project rules before it sends the first model turn.
    blocks: [{ kind: "Tool", text: "", file: { action: "Loaded", path: "AGENTS.md", tail: " for this workspace", delta: null } }],
    state: { activity: "Working", progress: "Loading AGENTS.md" },
    markers: ["Index the refusal notes", "Loaded AGENTS.md for this workspace"],
  },
  {
    name: "done",
    config: { access: "Scoped", card: "Verify the change" },
    blocks: [block("Check", "Default check passed\n")],
    state: { activity: "Done" },
    markers: ["Default check passed"],
  },
  {
    name: "stopped",
    config: { access: "Scoped", card: "Verify the change" },
    blocks: [],
    state: {
      activity: "Done",
      notice: { title: "Check failed", detail: "The default check returned exit status 1.", tone: "Danger" },
    },
    markers: ["Check failed", "exit status 1."],
  },
];
