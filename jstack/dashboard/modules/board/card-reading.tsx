import { ArrowRight, BadgeCheck, CircleCheck, CirclePlus, MessageSquare, Pencil, Undo2, UserRound } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Card } from "../../core/cards";
import { Age } from "../../core/ui/ui";
import { plainLog } from "./face";
import { IDEA_APPROVAL } from "./history";
import "./card-reading.css";

const BRIEF_LENGTH = 320;
const RECENT = 3;
const historyDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long" });
const markdown = [remarkGfm];
const firstBlock = (text: string) => text.split(/\n[^\S\n]*\n/, 1)[0]!;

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

export function CardBrief({ body }: { body: string }) {
  const brief = firstBlock(body.trim());
  if (!brief) return null;
  return <div className={`board-body board-brief${brief.length > BRIEF_LENGTH ? " trimmed" : ""}`}><Markdown remarkPlugins={markdown}>{brief}</Markdown></div>;
}

export function CardDescription({ body }: { body: string }) {
  const text = body.trim();
  const brief = firstBlock(text);
  if (brief === text && brief.length <= BRIEF_LENGTH) return null;
  return (
    <details className="board-reading-disclosure board-description">
      <summary>Read full description</summary>
      <div className="board-body"><Markdown remarkPlugins={markdown}>{text}</Markdown></div>
    </details>
  );
}

function eventTitle(text: string): string {
  const words = plainLog(text)
    .replace(/^moved to ([a-z])/, (_, first: string) => `moved to ${first.toUpperCase()}`)
    .replace(/^changed how a\d+ is checked\b[\s\S]*$/, "changed how a check is run")
    .replace(/^Independent clean rerun at \S+: [^\n]+? all exited 0\.[\s\S]*$/, "independent checks passed");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function CardHistory({ log, chef }: { log: Card["log"]; chef: string }) {
  const [open, setOpen] = useState(false);
  const olderId = useId();
  const recent: ReactNode[] = [];
  const days: { first: number; date: string; events: ReactNode[] }[] = [];
  const split = Math.max(0, log.length - RECENT);
  for (let n = log.length - 1; n >= (open ? 0 : split); n--) {
    const entry = log[n]!;
    const at = new Date(entry.at);
    const { label, icon: Icon } = EVENT_KINDS.find(({ match }) => match.test(entry.text)) ?? NOTE;
    const event = (
      <li key={n}>
        <span className="board-history-icon" data-history-kind={label}><Icon aria-hidden size={14} /></span>
        <div className="board-history-content">
          <div className="board-history-head">
            <strong className="board-history-event">{eventTitle(entry.text)}</strong>
            <Age since={at.getTime()} />
          </div>
          <p className="board-meta"><b>{label}</b> · {entry.by === chef ? "You" : entry.by}</p>
          <details className="board-reading-disclosure board-event-detail">
            <summary>Details</summary>
            <p className="board-meta"><time dateTime={entry.at}>{entry.at}</time></p>
            <p>{entry.text}</p>
          </details>
        </div>
      </li>
    );
    if (n >= split) recent.push(event);
    else {
      const date = historyDate.format(at);
      const day = days.at(-1);
      if (day?.date === date) day.events.push(event);
      else days.push({ first: n, date, events: [event] });
    }
  }
  return (
    <section aria-label="Card history" className="board-card-history">
      <h3>Card history</h3>
      {recent.length ? <ol className="board-timeline">{recent}</ol> : <p className="board-none">No events yet.</p>}
      {split > 0 && (
        <>
          <button type="button" className="board-link board-history-toggle" aria-expanded={open} aria-controls={olderId} onClick={() => setOpen(!open)}>
            {open ? "Show latest 3" : `Show all ${log.length} events`}
          </button>
          <div id={olderId} hidden={!open}>
            {days.map(({ first, date, events }) => <div key={first}><h4>{date}</h4><ol className="board-timeline">{events}</ol></div>)}
          </div>
        </>
      )}
    </section>
  );
}
