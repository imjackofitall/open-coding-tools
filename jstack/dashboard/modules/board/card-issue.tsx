// An opened card's context fields, beside its words as Jira's and Linear's issue views have them (R-PPUI-16).
import { type FormEvent, type ReactNode, useId, useState } from "react";
import type { Written } from "../../core/contract";
import { type Card, sizeOf } from "../../core/cards";
import { Age } from "../../core/ui/ui";
import { CardAssignee } from "./card-assignee";
import { PriorityMenu } from "./card-face";
import { checkState, proposer, publishedCheck, STATE_NAMES, verificationOf, type VerificationRuns } from "./face";
import { itemHref } from "./work-items-view";
import "./card-issue.css";

export type Act = (action: string, input: Record<string, unknown>) => Promise<Written>;

const day = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium" });

// Requirement: R-PPUI-16 An opened card's context fields sit beside its words, the ones that matter in view
// Beside the card's words SHALL sit its context fields: state, priority, who has it, what blocks it and Done when
// (how many checks pass, with a bar) always in view, and menu, size, owner, area, created and updated under one Show
// more. A field with no value MUST NOT be shown. Priority is one badge that opens the priority picker; the size's
// reasoning is in its hover.
// Relied on: R-PPUI-16 the context fields that matter show without a click, the rest under Show more
// Relied on: R-PPUI-16 the context fields name who has the card, and hide a field with no value
// Relied on: R-PPUI-16 a check's title leaves its requirement to a chip

/** A check's words as its title reads, and the requirement it names at its end, such as "R-JSTK-38 core", for a
 *  chip after it. Pure. */
export function checkWords(text: string): { title: string; requirement: string | null } {
  const named = /^([\s\S]*?)\s*\(((?:[A-Z][A-Z0-9]*-)+\d+\b[^()]*)\)\s*$/.exec(text);
  return named ? { title: named[1]!, requirement: named[2]! } : { title: text, requirement: null };
}

export function CardProperties({ c, chef, runs, menu, blockers, cards, act, readOnly }: {
  c: Card; chef: string; runs?: VerificationRuns; menu?: { id: string; title: string }; blockers: readonly string[];
  cards: ReadonlyMap<string, Card>; act: Act; readOnly: boolean;
}) {
  const heading = useId();
  const rest = useId();
  const [more, setMore] = useState(false);
  const by = proposer(c);
  const { looks, passed } = verificationOf(c, runs);
  return (
    <aside className="board-properties" aria-labelledby={heading}>
      <h3 id={heading}>Details</h3>
      <dl>
        <Row term="State">{STATE_NAMES[c.status]}</Row>
        <Row term="Priority"><PriorityMenu c={c} readOnly={readOnly} onSet={(_, priority) => void act("priority", { priority })} /></Row>
        {c.agent && <Row term="Who has it"><CardAssignee card={c} prefix={by ? "Proposed by " : ""} /></Row>}
        {blockers.length > 0 && <Row term="Blocked by">
          <ul className="board-prop-list">
            {blockers.map((id) => {
              const card = cards.get(id);
              return (
                <li key={id}>
                  <a className="board-prop-item" href={itemHref(id)}>
                    <code className="board-id">{id}</code>{card && <span className="board-state">{STATE_NAMES[card.status]}</span>}
                    <span className="board-prop-title">{card?.title ?? "Not found"}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </Row>}
        {c.acceptance.length > 0 && <Row term="Done when">
          <span>{passed} of {c.acceptance.length} checks passed</span>
          <span className="board-verification-meter" aria-hidden="true">
            {c.acceptance.map((i) => <span key={i.id} data-state={checkState(i, publishedCheck(c, i, runs)?.state, looks)} />)}
          </span>
        </Row>}
      </dl>
      <button type="button" className="board-link board-more" aria-expanded={more} aria-controls={rest} onClick={() => setMore(!more)}>{more ? "Show less" : "Show more"}</button>
      <dl id={rest} hidden={!more}>
        {menu && <Row term="Menu"><a className="board-prop-item" href={itemHref(menu.id)}><code className="board-id">{menu.id}</code><span className="board-prop-title">{menu.title}</span></a></Row>}
        {(c.estimate || !readOnly) && <Row term="Size"><Size c={c} chef={chef} act={act} readOnly={readOnly} /></Row>}
        {c.owner && c.owner !== c.agent && <Row term="Owner">{c.owner === chef ? "You" : c.owner}</Row>}
        {c.area && <Row term="Area">{c.area}</Row>}
        {!Number.isNaN(Date.parse(c.created)) && <Row term="Created"><When at={c.created} /></Row>}
        {!Number.isNaN(Date.parse(c.updated)) && <Row term="Updated"><When at={c.updated} /></Row>}
      </dl>
    </aside>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return <div><dt>{term}</dt><dd>{children}</dd></div>;
}

function When({ at }: { at: string }) {
  const time = Date.parse(at);
  return <span>{day.format(time)} · <Age since={time} /></span>;
}

/** The card's size: the agent's estimate, its reasoning in the hover, never asked of the chef. He may change it;
 *  then it is his. */
function Size({ c, chef, act, readOnly }: { c: Card; chef: string; act: Act; readOnly: boolean }) {
  const e = c.estimate;
  const [to, setTo] = useState<string | null>(null);
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    if (to?.trim() && (await act("estimate", { range: to.trim() })).ok) setTo(null);
  };
  if (to !== null)
    return (
      <form className="board-add" onSubmit={save}>
        <label className="field">
          <span className="lbl">Size in % of your week</span>
          <span className="wrap">
            <input value={to} autoFocus autoComplete="off" spellCheck={false} placeholder="0.3-0.7" onChange={(ev) => setTo(ev.target.value)} />
          </span>
        </label>
        <p className="board-actions">
          <button type="submit" className="btn small primary" disabled={!to.trim()}><span>Save</span></button>
          <button type="button" className="btn small ghost board-close" onClick={() => setTo(null)}><span>Cancel</span></button>
        </p>
      </form>
    );
  const tip = e && (e.confidence ? `${e.by} estimates it, confidence ${e.confidence} of 5: ${e.why}` : `${e.by === chef ? "You" : e.by} set it.`);
  return (
    <span className="board-prop-size">
      {e ? <span data-tip={tip}>{sizeOf(e)}</span> : "Not estimated yet"}
      {!readOnly && <button type="button" className="board-link" onClick={() => setTo(e?.range ?? "")}>Change</button>}
    </span>
  );
}
