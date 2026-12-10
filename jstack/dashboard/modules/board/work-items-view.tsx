import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { ArrowLeft, Copy } from "lucide-react";
import type { Card, Status } from "../../core/cards";
import { CardAssignee, Mascot } from "./card-assignee";
import { CardMore, CheckProgress, ColumnPicker, type More, type Move, PriorityBadge } from "./card-face";
import { CardDescription, readingOf } from "./card-reading";
import { blockedBy, cardIdOf, COOK_WORD, LANE_NAMES, matches, STATE_NAMES, VERDICT_WORD, verificationOf, type VerificationRuns, wordsOf } from "./face";
import type { Line } from "./line";
import { menuLane } from "./menu-lane";
import { Progress, type Segment } from "./progress";
import type { WorkCard, WorkMenu, WorkSlice } from "./work-items";
import "./work-items.css";

type MenuItem = Omit<WorkMenu, "cards"> & { kind: "Menu"; lane: Status; cards: CardItem[] };
export type CardItem = WorkCard & { kind: "Card"; menu: WorkMenu; live?: Card; deferred: boolean };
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

const cardState = (card: CardItem) => card.live?.archived ? "Archived" : card.deferred ? "Blocked" : card.live ? LANE_NAMES[card.live.status] : card.menu.approved ? "Upcoming" : "Proposed";
const slicesCount = (n: number) => `${n} ${n === 1 ? "slice" : "slices"}`;
const cardsCount = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;

// Requirement: BOARD-12 Menu, Card and Slice each have a distinct Sketchbook colour
// Scenario: WHEN the List shows all three kinds THEN every kind has its own pastel edge, as the prototypes draw them.
// Relied on: BOARD-12 each work item kind marks its List row with its own Sketchbook colour
const topBarColour = { Menu: "var(--apricot)", Card: "var(--board-card-top-bar)", Slice: "var(--sky)" };

function WorkTopBar({ kind }: { kind: WorkItem["kind"] }) {
  return <span className="board-work-top-bar" aria-hidden="true" style={{ backgroundColor: topBarColour[kind] }} />;
}

type OpenItem = (id: string, opener: HTMLElement) => void;

function ItemLink({ item, current, label, children, onOpen }: {
  item: { id: string; title: string }; current?: string | null; label?: string; children?: ReactNode; onOpen?: OpenItem;
}) {
  return <a href={itemHref(item.id)} data-work-link={item.id} aria-current={item.id === current ? "true" : undefined} aria-label={label}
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
        <span className="board-head"><code className="board-id">{item.id}</code><span className="board-state">{STATE_NAMES[item.lane]}</span></span>
        <span className="board-title">{item.title}</span>
        {decision && <span className="board-decision-word">{decision}</span>}
        {!decision && !segments && item.described && item.implementation && <span className="board-about">Implementation {item.approved ? "approved" : "awaiting approval"}</span>}
        {segments ? <Progress count={done} label="Cards done" summary={`${done} of ${cardsCount(count)} done`} segments={segments} />
          : count > 0 && <span className="board-foot">{count} proposed {count === 1 ? "card" : "cards"} · {slicesCount(item.cards.reduce((n, c) => n + c.slices.length, 0))}</span>}
      </a>
    </li>
  );
}

type Rows = {
  current: string | null; cards: ReadonlyMap<string, Card>; line: Line | null; runs?: VerificationRuns; readOnly: boolean;
  compact?: boolean; onOpen?: OpenItem; onMove?: Move; onMenu?: (card: Card, what: More) => void;
};

const edge = (kind: WorkItem["kind"]) => ({ borderLeftColor: topBarColour[kind] });

/** A card's row: its priority, id, title, any unfinished prerequisites, what it is for, its checks, its column and
 *  More, as its Kanban face has them (R-PPUI-15). */
function CardRow({ id, title, live, state, deferred, dependsOn, slices, rows }: {
  id: string; title: string; live?: Card; state: string; deferred?: boolean; dependsOn?: readonly string[]; slices: readonly WorkSlice[]; rows: Rows;
}) {
  const { cards, current, runs, readOnly, compact, onOpen, onMove, onMenu } = rows;
  const waiting = blockedBy(live, dependsOn, cards);
  const body = live?.body;
  const about = useMemo(() => body ? readingOf(body).about : null, [body]);
  return (
    <li>
      <div className="blist-row card-item" data-card-kind={live?.kind} style={edge("Card")}>
        <code className="board-id">{id}</code>
        <span className="blist-title">
          {live && <PriorityBadge c={live} />}
          <ItemLink item={{ id, title }} current={current} onOpen={onOpen}>
            {live?.archived && <><span className="board-archived">Archived</span>{" "}</>}{title}
          </ItemLink>
          {waiting.length > 0 && <small>Blocked by {waiting.join(", ")}</small>}
        </span>
        {about && <p className={`blist-about${compact ? " one-line" : ""}`}>{about}</p>}
        {live && <CheckProgress c={live} runs={runs} verification={verificationOf(live, runs)} />}
        <span className="blist-end">
          {live && onMove && !deferred ? <ColumnPicker card={live} runs={runs} move={onMove} readOnly={readOnly} />
            : <span className="board-state">{state}</span>}
          {live && onMenu && <CardMore c={live} readOnly={readOnly} onMenu={onMenu} />}
        </span>
      </div>
      {slices.length > 0 && <ul>{slices.map((slice) => <SliceRow key={slice.id} slice={slice} live={live} rows={rows} />)}</ul>}
    </li>
  );
}

/** What the slice's cook or its independent check last said; the prototype shows nothing else on a slice's row. */
function sliceWords(id: string, line: Line | null) {
  const { cook, plate } = sliceActivity(id, line);
  if (plate) return `Independent check ${VERDICT_WORD[plate.verdict]}`;
  if (!cook) return "Not started";
  if (cook.state === "working" && cook.doing) return cook.doing;
  return COOK_WORD[cook.state].charAt(0).toUpperCase() + COOK_WORD[cook.state].slice(1);
}

function SliceRow({ slice, live, rows }: { slice: WorkSlice; live?: Card; rows: Rows }) {
  const { cook, plate } = sliceActivity(slice.id, rows.line);
  return (
    <li>
      <div className="blist-row slice-item" style={edge("Slice")}>
        <ItemLink item={slice} current={rows.current} label={`${slice.id} ${slice.title}`} onOpen={rows.onOpen}>
          <code className="board-id" title={slice.title}>{slice.id}</code>
        </ItemLink>
        <span className="blist-title">
          {live && (cook || plate) && <Mascot card={live} />}
          <small className="blist-cook" data-state={cook?.state}>{sliceWords(slice.id, rows.line)}</small>
        </span>
      </div>
    </li>
  );
}

/** The List: each menu a well holding its row, every card's row and every slice's row; cards on no menu last. */
export function WorkTree({ items, visibleCards, ordinary = [], ...rows }: Omit<Rows, "readOnly" | "line"> & {
  items: MenuItem[]; visibleCards?: ReadonlyMap<string, Card>; ordinary?: readonly Card[]; line?: Line | null; readOnly?: boolean;
}) {
  const shared: Rows = { ...rows, line: rows.line ?? null, readOnly: rows.readOnly ?? true };
  return (
    <ul className="blist-groups" aria-label="Menus, cards and slices">
      {items.map((menu) => {
        const children = menu.cards.filter((card) => !visibleCards || !card.live || card.deferred || visibleCards.has(card.id));
        return (
          <li key={menu.id} className="blist">
            <div className="blist-row menu-item" style={edge("Menu")}>
              <code className="board-id">{menu.id}</code>
              <span className="blist-title">
                <ItemLink item={menu} current={shared.current} onOpen={shared.onOpen} />
                <small>{cardsCount(menu.cards.length)} · {slicesCount(menu.cards.reduce((n, card) => n + card.slices.length, 0))}</small>
              </span>
              {/* A menu's lane follows its cards, so it is shown, not picked. */}
              <span className="blist-end"><span className="board-state">{STATE_NAMES[menu.lane]}</span></span>
            </div>
            {children.length > 0 && <ul>{children.map((card) => (
              <CardRow key={card.id} id={card.id} title={card.title} live={card.live} state={cardState(card)} deferred={card.deferred}
                dependsOn={card.dependsOn} slices={card.slices} rows={shared} />
            ))}</ul>}
          </li>
        );
      })}
      {ordinary.length > 0 && (
        <li className="blist">
          <div className="blist-row none-item">
            <code className="board-id">None</code>
            <span className="blist-title"><b>On no menu</b><small>{cardsCount(ordinary.length)}</small></span>
          </div>
          <ul>{ordinary.map((card) => (
            <CardRow key={card.id} id={card.id} title={card.title} live={card}
              state={card.archived ? "Archived" : LANE_NAMES[card.status]} slices={[]} rows={shared} />
          ))}</ul>
        </li>
      )}
    </ul>
  );
}

function WorkRow({ item, kind, meta }: { item: { id: string; title: string }; kind: WorkItem["kind"]; meta: ReactNode }) {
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
          <button type="button" className="btn small ghost board-close" onClick={onClose}><span>Close</span></button>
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

/** A card's slices by phase, each with who works it, by name, and what it is doing (R-PPUI-16). */
export function WorkItemSlices({ item, line, card }: { item: CardItem; line: Line | null; card?: Card }) {
  if (!item.slices.length) return null;
  const phases = new Map<string, WorkSlice[]>();
  for (const slice of item.slices) {
    const group = phases.get(slice.phase);
    if (group) group.push(slice);
    else phases.set(slice.phase, [slice]);
  }
  const who = card?.agent ?? "No one yet";
  return (
    <section className="board-work-section" aria-label="Slices">
      <h3>Slices</h3>
      {[...phases].map(([phase, entries]) => (
        <section key={phase} className="board-work-phase">
          <h4>{phase}</h4>
          <ul className="board-work-rows">{entries.map((entry) => <WorkRow key={entry.id} item={entry} kind="Slice" meta={<><b className="board-slice-who">{who}</b> · {sliceWords(entry.id, line)}</>} />)}</ul>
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
        {item.live && <CardAssignee card={item.live} prefix="" />}
        <p className="board-none">{item.deferred ? "This card has not moved to Ready." : "This card has not been published."}</p>
        {item.live && <CardDescription parts={readingOf(item.live.body).parts} />}
        <WorkItemSlices item={item} line={line} card={item.live} />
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
