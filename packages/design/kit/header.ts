// A document's header from its front matter: the title, the summary, one quiet line (status, a warning
// when it is not in force, its date, who it is for, the author's badge) and Details, which opens a list
// of every field. Plans render it through page.ts; any page can show one with a ```doc-meta block.
import { parse as parseYaml, parseDocument } from "yaml";
import { agentBadge, asAgent } from "./agents.ts";

export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

export const SOURCE_TRACE = "sourceTrace";
const HEADER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function publishableMarkdown(markdown: string): string {
  const match = HEADER.exec(markdown);
  if (!match) return markdown;
  const data = parseDocument(match[1]);
  if (!data.delete(SOURCE_TRACE)) return markdown;
  return `---\n${data.toString()}---\n${markdown.slice(match[0].length)}`;
}

/** The YAML between the opening `---` lines, and the Markdown after it. */
export function frontMatter(markdown: string): { data: Record<string, unknown>; rest: string } {
  const m = HEADER.exec(markdown);
  if (!m) return { data: {}, rest: markdown };
  const data = parseYaml(m[1]);
  return { data: data && typeof data === "object" ? (data as Record<string, unknown>) : {}, rest: markdown.slice(m[0].length) };
}

// The fields a document's header knows, in the order the large view lists them. Any other field is
// listed after these under its own name.
const LABELS: Record<string, string> = {
  status: "Status", for: "For", author: "Written by", written: "Written", updated: "Updated", revised: "Revised",
  revision: "Why revised", reviewer: "Reviewed by", owner: "Owner", card: "Card", enforced: "Enforced",
  type: "Type", related: "Related",
};
const SKIP_IN_CARD: Record<string, true> = { title: true, summary: true, swipe: true, appearance: true, provenance: true, sidebar: true, order: true, lifecycle: true, approvals: true, key: true, cards: true, [SOURCE_TRACE]: true };
// A plan's lifecycle, in order, like an epic's. A document can give its own as `lifecycle: [..]`.
const STAGES = ["Draft", "Approved", "In progress", "Done"];
// A date, or a date and a time (`2026-12-02 12:09`), as people say it: 2 December 2026, 12:09 pm, or
// in short, 2 Dec, 12:09 pm. A time is shown as written, in the author's own time zone.
const date = (v: unknown, month: "long" | "short" = "long") => {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?$/.exec(String(v));
  if (!m) return String(v);
  const d = new Date(`${m[1]}T${m[2] ?? "00:00"}:00`);
  const day = d.toLocaleDateString("en-AU", month === "short" && m[2] ? { day: "numeric", month } : { day: "numeric", month, year: "numeric" });
  return m[2] ? `${day}, ${d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}` : day;
};
// `revised:` is one date, or the history: a list of `{ at, what }`, what changed each time. Newest first.
type Revision = { at: string; what: string };
const history = (v: unknown): Revision[] => (Array.isArray(v) ? v : [])
  .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && "at" in r)
  .map((r) => ({ at: String(r.at), what: String(r.what ?? "") }))
  .sort((a, b) => b.at.localeCompare(a.at));
const said = (key: string, v: unknown) => (["written", "updated", "revised"].includes(key) ? date(v) : v === true ? "Yes" : v === false ? "Not yet" : String(v));

/** Every stage of the lifecycle in order: the ones passed ticked, the current one marked. A status that
 *  isn't a stage shows as a plain badge. */
function lifecycle(data: Record<string, unknown>): string {
  const stages = Array.isArray(data.lifecycle) ? data.lifecycle.map(String) : STAGES;
  const at = stages.findIndex((s) => s.toLowerCase() === String(data.status).toLowerCase());
  if (at < 0) return `<span class="badge">${escapeHtml(String(data.status))}</span>`;
  return `<ol class="stages">${stages.map((s, i) => `<li${i < at ? ' class="done"' : i === at ? ' class="now" aria-current="step"' : ""}><span><i aria-hidden="true"></i>${escapeHtml(s)}</span></li>`).join("")}</ol>`;
}

/** The title and the summary, then the details. */
export function header(data: Record<string, unknown>): string {
  const out: string[] = [];
  // `swipe:` names the word of the title that gets the highlighter, as on the docs site.
  const title = escapeHtml(String(data.title ?? "")), word = data.swipe ? escapeHtml(String(data.swipe)) : "";
  if (title) out.push(`<h1>${word ? title.replace(word, `<span class="swipe">${word}</span>`) : title}</h1>`);
  if (data.summary) out.push(`<p class="lede">${escapeHtml(String(data.summary))}</p>`);
  out.push(details(data));
  return out.join("\n");
}

// Requirement: DOCMETA-1 Copying a menu ID and opening Details are independent.
// The copy button MUST sit outside the Details disclosure so both work independently with the keyboard.
// Requirement: DOC-META-2 Only the date sits above the fold.
// A header SHALL show the latest date (revised, updated or written) and the Details toggle, and nothing else but a
// plan's menu ID button. Status, author and model, and every other field are inside Details, whatever the page sets.
// Relied on: DOC-META-1 front matter becomes the title, only the latest date above the fold, and a details list: status as a lifecycle, author, times, and what changed each revision
// Relied on: DOC-META-2 a page shows only its date above the fold, whatever its front matter says
/** The date and Details toggle, and the fields inside Details. */
export function details(data: Record<string, unknown>): string {
  const last = history(data.revised)[0];
  const [whenKey, when] = last ? ["revised", `Revised ${date(last.at, "short")}`]
    : data.revised ? ["revised", `Revised ${date(data.revised, "short")}`]
    : data.updated ? ["updated", `Updated ${date(data.updated, "short")}`]
    : data.written ? ["written", `Written ${date(data.written, "short")}`] : ["", ""];
  // A single revised date or the updated date is the summary itself; a revision history still lists in Details.
  const inSummary = whenKey === "updated" || (whenKey === "revised" && !last) ? whenKey : "";
  const keys = [
    ...Object.keys(LABELS).filter((k) => k in data && k !== inSummary),
    ...Object.keys(data).filter((k) => !(k in LABELS) && !SKIP_IN_CARD[k]),
  ];
  if (!keys.length && !data.key && !when) return "";
  const line: string[] = [];
  if (typeof data.key === "string" && data.key) {
    const key = escapeHtml(data.key);
    line.push(`<span class="menu-id"><button type="button" title="Copy menu ID" aria-label="Copy menu ID ${key}"><span translate="no">${key}</span><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path class="copy" d="M5 11H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v2"/><rect class="copy" x="5" y="5" width="9" height="9" rx="1.5"/><path class="copied" d="m3 8 3 3 7-7"/><path class="failed" d="M8 3v6m0 3v.5"/></svg></button><span role="status"></span></span>`);
  }
  const small = line.length ? `<span class="doc-meta-line">${line.join("")}</span>` : "";
  const dated = when ? `<span>${escapeHtml(when)}</span>` : "";
  if (!keys.length) return `<div class="doc-meta">${small}${dated}</div>`;
  const rows = keys.map((k) => {
    const agent = asAgent(data[k]);
    const value = agent ? `${agent.by ? `<span class="agent-role">${escapeHtml(agent.by)}</span>` : ""}${agentBadge(agent)}`
      : k === "status" ? lifecycle(data)
      : k === "revised" && history(data[k]).length ? `<ol class="history">${history(data[k]).map((r) => `<li><time>${escapeHtml(date(r.at, "short"))}</time><span>${escapeHtml(r.what)}</span></li>`).join("")}</ol>`
      : Array.isArray(data[k]) ? `<ul class="related">${(data[k] as unknown[]).map((v) => `<li>${/\.md(#.*)?$/.test(String(v)) ? `<a href="${escapeHtml(String(v))}">${escapeHtml(String(v).replace(/(^|\/)README\.md/, "$1").replace(/\.md/, "").replace(/^(\.\.\/)+|\/$/g, "") || "Specifications")}</a>` : escapeHtml(String(v))}</li>`).join("")}</ul>`
      : escapeHtml(said(k, data[k]));
    return `<dt>${escapeHtml(LABELS[k] ?? k.replace(/[-_]/g, " "))}</dt><dd>${value}</dd>`;
  }).join("");
  const summary = when
    ? `<summary class="more more--dated"><span>${escapeHtml(when)}</span>Details</summary>`
    : '<summary class="more">Details</summary>';
  return `<div class="doc-meta">${small}<details>${summary}<dl class="props">${rows}</dl></details></div>`;
}
