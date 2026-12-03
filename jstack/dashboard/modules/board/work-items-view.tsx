import { useState, type ReactNode, type Ref } from "react";
import { X } from "lucide-react";
import type { Card, Status } from "../../core/cards";
import { cardIdOf, COOK_WORD, LANE_NAMES, matches, VERDICT_WORD, wordsOf } from "./face";
import type { Line } from "./line";
import { menuLane, menuNeedsApproval } from "./menu-lane";
import type { WorkCard, WorkMenu, WorkSlice } from "./work-items";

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

function ItemLink({ item, current, children }: { item: { id: string; title: string }; current?: string | null; children?: ReactNode }) {
  return <a href={itemHref(item.id)} data-work-link={item.id} aria-current={item.id === current ? "true" : undefined}>{children ?? item.title}</a>;
}

export function MenuTile({ item, tab, current }: { item: MenuItem; tab: boolean; current: boolean }) {
  const count = item.cards.length;
  const done = item.cards.filter((c) => c.live?.status === "done").length;
  return (
    <li>
      <a className="board-card board-menu-tile sk" href={itemHref(item.id)} draggable={false} data-card data-id={item.id} tabIndex={tab ? 0 : -1} aria-current={current ? "true" : undefined}>
        <WorkTopBar kind={item.kind} />
        <span className="board-head"><code className="board-id">{item.id}</code><span className="board-lane-name">Menu</span></span>
        <span className="board-title">{item.title}</span>
        {item.described && item.implementation && <span className="board-about">Implementation {item.approved ? "approved" : "awaiting approval"}</span>}
        {count > 0 && <span className="board-foot">{item.approved ? `${done} of ${cardsCount(count)} done` : `${count} proposed ${count === 1 ? "card" : "cards"}`} · {slicesCount(item.cards.reduce((n, c) => n + c.slices.length, 0))}</span>}
      </a>
    </li>
  );
}

function Branch({ item, kind, meta, status, current, initiallyOpen, children }: {
  item: { id: string; title: string }; kind: WorkItem["kind"]; meta?: string; status?: string; current: string | null; initiallyOpen?: boolean; children?: ReactNode;
}) {
  const [choice, setChoice] = useState<{ current: string | null; open: boolean }>();
  const open = choice?.current === current ? choice.open : initiallyOpen ?? false;
  return (
    <li>
      <div className="board-tree-row">
        <WorkTopBar kind={kind} />
        {children ? (
          <button type="button" className="board-tree-toggle" aria-label={`Toggle children of ${item.id}`} aria-expanded={open} aria-controls={`board-children-${item.id}`} onClick={() => setChoice({ current, open: !open })}>›</button>
        ) : <span className="board-tree-indent" aria-hidden />}
        <ItemLink item={item} current={current}><b>{item.title}</b><span className="board-work-meta">{kind} <code>{item.id}</code>{meta && ` · ${meta}`}</span></ItemLink>
        {status && <span className="board-tree-state">{status}</span>}
      </div>
      {children && <ul id={`board-children-${item.id}`} hidden={!open}>{open && children}</ul>}
    </li>
  );
}

export function WorkTree({ items, current, searching }: { items: MenuItem[]; current: string | null; searching: boolean }) {
  return (
    <ul className="board-tree" aria-label="Menus, cards and slices">
      {items.map((menu) => (
        <Branch key={menu.id} item={menu} kind="Menu" meta={menu.cards.length ? cardsCount(menu.cards.length) : undefined} status={menuState(menu)} current={current} initiallyOpen>
          {menu.cards.length ? menu.cards.map((card) => (
            <Branch key={card.id} item={card} kind="Card" meta={slicesCount(card.slices.length)} status={cardState(card)} current={current}
              initiallyOpen={searching || current === card.id || card.slices.some((slice) => slice.id === current)}>
              {card.slices.length ? card.slices.map((slice) => <Branch key={slice.id} item={slice} kind="Slice" meta={slice.phase} current={current} />) : null}
            </Branch>
          )) : null}
        </Branch>
      ))}
    </ul>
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

export function WorkInspector({ item, line, titleRef, onClose, onChecks }: {
  item: WorkItem; line: Line | null; titleRef: Ref<HTMLHeadingElement>; onClose: () => void; onChecks: (id: string) => void;
}) {
  const card = item.kind === "Slice" ? item.parent : item.kind === "Card" ? item : null;
  const slice = item.kind === "Slice" ? sliceActivity(item.id, line) : null;
  const state = item.kind === "Menu" ? menuState(item) : item.kind === "Card" ? cardState(item) : slice?.status;
  const phases = new Map<string, WorkSlice[]>();
  if (item.kind === "Card") for (const slice of item.slices) {
    const group = phases.get(slice.phase);
    if (group) group.push(slice);
    else phases.set(slice.phase, [slice]);
  }
  const menuUrl = `/api/menu/${encodeURIComponent(item.id)}`;

  return (
    <aside className="board-side board-inspector sk" aria-labelledby="board-inspector-title">
      <WorkTopBar kind={item.kind} />
      <div className="board-inspector-top">
        <nav className="board-work-meta" aria-label="Parent work items">
          {card && <><ItemLink item={card.menu}>{card.menu.id}</ItemLink>{" / "}</>}
          {item.kind === "Slice" && <><ItemLink item={item.parent}>{item.parent.id}</ItemLink>{" / "}</>}
          {item.kind}
        </nav>
        <button type="button" className="board-tool" aria-label="Close details" onClick={onClose}><X aria-hidden size={15} /></button>
      </div>
      <h2 id="board-inspector-title" tabIndex={-1} ref={titleRef}>{item.title}</h2>
      <p className="board-inspector-meta"><code className="board-id">{item.id}</code><strong>{state}</strong>{item.kind === "Slice" && <span>{item.phase}</span>}</p>
      {item.kind === "Menu" && (
        <>
          {item.summary && <p>{item.summary}</p>}
          <section className="board-work-section" aria-label="Menu documents">
            <p>{item.described ? "Description approved" : "Description not approved"} · <a href={menuUrl}>Open description</a></p>
            {item.implementation ? (item.described ? (
              <p>Implementation {item.approved ? "approved" : "awaiting approval"} · <a href={`${menuUrl}#plan-implementation`}>Open implementation</a></p>
            ) : <p>Implementation locked.</p>) : <p>No implementation written.</p>}
          </section>
          {item.cards.length > 0 && (
            <section className="board-work-section">
              <h3>{item.approved ? "Cards" : "Proposed cards"}</h3>
              <ul className="board-work-rows">{item.cards.map((child) => <WorkRow key={child.id} item={child} kind={child.kind} meta={`${cardState(child)} · ${slicesCount(child.slices.length)}`} />)}</ul>
            </section>
          )}
        </>
      )}
      {card && (card.live && !card.deferred ? (
        <p className="board-work-section"><button type="button" className="board-link" onClick={() => onChecks(card.id)}>Open card checks and actions</button></p>
      ) : <p className="board-work-section">{card.deferred ? "This card has not moved to Ready." : "This card has not been published."}</p>)}
      {item.kind === "Card" && phases.size > 0 && (
        <section className="board-work-section">
          <h3>Slices</h3>
          {[...phases].map(([phase, entries]) => (
            <section key={phase} className="board-work-phase">
              <h4>{phase}</h4>
              <ul className="board-work-rows">{entries.map((entry) => <WorkRow key={entry.id} item={entry} kind="Slice" meta={sliceActivity(entry.id, line).status} />)}</ul>
            </section>
          ))}
        </section>
      )}
      {slice && (slice.cook || slice.plate) && (
        <section className="board-work-section">
          <h3>In the kitchen</h3>
          {slice.cook && <p>Cook {COOK_WORD[slice.cook.state]}{slice.cook.doing && `: ${slice.cook.doing}`}</p>}
          {slice.plate && <p>Independent check {VERDICT_WORD[slice.plate.verdict]}{slice.plate.commit && <> at <code>{slice.plate.commit}</code></>}</p>}
        </section>
      )}
    </aside>
  );
}
