import type { TerminalRole } from "../../../packages/design/kit/terminal.ts";

const styles = {
  ready: { glyph: "", fg: "QUIET", bg: "PAPER" },
  working: { glyph: "⠹ ", fg: "LILAC", bg: "PAPER" },
  waiting: { glyph: "? ", fg: "ON_ACCENT", bg: "KEYWORD" },
  done: { glyph: "✓ ", fg: "MINT", bg: "PAPER" },
  stopped: { glyph: "✗ ", fg: "ON_ACCENT", bg: "ROSE" },
} satisfies Record<string, { glyph: string; fg: TerminalRole; bg: TerminalRole }>;

type State = keyof typeof styles;
const steps: Record<string, [State, string]> = {
  "reply-streaming": ["working", "Answering 'hi'"],
  working: ["working", "Choosing a time"],
  thinking: ["working", "Thinking"],
  pending: ["working", "Thinking"],
  "pending-error": ["working", "Thinking"],
  scoped: ["working", "Loading AGENTS.md"],
  questions: ["waiting", "Choose a guide"],
  "needs-you": ["waiting", "Sign in to ChatGPT"],
  done: ["done", "Done"],
  stopped: ["stopped", "Stopped: check failed"],
};

export function screenStatus(name: string) {
  const [state, step] = steps[name.replace(/-(?:wide|narrow)(?:\.ansi)?$/, "")] ?? ["ready", "Ready"];
  const { glyph, ...style } = styles[state];
  return { state, label: glyph + step, ...style };
}
