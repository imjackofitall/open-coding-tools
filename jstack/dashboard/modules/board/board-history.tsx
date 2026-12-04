import { useId, useState, type ReactNode } from "react";
import type { Card } from "../../core/cards";
import { Age } from "../../core/ui/ui";
import { IDEA_APPROVAL, pressOf, said, stateOf, type Change } from "./history";
import "./board-history.css";

const RECENT = 3;
const historyDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long" });
const cardId = /^([A-Z][A-Z0-9]*-[1-9][0-9]*) /;
const eventKinds = [
  ["Archive", /^(?:archived)\b/],
  ["Restore", /^brought back from the archive\b/],
  ["Approval", IDEA_APPROVAL],
  ["Move", /^(?:moved to |approved(?:[;,]|$))/],
  ["Verification", /^(?:changed how [as]\d+ is checked|(?:claimed|verified|added|edited|removed) a\d+\b|independent (?:check|clean rerun))/i],
  ["Assignment", /^(?:took (?:it|the card)|assigned)\b/],
  ["Split", /^split (?:into|from)\b/],
  ["Merge", /^merged\b/],
  ["Edit", /^(?:edited|set the |cleared the |estimated)\b/],
  ["Suggestion", /^(?:suggested|accepted|rejected)\b/],
  ["Created", /^(?:created|proposed)\b/],
] as const;

// Subject clauses are separated by semicolons outside quoted titles and commands.
const clauses = /; |(?:“[^”]*”|`[^`]*`|[^;“`]|;(?! ))+/g;
const method = /^((?:[A-Z][A-Z0-9]*-[1-9][0-9]* )?changed how [as]\d+ is checked) from (`.*?`|a look|no metric) to (`.*`|a look|no metric)$/;

const metric = (text: string) => text.startsWith("`") ? <pre><code>{text.slice(1, -1)}</code></pre> : text;

export function BoardHistory({ changes, cards, readOnly, onUndo, pending }: { changes: readonly Change[]; cards: readonly Card[]; readOnly: boolean; onUndo: (sha: string) => void; pending: ReadonlyMap<string, string | undefined> }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!changes.length) return <p className="board-none">The executive chef has changed nothing on the board yet.</p>;

  const head = changes[0]?.sha;
  const recent: ReactNode[] = [];
  const days: { key: string; date: string; rows: ReactNode[] }[] = [];
  for (let i = 0; i < (open ? changes.length : Math.min(RECENT, changes.length)); i++) {
    const c = changes[i]!;
    const subject = c.kind === "change" ? c.what : c.aboutWhat;
    const id = cardId.exec(subject)?.[1];
    const card = id ? cards.find((card) => card.id === id) : undefined;
    const kind = c.kind === "undid" ? "Undid" : c.kind === "put back" ? "Put back" :
      eventKinds.find(([, match]) => match.test(subject.replace(cardId, "")))?.[0] ?? "Change";
    const parts = subject.match(clauses);
    const singleMethod = parts?.length === 1 ? method.exec(subject) : null;
    const compact = singleMethod?.[1] ?? subject.replace(clauses, (clause) => clause.replace(method, "$1"));
    const words = said({ ...c, what: compact, aboutWhat: compact }, cards).replace(/^(?:Undid|Put back): /, "");
    const summary = id ? words.replace(/^(?:“.*?”|[A-Z][A-Z0-9]*-[1-9][0-9]*): /, "") : words;
    const movement = kind === "Move" && /^moved to [^,;]+$/.test(summary);
    const badge = kind === "Archive" ? "Archived" : kind === "Restore" ? "Restored" : movement ? `Moved${summary.slice(5)}` : kind;
    const badgeSaysIt = movement || (kind === "Archive" && summary === "archived") || (kind === "Restore" && summary === "brought back from the archive");
    const live = c.live && !(pending.has(c.sha) && pending.get(c.sha) === head);
    const row = (
      <li key={c.sha}>
        <div className="board-change-content">
          <div className="board-change-heading">
            <span className="board-change-badge" data-event={kind}>{badge}</span>
            {id && <span className="board-change-id" title={c.sha.slice(0, 7)}>{id}</span>}
            {card && <strong>{card.title}</strong>}
          </div>
          {!badgeSaysIt && <p className="board-change-summary">{summary.charAt(0).toUpperCase() + summary.slice(1)}</p>}
          <div className="board-change-meta">
            <span title={c.by ?? undefined}>{c.by === null ? "You" : "Chef"}</span>
            <span aria-hidden="true">·</span>
            <Age since={Date.parse(c.at)} />
          </div>
          <details className="board-change-detail">
            <summary>Details</summary>
            <time dateTime={c.at}>{c.at}</time>
            {singleMethod ? (
              <dl><dt>Before</dt><dd>{metric(singleMethod[2]!)}</dd><dt>After</dt><dd>{metric(singleMethod[3]!)}</dd></dl>
            ) : !badgeSaysIt && <p>{subject}</p>}
          </details>
        </div>
        <div className="board-change-action">
          {live ? (
            <button type="button" className="btn small" disabled={readOnly} onClick={() => onUndo(c.sha)}><span>{pressOf(c)}</span></button>
          ) : (
            <span>{stateOf(c)}</span>
          )}
        </div>
      </li>
    );
    if (!open) recent.push(row);
    else {
      const date = historyDate.format(new Date(c.at));
      const day = days.at(-1);
      if (day?.date === date) day.rows.push(row);
      else days.push({ key: c.sha, date, rows: [row] });
    }
  }

  return (
    <div className="board-change-history">
      {changes.length > RECENT && (
        <button type="button" className="board-link board-change-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          {open ? "Show latest 3" : `Show all ${changes.length} changes`}
        </button>
      )}
      <div id={listId}>
        {open ? days.map(({ key, date, rows }) => (
          <div key={key}><h3>{date}</h3><ol className="board-change-list" role="list">{rows}</ol></div>
        )) : <ol className="board-change-list" role="list">{recent}</ol>}
      </div>
    </div>
  );
}
