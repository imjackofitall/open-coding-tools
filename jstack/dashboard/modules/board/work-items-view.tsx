import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ArrowLeft, Copy, X } from "lucide-react";
import type { Card, Status } from "../../core/cards";
import { CardAssignee } from "./card-assignee";
import { CardBrief } from "./card-reading";
import { cardIdOf, COOK_WORD, LANE_NAMES, matches, VERDICT_WORD, wordsOf } from "./face";
import type { Line } from "./line";
import { menuLane, menuNeedsApproval } from "./menu-lane";
import { Progress, type Segment } from "./progress";
import type { WorkCard, WorkMenu, WorkSlice } from "./work-items";
import "./work-items.css";

type MenuItem = Omit<WorkMenu, "cards"> & { kind: "Menu"; lane: Status; cards: CardItem[] };
type CardItem = WorkCard & { kind: "Card"; menu: WorkMenu; live?: Card; deferred: boolean };
type SliceItem = WorkSlice & { kind: "Slice"; parent: CardItem };
export type WorkItem = MenuItem | CardItem | SliceItem;
type IndexedWork = { items: MenuItem[]; byId: Map<string, WorkItem>; cardsById: Map<string, Card>; ids: string[] };

export function indexWork(menus: readonly WorkMenu[], cards: readonly Card[]): IndexedWork {
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const byId = new Map<string, WorkItem>();
  const items = menus.map((menu): MenuItem => {
    const item: MenuItem = { ...menu, kind: "Menu", lane: menuLane(menu, cards), cards: [] };
    byId.set(item.id, item);
    for (const declaration of menu.cards) {
      const live = cardsById.get(declaration.id);
      const card: CardItem = { ...declaration, title: live?.title ?? declaration.title, kind: "Card", menu, live, deferred: menu.approved && live?.status === "idea" };
      item.cards.push(card);
      byId.set(card.id, card);
      for (const slice of card.slices) byId.set(slice.id, { ...slice, kind: "Slice", parent: card });
    }
    return item;
  });
  return { items, byId, cardsById, ids: [...new Set([...byId.keys(), ...cardsById.keys()])] };
}

export const itemHref = (id: string) => `#board/${encodeURIComponent(id)}`;
export const itemMatches = (item: { id: string; title: string }, words: readonly string[]) => {
  const text = `${item.id}\n${item.title}`.toLowerCase();
  return words.every((word) => text.includes(word));
};

export function exactWorkId(text: string, ids: readonly string[]) {
  const term = text.trim().toLowerCase();
  return ids.find((id) => id.toLowerCase() === term) ?? cardIdOf(text, ids);
}

export function findWorkItems(text: string, work: IndexedWork) {
  const terms = wordsOf(text);
  const found: { id: string; title: string; kind: WorkItem["kind"] }[] = [];
  if (!terms.length) return found;
  const exact = exactWorkId(text, work.ids);
  if (exact) {
    const item = work.byId.get(exact);
    const card = work.cardsById.get(exact);
    if (item) found.push(item);
    else if (card) found.push({ id: card.id, title: card.title, kind: "Card" });
    return found;
  }
  for (const item of work.byId.values()) {
    const live = item.kind === "Card" ? item.live : undefined;
    if (live ? matches(live, terms) : itemMatches(item, terms)) found.push(item);
  }
  for (const c of work.cardsById.values()) {
    if (!work.byId.has(c.id) && matches(c, terms)) found.push({ id: c.id, title: c.title, kind: "Card" });
  }
  return found;
}

const menuState = (menu: MenuItem) => menu.approved ? "Approved" : menuNeedsApproval(menu) ? "Awaiting approval" : "Idea";
const cardState = (card: CardItem) => card.live?.archived ? "Archived" : card.deferred ? "Blocked" : card.live ? LANE_NAMES[card.live.status] : card.menu.approved ? "Upcoming" : "Proposed";
const slicesCount = (n: number) => `${n} ${n === 1 ? "slice" : "slices"}`;
const cardsCount = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;

// Requirement: BOARD-12 Menu, Card and Slice each have a distinct Sketchbook top bar
// Scenario: WHEN the List shows all three kinds THEN every kind has its own pastel bar.
// Relied on: BOARD-12 each work item kind renders its own Sketchbook top bar
const topBarColour = { Menu: "var(--apricot)", Card: "var(--board-card-top-bar)", Slice: "var(--lilac)" };

function WorkTopBar({ kind }: { kind: WorkItem["kind"] }) {
  return <span className="board-work-top-bar" aria-hidden="true" style={{ backgroundColor: topBarColour[kind] }} />;
}

type OpenItem = (id: string, opener: HTMLElement) => void;

function ItemLink({ item, current, children, onOpen }: {
  item: { id: string; title: string }; current?: string | null; children?: ReactNode; onOpen?: OpenItem;
}) {
  return <a href={itemHref(item.id)} data-work-link={item.id} aria-current={item.id === current ? "true" : undefined}
    onClick={onOpen && ((e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      onOpen(item.id, e.currentTarget);
    })}>{children ?? item.title}</a>;
}

export function MenuTile({ item, tab, current, decision, onOpen }: {
  item: MenuItem; tab: boolean; current: boolean; decision?: string; onOpen?: (id: string, opener: HTMLElement) => void;
}) {
  const count = item.cards.length;
  let done = 0;
  const segments = item.approved && count ? item.cards.map((card): Segment => {
    const complete = card.live?.status === "done";
    if (complete) done++;
    return { id: card.id, state: complete ? "passed" : "waiting", tip: `${card.title}: ${cardState(card)}` };
  }) : null;
  return (
    <li>
      <a className="board-card board-menu-tile sk" href={itemHref(item.id)} draggable={false} data-card data-id={item.id} data-work-link={item.id}
        tabIndex={tab ? 0 : -1} aria-current={current ? "true" : undefined}
        onClick={(event) => {
          if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(item.id, event.currentTarget);
        }}>
        <WorkTopBar kind={item.kind} />
        <span className="board-head"><code className="board-id">{item.id}</code></span>
        <span className="board-title">{item.title}</span>
        {decision && <span className="board-decision-word">{decision}</span>}
        {!decision && !segments && item.described && item.implementation && <span className="board-about">Implementation {item.approved ? "approved" : "awaiting approval"}</span>}
        {segments ? <Progress count={done} label="Cards done" summary={`${done} of ${cardsCount(count)} done`} segments={segments} />
          : count > 0 && <span className="board-foot">{count} proposed {count === 1 ? "card" : "cards"} · {slicesCount(item.cards.reduce((n, c) => n + c.slices.length, 0))}</span>}
      </a>
    </li>
  );
}

function Branch({ item, kind, status, current, initiallyOpen, card, onOpen, children }: {
  item: { id: string; title: string }; kind: WorkItem["kind"]; status: string; current: string | null;
  initiallyOpen?: boolean; card?: Card; onOpen?: OpenItem; children?: ReactNode;
}) {
  const [choice, setChoice] = useState<{ current: string | null; open: boolean }>();
  const open = choice?.current === current ? choice.open : initiallyOpen ?? false;
  return (
    <li>
      <div className="board-tree-row" data-card-kind={card?.kind}>
        <WorkTopBar kind={kind} />
        {children && (
          <button type="button" className="board-tree-toggle" aria-label={`Toggle children of ${item.id}`} aria-expanded={open} aria-controls={`board-children-${item.id}`} onClick={() => setChoice({ current, open: !open })}>›</button>
        )}
        <ItemLink item={item} current={current} onOpen={onOpen}>
          <code title={item.id}>{item.id}</code>{" "}<b title={item.title}>{item.title}</b>
        </ItemLink>
        <span className="board-tree-state" title={status}>{status}</span>
        {card?.agent && <span className="board-tree-assignee" title={card.agent}>{card.agent}</span>}
      </div>
      {children && <ul id={`board-children-${item.id}`} hidden={!open}>{open && children}</ul>}
    </li>
  );
}

export function WorkTree({ items, current, searching, visibleCards, ordinary = [], onOpen }: {
  items: MenuItem[]; current: string | null; searching: boolean; visibleCards?: ReadonlyMap<string, Card>;
  ordinary?: readonly Card[]; onOpen?: OpenItem;
}) {
  return (
    <>
    <div className="board-tree-row board-tree-heading" aria-hidden="true"><span>Work</span><span className="board-tree-state">Status</span><span className="board-tree-assignee">Assignee</span></div>
    <ul className="board-tree" aria-label="Menus, cards and slices">
      {items.map((menu) => {
        const children = menu.cards.filter((card) => !visibleCards || !card.live || card.deferred || visibleCards.has(card.id));
        return <Branch key={menu.id} item={menu} kind="Menu" status={menuState(menu)} current={current} initiallyOpen onOpen={onOpen}>
          {children.length ? children.map((card) => (
            <Branch key={card.id} item={card} kind="Card" status={cardState(card)} current={current} card={card.live} onOpen={onOpen}
              initiallyOpen={searching || current === card.id || card.slices.some((slice) => slice.id === current)}>
              {card.slices.length ? card.slices.map((slice) => (
                <Branch key={slice.id} item={slice} kind="Slice" status={slice.phase} current={current} onOpen={onOpen} />
              )) : null}
            </Branch>
          )) : null}
        </Branch>;
      })}
      {ordinary.map((card) => (
        <Branch key={card.id} item={card} kind="Card" status={card.archived ? "Archived" : LANE_NAMES[card.status]}
          current={current} card={card} onOpen={onOpen} />
      ))}
    </ul>
    </>
  );
}

function WorkRow({ item, kind, meta }: { item: { id: string; title: string }; kind: WorkItem["kind"]; meta: string }) {
  return <li><ItemLink item={item}><WorkTopBar kind={kind} /><b>{item.title}</b><span className="board-work-meta"><code>{item.id}</code> · {meta}</span></ItemLink></li>;
}

function sliceActivity(id: string, line: Line | null) {
  const cook = line?.cooks.ok ? line.cooks.value.find((row) => row.name === id) : undefined;
  const plate = line?.plates.ok ? line.plates.value.find((row) => row.slice === id) : undefined;
  return { cook, plate, status: plate ? VERDICT_WORD[plate.verdict] : cook ? COOK_WORD[cook.state] : "No activity recorded" };
}

function MenuId({ id }: { id: string }) {
  const [message, setMessage] = useState("");
  return <>
    <button type="button" className="board-id board-copy-id" aria-label={`Copy menu ID ${id}`} onClick={async () => {
      try {
        await navigator.clipboard.writeText(id);
        setMessage("Copied");
      } catch {
        setMessage("Couldn’t copy");
      }
    }}><span translate="no">{id}</span><Copy aria-hidden size={14} /></button>
    <span role="status">{message}</span>
  </>;
}

export function WorkItemHeader({ item, titleRef, onBack, onClose, menuCards, toggleMenuCards }: {
  item: WorkItem; titleRef?: Ref<HTMLHeadingElement>; onBack?: () => void; onClose: () => void;
  menuCards?: boolean; toggleMenuCards?: () => void;
}) {
  const menu = item.kind === "Card" ? item.menu : item.kind === "Slice" ? item.parent.menu : null;
  return (
    <header className="board-work-header">
      <WorkTopBar kind={item.kind} />
      <div className="board-sheet-kicker">
        <div className="board-meta board-sheet-meta">
          {item.kind === "Menu" ? <MenuId id={item.id} /> : <code className="board-id">{item.id}</code>}
          {item.kind === "Card" && <span>{cardState(item)}</span>}
          {item.kind === "Slice" && <span>{item.phase}</span>}
        </div>
        <div className="board-work-controls">
          {item.kind === "Menu" && item.cards.length > 0 && <button type="button" className="board-tool" onClick={toggleMenuCards}>{menuCards ? "Plan" : `Cards (${item.cards.length})`}</button>}
          {onBack && <button type="button" className="board-tool" onClick={onBack}><ArrowLeft aria-hidden size={14} /> Back</button>}
          <button type="button" className="board-tool" aria-label="Close details" onClick={onClose}><X aria-hidden size={16} /></button>
        </div>
      </div>
      <h2 id="board-card-title" tabIndex={-1} ref={titleRef} hidden={item.kind === "Menu" && !menuCards}>{item.title}</h2>
      {menu && <nav className="board-work-meta" aria-label="Parent work items">
        <ItemLink item={menu}>{menu.id}</ItemLink>
        {item.kind === "Slice" && <><span aria-hidden="true"> / </span><ItemLink item={item.parent}>{item.parent.id}</ItemLink></>}
      </nav>}
    </header>
  );
}

export function WorkItemSlices({ item, line }: { item: CardItem; line: Line | null }) {
  if (!item.slices.length) return null;
  const phases = new Map<string, WorkSlice[]>();
  for (const slice of item.slices) {
    const group = phases.get(slice.phase);
    if (group) group.push(slice);
    else phases.set(slice.phase, [slice]);
  }
  return (
    <section className="board-work-section">
      <h3>Slices</h3>
      {[...phases].map(([phase, entries]) => (
        <section key={phase} className="board-work-phase">
          <h4>{phase}</h4>
          <ul className="board-work-rows">{entries.map((entry) => <WorkRow key={entry.id} item={entry} kind="Slice" meta={sliceActivity(entry.id, line).status} />)}</ul>
        </section>
      ))}
    </section>
  );
}

function MenuDocument({ item, showCards, implementation, onEscape }: { item: MenuItem; showCards: boolean; implementation: boolean; onEscape?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const url = `/api/menu/${encodeURIComponent(item.id)}`;
  const [appearance] = useState(() => {
    if (typeof document === "undefined") return "";
    const { scheme, mode } = document.documentElement.dataset;
    const lightOrDark = mode || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    return `&${new URLSearchParams({ scheme: scheme ?? "sketchbook", mode: lightOrDark })}`;
  });
  useEffect(() => {
    if (showCards || !onEscape) return;
    const escape = (e: MessageEvent) => {
      const current = frame.current;
      if (current && document.activeElement === current && e.source === current.contentWindow && e.origin === "null" && e.data === "menu-document:escape") onEscape();
    };
    addEventListener("message", escape);
    return () => removeEventListener("message", escape);
  }, [onEscape, showCards]);
  return (
    <div className="board-scroll board-work-document">
      <iframe ref={frame} className="board-work-frame" src={`${url}?embed=1${appearance}${implementation ? "#plan-implementation" : ""}`} sandbox="allow-scripts" title={`${item.id} Menu document`} hidden={showCards} />
      {showCards && (
        <section className="board-work-children">
          <h3>{item.approved ? "Cards" : "Proposed cards"}</h3>
          <ul className="board-work-rows">{item.cards.map((child) => <WorkRow key={child.id} item={child} kind={child.kind} meta={`${cardState(child)} · ${slicesCount(child.slices.length)}`} />)}</ul>
        </section>
      )}
    </div>
  );
}

export function WorkItemsPanel({ item, line, menuCards = false, implementation = false, onEscape }: {
  item: WorkItem; line: Line | null; menuCards?: boolean; implementation?: boolean; onEscape?: () => void;
}) {
  if (item.kind === "Menu") return <MenuDocument key={item.id} item={item} showCards={menuCards} implementation={implementation} onEscape={onEscape} />;
  if (item.kind === "Card") {
    return (
      <>
        {item.live && <><CardAssignee card={item.live} /><CardBrief body={item.live.body} /></>}
        <p className="board-none">{item.deferred ? "This card has not moved to Ready." : "This card has not been published."}</p>
        <WorkItemSlices item={item} line={line} />
      </>
    );
  }
  const { cook, plate, status } = sliceActivity(item.id, line);
  return (
    <section className="board-work-section">
      <h3>In the kitchen</h3>
      {cook && <p>Cook {COOK_WORD[cook.state]}{cook.doing && `: ${cook.doing}`}</p>}
      {plate && <p>Independent check {VERDICT_WORD[plate.verdict]}{plate.commit && <> at <code>{plate.commit}</code></>}</p>}
      {!cook && !plate && <p className="board-none">{status}</p>}
    </section>
  );
}
