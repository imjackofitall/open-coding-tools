// A document's header from its front matter: the title, the summary, one quiet line (status, a warning
// when it is not in force, its date, who it is for, the author's badge) and Details, which opens a list
// of every field. Plans render it through page.ts; any page can show one with a ```doc-meta block.
import { parse as parseYaml } from "yaml";
import { agentBadge, asAgent } from "./agents.ts";

export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** The YAML between the opening `---` lines, and the Markdown after it. */
export function frontMatter(markdown: string): { data: Record<string, unknown>; rest: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (!m) return { data: {}, rest: markdown };
  const data = parseYaml(m[1]);
  return { data: data && typeof data === "object" ? (data as Record<string, unknown>) : {}, rest: markdown.slice(m[0].length) };
}

// The fields a document's header knows, in the order the large view lists them. Any other field is
// listed after these under its own name.
const LABELS: Record<string, string> = {
  status: "Status", enforced: "Enforced", for: "For", author: "Written by", written: "Written", updated: "Updated", revised: "Revised",
  revision: "Why revised", reviewer: "Reviewed by", owner: "Owner", card: "Card",
};
const SKIP_IN_CARD: Record<string, true> = { title: true, summary: true };
const date = (v: unknown, month: "long" | "short" = "long") => {
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : null;
  return d ? d.toLocaleDateString("en-AU", { day: "numeric", month, year: "numeric" }) : s;
};
const said = (key: string, v: unknown) => (["written", "updated", "revised"].includes(key) ? date(v) : v === true ? "Yes" : v === false ? "Not yet" : String(v));
const notInForce = (v: unknown) => v === false || /^(no|not yet)$/i.test(String(v ?? ""));

/** The title and the summary, then the details. */
export function header(data: Record<string, unknown>): string {
  const out: string[] = [];
  if (data.title) out.push(`<h1>${escapeHtml(String(data.title))}</h1>`);
  if (data.summary) out.push(`<p class="lede">${escapeHtml(String(data.summary))}</p>`);
  out.push(details(data));
  return out.join("\n");
}

/** Two views of every field but the title and summary: one quiet line, and the list Details opens. */
export function details(data: Record<string, unknown>): string {
  const keys = [...Object.keys(LABELS).filter((k) => k in data), ...Object.keys(data).filter((k) => !(k in LABELS) && !SKIP_IN_CARD[k])];
  if (!keys.length) return "";
  const line: string[] = [];
  if (data.status) line.push(`<span class="badge">${escapeHtml(String(data.status))}</span>`);
  if (notInForce(data.enforced)) line.push(`<span class="flag">Not enforced yet</span>`);
  const when = data.revised ? `Revised ${date(data.revised, "short")}` : data.updated ? `Updated ${date(data.updated, "short")}` : data.written ? `Written ${date(data.written, "short")}` : "";
  const quiet = [when, data.for ? `For ${String(data.for)}` : ""].filter(Boolean).map((t) => `<span>${escapeHtml(t)}</span>`);
  const author = asAgent(data.author);
  if (author) quiet.push(`<span class="by">${agentBadge(author)}</span>`);
  const small = `<span class="doc-meta-line">${[...line, ...quiet.flatMap((t, i) => (i || line.length ? ['<span class="sep">·</span>', t] : [t]))].join("")}</span>`;
  const rows = keys.map((k) => {
    const agent = asAgent(data[k]);
    const value = agent ? `${agent.by ? `<span class="agent-role">${escapeHtml(agent.by)}</span>` : ""}${agentBadge(agent)}`
      : k === "status" ? `<span class="badge">${escapeHtml(String(data[k]))}</span>`
      : k === "enforced" && notInForce(data[k]) ? `<span class="flag">Not yet</span>`
      : escapeHtml(said(k, data[k]));
    return `<dt>${escapeHtml(LABELS[k] ?? k.replace(/[-_]/g, " "))}</dt><dd>${value}</dd>`;
  }).join("");
  return `<details class="doc-meta"><summary>${small}<span class="more">Details</span></summary><dl class="props">${rows}</dl></details>`;
}
