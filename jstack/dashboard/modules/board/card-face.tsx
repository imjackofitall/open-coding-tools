"use client";

import { ChevronDown, Ellipsis } from "lucide-react";
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Card, canMove, sizeOf, STATUSES, type Status, suggestedChecks } from "../../core/cards";
import { CardAssignee } from "./card-assignee";
import { CHECK_WORD, checkState, doneBlocked, LANE_NAMES, priorityOf, publishedCheck, verificationOf, type VerificationRuns } from "./face";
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
    onChange={(status) => void move(card, status)} />;
}

export function DecisionQueue<T extends { id: string }>({ items, children, initialId }: { items: readonly T[]; children: (item: T) => ReactNode; initialId?: string }) {
  const [cursor, setCursor] = useState(initialId);
  const index = Math.max(0, items.findIndex((item) => item.id === cursor));
  const item = items[index];
  if (!item) return <p className="board-none">Nothing needs you.</p>;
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
  c: Card; runs?: VerificationRuns; parent?: string; current?: boolean; tab?: boolean; compact?: boolean; live?: string | null;
  decision?: string; readOnly?: boolean; onOpen?: (id: string, opener: HTMLElement) => void; onMove?: Move; onMenu?: (card: Card, what: More) => void;
};

export function CardFace({ c, runs, parent, current, tab, compact, live, decision, readOnly = true, onOpen, onMove, onMenu }: CardFaceProps) {
  const pri = priorityOf(c);
  const verification = verificationOf(c, runs);
  const open = (event: MouseEvent<HTMLElement>) => {
    if (!onOpen || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(c.id, event.currentTarget);
  };
  return <li className={`board-card sk${decision ? " needs" : ""}${compact ? "" : " full"}`} data-card data-id={c.id} data-card-kind={c.kind}
    aria-current={current ? "true" : undefined} tabIndex={tab ? 0 : -1} draggable={!readOnly && !c.archived}
    onDragStart={(event) => { event.dataTransfer.setData("text/plain", c.id); event.dataTransfer.effectAllowed = "move"; }}
    onClick={(event) => { if (!(event.target as Element).closest("button, a, .board-menu")) open(event); }}>
    <div className="board-head">
      <code className="board-id" title={c.kind ? `${c.kind === "bug" ? "Bug" : "Security"} card` : undefined}>{c.id}</code>
      {pri && <span className={`board-pri${pri.proposed ? " proposed" : ""}`} aria-label={pri.proposed ? `${pri.p}, proposed` : `Priority ${pri.p}`}>{pri.p}</span>}
      {onMove ? <ColumnPicker card={c} runs={runs} move={onMove} readOnly={readOnly} /> : <span className="board-lane-name board-column">{LANE_NAMES[c.status]}</span>}
      {onMenu && <Menu<More> label={`${c.id} more`} className="board-more"
        options={[
          { value: "id", label: "Copy id" }, { value: "path", label: "Copy path" },
          ...(!readOnly ? [{ value: c.archived ? "unarchive" as const : "archive" as const, label: c.archived ? "Bring back from the archive" : "Archive" }] : []),
        ]} onChange={(value) => onMenu(c, value)} trigger={<Ellipsis aria-hidden size={16} />} />}
    </div>
    <a className="board-title" href={itemHref(c.id)} onClick={open}>
      {c.archived && <><span className="board-archived">Archived</span>{" "}</>}{c.title}
    </a>
    {decision && <p className="board-decision-word">{decision}</p>}
    {c.status === "idea" && c.approvedAt && <p className="board-approved">Approved idea</p>}
    {parent && <p className="board-foot board-parent">Menu <a href={itemHref(parent)}>{parent}</a></p>}
    {live && verification.tone !== "failed" && <p className="board-live" title={live}>{live}</p>}
    {!compact && c.body.trim() && <p className="board-about">{(c.kind ? c.body.replace(/^## Issue\r?\n+/, "") : c.body).trim().split(/\n\s*\n/)[0]}</p>}
    <Progress c={c} runs={runs} verification={verification} />
    <p className="board-foot"><CardAssignee card={c} /><span className="board-area">{c.area}</span>
      {c.estimate && <span className="board-size" title={`${c.estimate.confidence ? "Estimated" : "Sized"} ${sizeOf(c.estimate)}`}>{c.estimate.range.replace("-", "–")}%</span>}
    </p>
  </li>;
}
/** A menu button: its list of choices opens under it. Escape, a choice, a click elsewhere or a scroll closes it.
 *  The list is placed against the window, so a lane that scrolls on its own never clips it. */
export function Menu<T extends string>({
  label,
  value,
  options,
  onChange,
  trigger,
  className = "",
}: { label: string; value?: T; options: { value: T; label: string; reason?: string }[]; onChange: (v: T) => void; trigger?: ReactNode; className?: string }) {
  const [at, setAt] = useState<CSSProperties | null>(null);
  const open = at !== null;
  const box = useRef<HTMLSpanElement>(null);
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
    box.current?.querySelector<HTMLButtonElement>(".board-pop button")?.focus({ preventScroll: true });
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
        <span className="board-pop" role="menu" aria-label={label} style={at ?? undefined}>
          {options.map((o) => (
            <button key={o.value} type="button" role={value === undefined ? "menuitem" : "menuitemradio"} aria-checked={value === undefined ? undefined : o.value === value} aria-disabled={o.reason ? true : undefined} onClick={() => {
              if (o.reason) return;
              setOpen(false);
              box.current?.querySelector("button")?.focus();
              onChange(o.value);
            }}>
              {o.label}{o.reason && <small>{o.reason}</small>}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
/** Exact count and a meter stay on one line, even when individual checks no longer fit. */
function Progress({ c, runs, verification }: { c: Card; runs?: VerificationRuns; verification: ReturnType<typeof verificationOf> }) {
  const total = c.acceptance.length;
  if (!total) return suggestedChecks(c).length ? null : <p className="board-progress">No checks yet</p>;
  const { looks, outcome, passed: count, tone } = verification;
  const stateLabel = outcome === "All checks passed" ? "Checks passed"
    : outcome === "Waiting for independent checks" ? "Waiting for checks"
    : outcome === "Ready for executive chef" ? "Ready for Chef"
    : outcome === "Ready for you to mark Done" ? "Mark Done"
    : outcome === "Recording results automatically…" ? "Recording results…"
    : outcome ?? (count === total ? "Checks passed" : "Waiting for checks");
  const states = c.acceptance.map((i) => checkState(i, publishedCheck(c, i, runs)?.state, looks));
  const density = total > 12 ? "dense" : total > 8 ? "medium" : undefined;
  const grouped = density ? { failed: 0, look: 0, running: 0, passed: 0, waiting: 0 } : null;
  if (grouped) for (const state of states) grouped[state === "queued" ? "waiting" : state]++;
  return (
    <p className="board-progress" data-density={density}>
      <b aria-hidden="true">{count}/{total}</b>
      <span className="board-verify-state" data-state={tone} title={outcome === "All checks passed" ? undefined : outcome ?? undefined}>{stateLabel}</span>
      <span className="board-meter" role="img" aria-label={`${count} of ${total} checks passed`}>
        {density !== "dense" && (
          <span className="board-segs">
            {c.acceptance.map((i, n) => {
              const state = states[n]!;
              return <i key={i.id} data-state={state} data-tip={`${i.text}: ${CHECK_WORD[state]}`} />;
            })}
          </span>
        )}
        {grouped && (
          <span className="board-segs aggregate">
            {Object.entries(grouped).map(([state, num]) => num > 0 && <i key={state} data-state={state} style={{ flexGrow: num }} />)}
          </span>
        )}
      </span>
    </p>
  );
}
