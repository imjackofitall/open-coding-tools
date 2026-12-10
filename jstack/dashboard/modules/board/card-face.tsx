"use client";

import { ChevronDown, CircleAlert, Ellipsis, type LucideIcon, SignalHigh, SignalLow, SignalMedium } from "lucide-react";
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Card, canMove, type Priority, PRIORITIES, sizeOf, STATUSES, type Status, suggestedChecks } from "../../core/cards";
import { CardAssignee, SliceCook } from "./card-assignee";
import { readingOf } from "./card-reading";
import { CHECK_WORD, checkState, doneBlocked, LANE_NAMES, priorityOf, publishedCheck, STATE_NAMES, type Verification, verificationOf, type VerificationRuns } from "./face";
import { Progress, type Segment } from "./progress";
import { itemHref } from "./work-items-view";
import "./board.css";

export type Move = (card: Card, to: Status | undefined) => Promise<void>;
export type More = "id" | "path" | "archive" | "unarchive";

export function ColumnPicker({ card, runs, move, readOnly }: { card: Card; runs?: VerificationRuns; move: Move; readOnly: boolean }) {
  const reason = (status: Status) => status === card.status ? "Current column" : card.archived ? "Archived"
    : (status === "done" ? doneBlocked(card, runs)
      : canMove(card, status, { kind: "human", name: card.owner })) ?? (readOnly ? "Read only" : null);
  return <Menu<Status> label="Move to column" className="board-column" value={card.status}
    options={STATUSES.map((status) => ({ value: status, label: LANE_NAMES[status], reason: reason(status) ?? undefined }))}
    onChange={(status) => void move(card, status)} trigger={<StatePill status={card.status} />} />;
}

/** A work item's state as the prototypes' pill says it: "Idea", "Ready", "Doing", with the mark that it opens. */
export const StatePill = ({ status }: { status: Status }) => <><span className="board-menu-value">{STATE_NAMES[status]}</span><span aria-hidden="true">▾</span></>;

export function DecisionQueue<T extends { id: string }>({ items, children, initialId }: { items: readonly T[]; children: (item: T) => ReactNode; initialId?: string }) {
  const [cursor, setCursor] = useState(initialId);
  const index = Math.max(0, items.findIndex((item) => item.id === cursor));
  const item = items[index];
  if (!item) return <p className="board-none">Nothing needs the executive chef.</p>;
  return <>
    {items.length > 1 && <div className="board-decision-pager" aria-label="Decisions" role="group">
      <button type="button" className="board-tool" aria-label="Previous decision" disabled={index === 0} onClick={() => setCursor(items[index - 1]?.id)}>‹</button>
      <span aria-live="polite">{index + 1}/{items.length}</span>
      <button type="button" className="board-tool" aria-label="Next decision" disabled={index === items.length - 1} onClick={() => setCursor(items[index + 1]?.id)}>›</button>
    </div>}
    <ul className="board-decision-card">{children(item)}</ul>
  </>;
}

export type CardFaceProps = {
  c: Card; runs?: VerificationRuns; parent?: string; blockedBy?: readonly string[]; cooks?: readonly string[]; current?: boolean; tab?: boolean;
  compact?: boolean; live?: string | null; decision?: string; readOnly?: boolean; onOpen?: (id: string, opener: HTMLElement) => void;
  onMove?: Move; onMenu?: (card: Card, what: More) => void; onPriority?: SetPriority;
};

/** A card's More menu: copy its id or path, and for the owner, archive it or bring it back. */
export function CardMore({ c, readOnly, onMenu }: { c: Card; readOnly: boolean; onMenu: (card: Card, what: More) => void }) {
  return <Menu<More> label={`${c.id} more`} className="board-more"
    options={[
      { value: "id", label: "Copy id" }, { value: "path", label: "Copy path" },
      ...(!readOnly ? [{ value: c.archived ? "unarchive" as const : "archive" as const, label: c.archived ? "Bring back from the archive" : "Archive" }] : []),
    ]} onChange={(value) => onMenu(c, value)} trigger={<Ellipsis aria-hidden size={16} />} />;
}

// Requirement: R-PPUI-14 A card's priority is a coloured badge wherever it is shown, and the badge sets it
// The Kanban face, the List row, the Dependency map and the open card SHALL show a card's priority as one badge, an
// icon and a word (P0 Urgent, P1 High, P2 Medium, P3 Low) on Sketchbook's colour for it. A priority only proposed in
// the card's words SHALL show the same badge, outlined. With none, the open card SHALL show a faint No priority
// badge and a face a faint dashed mark. On a face and the open card, the badge SHALL open a menu of Urgent, High,
// Medium, Low and No priority that sets it, for the owner only.
// Relied on: R-PPUI-14 a card's priority shows as a coloured badge with its word
// Relied on: R-PPUI-14 a proposed priority shows the same badge, outlined
// Relied on: R-PPUI-14 the opened card's header badge has its colour and its word
// Relied on: R-PPUI-14 the badge opens the priorities, on a face and in the open card, and only the owner may choose
// Relied on: R-PPUI-14 a card with no priority shows a faint mark that opens the priorities
export const PRIORITY_MARKS: Record<Priority, { word: string; Icon: LucideIcon }> = {
  P0: { word: "Urgent", Icon: CircleAlert }, P1: { word: "High", Icon: SignalHigh },
  P2: { word: "Medium", Icon: SignalMedium }, P3: { word: "Low", Icon: SignalLow },
};

/** A card's priority as Linear and Jira show it; its colour is the design's `.priority-badge`. Proposed, not yet the
 *  chef's: outlined, and its name and tip say so. No priority, no badge. */
export function PriorityBadge({ c }: { c: Card }) {
  const pri = priorityOf(c);
  if (!pri) return null;
  const { word, Icon } = PRIORITY_MARKS[pri.p];
  const label = `${pri.proposed ? "Proposed priority" : "Priority"} ${pri.p}: ${word}`;
  return <span className={`priority-badge${pri.proposed ? " proposed" : ""}`} role="img" data-priority={pri.p} aria-label={label} title={label}>
    <Icon aria-hidden />{word}
  </span>;
}

export type SetPriority = (card: Card, priority: Priority | null) => void;
const NONE = "none";

/** The priority badge as Linear has it, a button: it opens Urgent, High, Medium, Low and No priority, each with its
 *  icon, and sets the one chosen. With no priority, a faint dashed badge, with its words where there is room. Read
 *  only, the menu says why each is refused. */
export function PriorityMenu({ c, readOnly, onSet, words = true }: { c: Card; readOnly: boolean; onSet: SetPriority; words?: boolean }) {
  const reason = readOnly ? "Read only" : undefined;
  return <Menu<Priority | typeof NONE> label="Priority" className="board-priority" value={c.priority ?? NONE}
    options={[...PRIORITIES.map((p) => {
      const { word, Icon } = PRIORITY_MARKS[p];
      return { value: p, label: word, icon: <Icon aria-hidden size={14} />, reason };
    }), { value: NONE, label: "No priority", icon: <Ellipsis aria-hidden size={14} />, reason }]}
    onChange={(p) => { const to = p === NONE ? null : p; if (to !== (c.priority ?? null)) onSet(c, to); }}
    trigger={priorityOf(c) ? <PriorityBadge c={c} />
      : <span className="priority-badge none" title="No priority"><Ellipsis aria-hidden />{words && "No priority"}</span>} />;
}

// Requirement: R-PPUI-15 A card face says what the card is for
// Under its title, a Kanban face and a List row SHALL show the first prose paragraph of the card's description, at
// most two lines (one in Compact) and never its menu link, a heading, its slices or a line that only proposes a
// priority, before its menu, blockers and checks. Its foot names who has the card, never its area.
// Relied on: R-PPUI-15 a face leads with its first prose paragraph, before its menu, blockers and checks
// Relied on: R-PPUI-15 a face skips a line that only proposes a priority
// Relied on: R-PPUI-15 a face names who has the card and never its area
export function CardFace({ c, runs, parent, blockedBy, cooks, current, tab, compact, live, decision, readOnly = true, onOpen, onMove, onMenu, onPriority }: CardFaceProps) {
  const verification = verificationOf(c, runs);
  const about = useMemo(() => readingOf(c.body).about, [c.body]);
  const open = (event: MouseEvent<HTMLElement>) => {
    if (!onOpen || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(c.id, event.currentTarget);
  };
  return <li className={`board-card sk${decision ? " needs" : ""}`} data-card data-id={c.id} data-card-kind={c.kind}
    aria-current={current ? "true" : undefined} tabIndex={tab ? 0 : -1} draggable={!readOnly && !c.archived}
    onDragStart={(event) => { event.dataTransfer.setData("text/plain", c.id); event.dataTransfer.effectAllowed = "move"; }}
    onClick={(event) => { if (!(event.target as Element).closest("button, a, .board-menu")) open(event); }}>
    {/* The id, priority and state on one line at Play Pen's pane size; More sits beside the title to leave them room. */}
    <div className="board-head">
      <code className="board-id" title={c.kind ? `${c.kind.charAt(0).toUpperCase()}${c.kind.slice(1)} card` : undefined}>{c.id}</code>
      {onPriority ? <PriorityMenu c={c} readOnly={readOnly} onSet={onPriority} words={false} /> : <PriorityBadge c={c} />}
      {onMove ? <ColumnPicker card={c} runs={runs} move={onMove} readOnly={readOnly} /> : <span className="board-lane-name board-column">{LANE_NAMES[c.status]}</span>}
    </div>
    <div className="board-title-row">
      <a className="board-title" href={itemHref(c.id)} onClick={open}>
        {c.archived && <><span className="board-archived">Archived</span>{" "}</>}{c.title}
      </a>
      {onMenu && <CardMore c={c} readOnly={readOnly} onMenu={onMenu} />}
    </div>
    {about && <p className={`board-about${compact ? " one-line" : ""}`}>{about}</p>}
    {decision && <p className="board-decision-word">{decision}</p>}
    {c.status === "idea" && c.approvedAt && <p className="board-approved">Approved idea</p>}
    {parent && <p className="board-foot board-parent">Menu <a href={itemHref(parent)}>{parent}</a></p>}
    {blockedBy?.length ? <p className="board-blocked">Blocked by {blockedBy.join(", ")}</p> : null}
    {live && verification.tone !== "failed" && <p className="board-live" title={live}>{live}</p>}
    <CheckProgress c={c} runs={runs} verification={verification} />
    {/* Each slice's cook, as the prototypes draw it; with none on the line, whoever holds the card, by name. Never
        the area: it tells the chef nothing about the card. */}
    {cooks?.map((slice) => <p key={slice} className="board-foot board-cook"><SliceCook card={c} slice={slice} /></p>)}
    {(!cooks?.length && c.agent) || (!compact && c.estimate) ? <p className="board-foot">{!cooks?.length && <CardAssignee card={c} />}
      {!compact && c.estimate && <span className="board-size" title={`${c.estimate.confidence ? "Estimated" : "Sized"} ${sizeOf(c.estimate)}`}>{c.estimate.range.replace("-", "–")}%</span>}
    </p> : null}
  </li>;
}
/** A menu button: its list of choices opens under it. Escape, a choice, a click elsewhere or a scroll closes it.
 *  The list uses the top layer so neither scrolling lanes nor other cards clip it. */
export function Menu<T extends string>({
  label,
  value,
  options,
  onChange,
  trigger,
  className = "",
}: { label: string; value?: T; options: { value: T; label: string; icon?: ReactNode; reason?: string }[]; onChange: (v: T) => void; trigger?: ReactNode; className?: string }) {
  const [at, setAt] = useState<CSSProperties | null>(null);
  const open = at !== null;
  const box = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLSpanElement>(null);
  const anchor = useRef<DOMRect | null>(null);
  const setOpen = (on: boolean) => {
    const r = box.current?.getBoundingClientRect();
    if (!on || !r) return setAt(null);
    anchor.current = r;
    const below = innerHeight - r.bottom - 12;
    const edge = { left: Math.max(8, Math.min(r.left, innerWidth - 224)) };
    setAt(below < 160 && r.top > below
      ? { ...edge, bottom: innerHeight - r.top + 4, maxHeight: r.top - 12 }
      : { ...edge, top: r.bottom + 4, maxHeight: below });
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setAt(null);
    const moved = (e: Event) => {
      if (box.current?.contains(e.target as Node)) return;
      const r = box.current?.getBoundingClientRect();
      if (!r || r.top !== anchor.current?.top || r.left !== anchor.current?.left) setAt(null);
    };
    const resized = () => setAt(null);
    const menu = popup.current!;
    if (!menu.matches(":popover-open")) menu.showPopover();
    menu.querySelector("button")?.focus({ preventScroll: true });
    addEventListener("pointerdown", away);
    addEventListener("scroll", moved, true);
    addEventListener("resize", resized);
    return () => (removeEventListener("pointerdown", away), removeEventListener("scroll", moved, true), removeEventListener("resize", resized));
  }, [open]);
  const current = options.find((o) => o.value === value)?.label ?? label;
  return (
    <span
      className={`board-menu ${className}`}
      ref={box}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          box.current?.querySelector("button")?.focus();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const items = Array.from(box.current?.querySelectorAll<HTMLButtonElement>(".board-pop button") ?? []);
          const n = items.indexOf(e.target as HTMLButtonElement);
          items[e.key === "ArrowDown" ? (n + 1) % items.length : n <= 0 ? items.length - 1 : n - 1]?.focus();
        }
      }}
    >
      <button type="button" className="board-tool" aria-haspopup="menu" aria-expanded={open} aria-label={value === undefined ? label : `${label}: ${current}`} onClick={() => setOpen(!open)}>
        {trigger ?? (
          <>
            <span className="board-menu-value">{current}</span> <ChevronDown aria-hidden size={12} strokeWidth={2.4} />
          </>
        )}
      </button>
      {open && (
        <span ref={popup} popover="manual" className="board-pop" role="menu" aria-label={label} style={at ?? undefined}>
          {options.map((o) => (
            <button key={o.value} type="button" role={value === undefined ? "menuitem" : "menuitemradio"} aria-checked={value === undefined ? undefined : o.value === value} aria-disabled={o.reason ? true : undefined} onClick={() => {
              if (o.reason) return;
              setOpen(false);
              box.current?.querySelector("button")?.focus();
              onChange(o.value);
            }}>
              {o.icon}{o.label}{o.reason && <small>{o.reason}</small>}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
export function CheckProgress({ c, runs, verification }: { c: Card; runs?: VerificationRuns; verification: Verification }) {
  const total = c.acceptance.length;
  if (!total) return suggestedChecks(c).length ? null : <p className="board-progress">No checks yet</p>;
  const { looks, outcome, passed: count, tone } = verification;
  const stateLabel = outcome === "All checks passed" ? "Checks passed"
    : outcome === "Waiting for independent checks" ? "Waiting for checks"
    : outcome === "Ready for executive chef" ? "Ready for Chef"
    : outcome === "Ready for you to mark Done" ? "Mark Done"
    : outcome === "Recording results automatically…" ? "Recording results…"
    : outcome ?? (count === total ? "Checks passed" : "Waiting for checks");
  const segments = c.acceptance.map((item): Segment => {
    const state = checkState(item, publishedCheck(c, item, runs)?.state, looks);
    return { id: item.id, state, tip: `${item.text}: ${CHECK_WORD[state]}` };
  });
  return <Progress count={count} label={stateLabel} summary={`${count} of ${total} checks passed`} segments={segments}
    tone={tone} title={outcome === "All checks passed" ? undefined : outcome ?? undefined} />;
}
