// An agent's badge: its provider's pixel mascot, its model and its effort, in three joined segments.
// The mascots are makersketch's (dashboard/app/tabs/board.tsx): Claude's orange creature for
// Anthropic, Codex's blue robot for OpenAI, and a plain grey face for any other provider.
//
//   author: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }

export type Agent = { by?: string; model: string; effort?: string };
type Cell = [x: number, y: number, w: number, h: number, fill: string];
type Mascot = { name: string; w: number; h: number; cells: Cell[] };

const MASCOTS: Record<string, Mascot> = {
  anthropic: { name: "Claude", w: 12, h: 9, cells: [[1, 0, 10, 6, "#d97757"], [0, 2, 1, 2, "#d97757"], [11, 2, 1, 2, "#d97757"], [3, 2, 1, 2, "#2b1d17"], [8, 2, 1, 2, "#2b1d17"], [2, 6, 1, 3, "#d97757"], [4, 6, 1, 3, "#d97757"], [7, 6, 1, 3, "#d97757"], [9, 6, 1, 3, "#d97757"]] },
  openai: { name: "Codex", w: 10, h: 12, cells: [[4, 0, 2, 1, "#9db4ff"], [1, 1, 8, 6, "#5b7cfa"], [0, 3, 1, 2, "#5b7cfa"], [9, 3, 1, 2, "#5b7cfa"], [2, 2, 6, 4, "#1f2b6b"], [3, 3, 1, 2, "#cfe0ff"], [6, 3, 1, 2, "#cfe0ff"], [2, 7, 6, 4, "#5b7cfa"], [1, 8, 1, 2, "#5b7cfa"], [8, 8, 1, 2, "#5b7cfa"], [3, 11, 1, 1, "#5b7cfa"], [6, 11, 1, 1, "#5b7cfa"]] },
  other: { name: "Agent", w: 10, h: 10, cells: [[1, 1, 8, 8, "#8a96a3"], [3, 3, 1, 2, "#1f2730"], [6, 3, 1, 2, "#1f2730"], [3, 6, 4, 1, "#1f2730"]] },
};

const EFFORT: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", auto: "Auto" };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** The provider a model id belongs to: anthropic, openai, or other. */
export function provider(model: string): "anthropic" | "openai" | "other" {
  const m = model.toLowerCase();
  if (/^anthropic\/|claude/.test(m)) return "anthropic";
  if (/^openai|gpt|codex|\bo\d/.test(m)) return "openai";
  return "other";
}

/** A model id in words, without the brand word the mascot already shows: anthropic/claude-opus-5-5 is
 *  Opus 5.5, openai-codex/gpt-5.6-sol is 5.6 Sol. OpenAI's other families (o3, o4-mini) keep their names. */
export function modelName(model: string): string {
  const id = (model.split("/").pop() ?? model).replace(/^claude-/i, "");
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/i.exec(id);
  if (gpt) return `${gpt[1]}${gpt[2] ? ` ${gpt[2].split("-").map(cap).join(" ")}` : ""}`;
  if (/^o\d/i.test(id)) return id.toLowerCase();
  const words = id.split("-");
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    // A run of numbers is a version: claude-opus-5-5 reads Opus 5.5.
    if (/^\d+$/.test(words[i])) {
      const run = [words[i]];
      while (/^\d+$/.test(words[i + 1] ?? "")) run.push(words[++i]);
      out.push(run.join("."));
    } else out.push(cap(words[i]));
  }
  return out.join(" ");
}
function cap(w: string): string {
  return w ? w[0].toUpperCase() + w.slice(1) : w;
}

/** The mascot as an inline pixel SVG, `size` px tall. */
export function mascot(model: string, size = 16): string {
  const m = MASCOTS[provider(model)];
  const rects = m.cells.map(([x, y, w, h, fill]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`).join("");
  return `<svg class="agent-mascot" width="${Math.round((size * m.w) / m.h)}" height="${size}" viewBox="0 0 ${m.w} ${m.h}" shape-rendering="crispEdges" role="img" aria-label="${m.name}">${rects}</svg>`;
}

/** The badge: mascot, model, effort. */
export function agentBadge(a: Agent): string {
  const effort = a.effort ? EFFORT[a.effort.toLowerCase()] ?? cap(a.effort) : "";
  const title = `${a.by ? `${a.by}: ` : ""}${a.model}${a.effort ? `, ${a.effort} effort` : ""}`;
  return `<span class="agent" title="${esc(title)}"><span class="agent-seg">${mascot(a.model)}</span><span class="agent-seg agent-model">${esc(modelName(a.model))}</span>${effort ? `<span class="agent-seg agent-effort">${esc(effort)}</span>` : ""}</span>`;
}

/** A front matter value as an agent: an object with a model, or nothing. */
export function asAgent(v: unknown): Agent | null {
  return v && typeof v === "object" && typeof (v as Agent).model === "string" ? (v as Agent) : null;
}
