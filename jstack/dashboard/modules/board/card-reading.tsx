import { ArrowRight, BadgeCheck, CircleCheck, CirclePlus, MessageSquare, Pencil, Undo2, UserRound } from "lucide-react";
import { type ComponentProps, useId, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Card } from "../../core/cards";
import { Age } from "../../core/ui/ui";
import { plainLog } from "./face";
import { IDEA_APPROVAL } from "./history";
import { markdown, type MarkdownNode, plain } from "./markdown";
import "./card-reading.css";

const historyDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long" });
const markdownPlugins = [remarkGfm];
// A screenshot in a bug report loads lazily and tells no other site where it is shown.
const pictures = { img: ({ node: _node, ...image }: ComponentProps<"img"> & { node?: unknown }) => <img {...image} loading="lazy" referrerPolicy="no-referrer" /> };
/** A line of links between separators, such as the menu link a card's words open with, bold or not. */
const linkLine = (node: MarkdownNode): boolean => node.children?.every((part) =>
  /^(?:link|linkReference|image|imageReference|break)$/.test(part.type) || (/^(?:strong|emphasis)$/.test(part.type) && linkLine(part))
  || (part.type === "text" && /^[\s·•|,;:–-]*$/.test(part.value ?? ""))) ?? false;
/** A paragraph whose sentences only propose a priority or say the chef sets it, as "Proposed priority: P0. The chef
 *  sets it." A proposal that says more is prose. */
const proposalOnly = /^(?:(?:Proposed priority:\s*P[0-3]|The chef sets (?:it|the priority))\.?\s*)+$/i;
/** A paragraph that names its part, as cards write them: "Problem: …", in plain text and in the source, bold or not. */
const LABEL = /^(Problem|Outcome|Scope|Why|Status|Note):\s*/i;
const LABEL_SOURCE = /^(?:\*\*|__)?\w+(?:\*\*|__)?:(?:\*\*|__)?\s*/;
/** The parts a reader looks for first, in this order, after what the card is for; the rest follow as written. */
const FIRST = ["Problem", "Outcome", "Scope"];

// Requirement: R-PPUI-13 An opened card leads with what it is for, in its own words
// The open card SHALL lead with the first paragraph of its description, never a heading, a line of links, a list
// (its slices) or a paragraph that only proposes a priority, and SHALL show the whole description without a click.
// Relied on: R-PPUI-13 an opened card leads with its first prose paragraph, not its menu link
//
// Requirement: R-PPUI-16 An opened card's description reads as the parts of an issue
// The description SHALL draw each labelled paragraph (Problem:, Outcome:, Scope:, Why:, Status:, Note:) as a part
// under its own small heading, Problem, Outcome and Scope first and the rest as written. It MUST NOT repeat what the
// card shows elsewhere: a paragraph that only proposes a priority (the badge says it) or its own list of slices (the
// Slices section shows them).
// Relied on: R-PPUI-16 the description never shows the proposed priority or its own list of slices
// Relied on: R-PPUI-16 labelled paragraphs become parts, Problem, Outcome and Scope first
// Relied on: R-PPUI-16 the whole description shows with no <details> around it

/** One part of a card's description: its label, such as Problem, or none, and its Markdown. `lead` marks what the
 *  card is for. */
export type Part = { label: string | null; words: string; lead?: true };

/** A card's words as the open card reads them: `lead`, the first paragraph that is prose, and `about`, its plain
 *  text for the tile; `parts`, the description in reading order: what the card is for, then Problem, Outcome and
 *  Scope, then the rest as written. A lead under a heading stays in place, so the heading is never left empty, and
 *  what follows a labelled paragraph stays in its part, up to the next label or heading. Pure. */
export function readingOf(body: string): { lead: string | null; about: string | null; parts: Part[] } {
  // Only blank lines go: a leading indent can be Markdown, as indented code is.
  const text = body.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  const written: Part[] = [];
  let lead: string | null = null, about: string | null = null, slices: number | null = null, closed = false;
  let previous: MarkdownNode | undefined;
  for (const node of markdown.parse(text).children as readonly MarkdownNode[]) {
    // The card's own list of slices runs to the next heading as high as its own.
    if (slices !== null) {
      if (node.type !== "heading" || node.depth! > slices) continue;
      slices = null;
    }
    if (node.type === "heading" && /^slices$/i.test(plain(node).trim())) {
      [slices, closed] = [node.depth!, true];
      continue;
    }
    const words = text.slice(node.position!.start.offset!, node.position!.end.offset!);
    const prose = node.type === "paragraph" ? plain(node).trim() : "";
    if (prose && proposalOnly.test(prose)) continue;
    const label = LABEL.exec(prose)?.[1];
    const first = !closed && lead === null && !!prose && !linkLine(node);
    if (first) [lead, about] = [words, prose];
    const last = written.at(-1);
    if (label) written.push({ label: label[0]!.toUpperCase() + label.slice(1).toLowerCase(), words: words.replace(LABEL_SOURCE, ""), ...(first && { lead: true as const }) });
    else if (first && previous?.type !== "heading") written.push({ label: null, words, lead: true });
    else if (last && !(last.lead && !last.label) && (last.label === null || node.type !== "heading")) last.words += `\n\n${words}`;
    else written.push({ label: null, words });
    previous = node;
  }
  const order = (part: Part) => part.label ? (FIRST.includes(part.label) ? 1 + FIRST.indexOf(part.label) : FIRST.length + 1) : part.lead ? 0 : FIRST.length + 1;
  return { lead, about, parts: written.toSorted((a, b) => order(a) - order(b)) };
}

const EVENT_KINDS = [
  { label: "Approval", icon: BadgeCheck, match: IDEA_APPROVAL },
  { label: "Move", icon: ArrowRight, match: /^(?:moved to |approved(?:[;,]|$)|archived$|brought back from the archive$)/i },
  { label: "Verification", icon: CircleCheck, match: /^(?:claimed a\d+|verified a\d+|independent (?:check|clean rerun)|changed how a\d+ is checked|(?:added|edited|removed) a\d+\b)/i },
  { label: "Assignment", icon: UserRound, match: /^(?:took (?:it|the card)|assigned)\b/i },
  { label: "Created", icon: CirclePlus, match: /^(?:created|proposed|split from)\b/i },
  { label: "Edit", icon: Pencil, match: /^(?:edited the |changed how s\d+|set the |cleared the |estimated |split |merged )/i },
  { label: "Suggestion", icon: MessageSquare, match: /^(?:suggested|accepted|rejected)\b/i },
  { label: "Undo", icon: Undo2, match: /^(?:undid|put back)\b/i },
];
const NOTE = { label: "Note", icon: MessageSquare };

/** The card's whole description, formatted, with nothing behind a click: each labelled part under its own small
 *  heading, in reading order. */
export function CardDescription({ parts }: { parts: readonly Part[] }) {
  const heading = useId();
  if (!parts.length) return null;
  return (
    <section className="board-description" aria-labelledby={heading}>
      <h3 id={heading}>Description</h3>
      {parts.map(({ label, words, lead }, n) => (
        <div key={n} className="board-description-part">
          {label && <h4>{label}</h4>}
          <div className={`board-body board-report${lead ? " board-brief" : ""}`}><Markdown remarkPlugins={markdownPlugins} components={pictures}>{words}</Markdown></div>
        </div>
      ))}
    </section>
  );
}

function eventTitle(text: string): string {
  const words = plainLog(text)
    .replace(/^moved to ([a-z])/, (_, first: string) => `moved to ${first.toUpperCase()}`)
    .replace(/^changed how a\d+ is checked\b[\s\S]*$/, "changed how a check is run")
    .replace(/^Independent clean rerun at \S+: [^\n]+? all exited 0\.[\s\S]*$/, "independent checks passed");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The card's history: a second level, opened in place by a named control. Open, it holds every event, newest
 *  first, by day; an event's exact time and its whole record are in its hovers, never a third level. */
export function CardHistory({ log, chef }: { log: Card["log"]; chef: string }) {
  const [open, setOpen] = useState(false);
  const events = useId();
  const days: { first: number; date: string; events: ReactNode[] }[] = [];
  for (let n = open ? log.length - 1 : -1; n >= 0; n--) {
    const entry = log[n]!;
    const at = new Date(entry.at);
    const { label, icon: Icon } = EVENT_KINDS.find(({ match }) => match.test(entry.text)) ?? NOTE;
    const event = (
      <li key={n}>
        <span className="board-history-icon" data-history-kind={label}><Icon aria-hidden size={14} /></span>
        <div className="board-history-content">
          <div className="board-history-head">
            <strong className="board-history-event" data-tip={entry.text}>{eventTitle(entry.text)}</strong>
            <span data-tip={entry.at}><Age since={at.getTime()} /></span>
          </div>
          <p className="board-meta"><b>{label}</b> · {entry.by === chef ? "You" : entry.by}</p>
        </div>
      </li>
    );
    const date = historyDate.format(at);
    const day = days.at(-1);
    if (day?.date === date) day.events.push(event);
    else days.push({ first: n, date, events: [event] });
  }
  return (
    <section aria-label="Card history" className="board-card-history">
      <h3>History</h3>
      {log.length ? (
        <button type="button" className="board-link board-history-toggle" aria-expanded={open} aria-controls={events} onClick={() => setOpen(!open)}>
          {open ? "Hide history" : `Show history, ${log.length} ${log.length === 1 ? "event" : "events"}`}
        </button>
      ) : <p className="board-none">No events yet.</p>}
      <div id={events} hidden={!open}>
        {days.map(({ first, date, events }) => <div key={first}><h4>{date}</h4><ol className="board-timeline">{events}</ol></div>)}
      </div>
    </section>
  );
}
