"use client";
// The board's command bar, lanes, dependencies and one work-item dialog.
import { ChevronDown, Circle, CircleCheck, Eye, EyeOff, History, ListFilter, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { createContext, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent as Click, type PointerEvent as Press, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewProps } from "../../core/contract";
import { type Card, type Item, type Priority, STATUSES, type Status, type Suggestion, suggestedChecks } from "../../core/cards";
import type { VerificationRun } from "../../core/cards/verification";
import { CARD_KINDS, type CardKind } from "../../core/cards/card";
import { inField } from "../../core/shell/keys";
import { ownerKey, useOwner } from "../../core/shell/owner";
import { Age, Missing } from "../../core/ui/ui";
import { BoardHistory } from "./board-history";
import { CardDescription, CardHistory, readingOf } from "./card-reading";
import { type Act, CardProperties, checkWords } from "./card-issue";
import { CardFace, ColumnPicker, Menu, type More, type Move, PriorityMenu } from "./card-face";
import { ScrollPane } from "../../core/shell/scroll-pane";
import { overviewDecision } from "./decision-route";
import { BoardDependencies, dependencyPlans } from "./dependencies";
import { FactoryProgressPanel } from "./factory-progress-panel";
import {
  asksOf,
  beside,
  blockedBy,
  CHECK_WORD,
  checkState,
  DEFAULT_PREFS,
  doneBlocked,
  LEGACY_PREFS_KEY,
  PREFS_KEY,
  LANE_NAMES,
  liveOf,
  matches,
  latest,
  type Prefs,
  publishedCheck,
  readPrefs,
  type SortKey,
  SORTS,
  sortCards,
  typedId,
  verificationOf,
  type VerificationRuns,
  wordsOf,
} from "./face";
import type { Board } from "./index";
import { type Change, newSince, refusal } from "./history";
import type { Line } from "./line";
import { menuNeedsApproval } from "./menu-lane";
import { type CardItem, exactWorkId, findWorkItems, indexWork, itemHref, itemMatches, MenuTile, WorkItemHeader, WorkItemsPanel, WorkItemSlices, type WorkItem, WorkTree } from "./work-items-view";
import "./board.css";

type Write = ViewProps<Board>["write"];
type Said = { text: string; bad?: boolean } | null;

/** A bound kitchen's cards, read from its plans branch with the owner key (GET /api/cards) each time the stream ticks:
 *  the stream holds no key, so it carries none. Without the key there are none to show. */
function useTipCards(bound: boolean, at: number): Card[] {
  const [cards, setCards] = useState<Card[]>([]);
  useEffect(() => {
    if (!bound) return;
    let gone = false;
    fetch("/api/cards", { headers: { "x-dashboard-owner": ownerKey() } })
      .then((r) => r.json() as Promise<{ ok: boolean; cards?: Card[] }>)
      .then((read) => gone || setCards(read.ok ? read.cards ?? [] : []))
      // A failed read keeps the cards last read; the next tick reads again.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [bound, at]);
  return cards;
}

/** True when the page has no owner key: every control that writes is disabled, and the page says why. */
const ReadOnly = createContext(false);

/** What an empty lane says. */
const NONE: Record<Status, string> = {
  idea: "Press n to add an idea.",
  ready: "Nothing ready for an agent.",
  doing: "No card is being worked on.",
  review: "Nothing to check.",
  done: "Nothing done yet.",
};
const FIND = "dash.board.find";
const MENU_SCOPE = "dash.board.menu";
const NO_MENU = "-";
const DEPENDENCIES = itemHref("dependencies");
/** When the chef last opened History, per browser: changes after it count as new in the top bar. */
const HISTORY_SEEN = "dash.board.history-seen";
/** The search filters once per burst of keys, as makersketch's does. */
const SEARCH_MS = 150;
/** How long a typed id waits for a longer one (PS-1, then PS-12). */
const TYPED_MS = 800;

const at = (hash: string) => {
  const id = /^#board\/([^/]+)$/.exec(hash)?.[1];
  if (!id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
};
const plain = (e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">) => !(e.metaKey || e.ctrlKey || e.altKey);
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export default function BoardView({ section: s, write: send }: ViewProps<Board>) {
  // The selected work item lives in the hash, so a link opens it and Back closes it.
  const [open, setOpen] = useState<string | null>(null);
  const [dependencyView, setDependencyView] = useState(false);
  const [plan, setPlan] = useState("");
  const [adding, setAdding] = useState(false);
  const [stage, setStage] = useState<Status>("doing");
  const newCardButton = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState(false);
  const [historySeen, setHistorySeen] = useState(0);
  const [said, setSaid] = useState<Said>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [menuFilter, setMenuFilter] = useState("");
  const ro = !useOwner();
  // `find` is what the chef typed; `query` is what the board is filtered by, set once per burst of keys.
  const [find, setFind] = useState("");
  const [query, setQuery] = useState("");
  const [resultsOpen, setResultsOpen] = useState(false);
  useEffect(() => {
    if (!resultsOpen) return;
    // Touch can blur the input before its result receives a click.
    const outside = (e: PointerEvent) => {
      if (!searchForm.current?.contains(e.target as Node)) setResultsOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [resultsOpen]);
  const lanes = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const searchForm = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLElement>(null);
  const parents = useRef<string[]>([]);
  const returned = useRef<string>(null);
  const inspected = useRef<string | null>(null);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const ids = useRef<string[]>([]);
  // Each card as its last write's reply left it, until the stream shows it as new or newer: the chef sees what he
  // did at once, never at the stream's next tick.
  const [fresh, setFresh] = useState<ReadonlyMap<string, Card>>(new Map());
  // A press keeps its operation ID until it is written: pressing again after a lost reply sends the same request,
  // which a bound kitchen's Plans writer answers with its first receipt, not a second change.
  const presses = useRef(new Map<string, string>());
  const write: Write = async (action, input) => {
    const press = JSON.stringify([action, input]);
    const operation = presses.current.get(press) ?? crypto.randomUUID();
    presses.current.set(press, operation);
    const r = await send(action, input && typeof input === "object" && !Array.isArray(input) ? { ...input, operation } : input);
    if (r.ok) presses.current.delete(press);
    const made = r.ok && Array.isArray(r.value) ? (r.value as Card[]) : [];
    if (made.length) setFresh((m) => new Map([...m, ...made.map((c) => [c.id, c] as const)]));
    return r;
  };
  const runs = s.verification;
  const tip = useTipCards(s.ok && !!s.bound, s.at);
  const deck = s.ok ? (s.bound ? tip : s.cards) : [];
  const cards = useMemo(() => latest(deck, fresh), [deck, fresh]);
  const work = useMemo(() => indexWork(s.menus ?? [], cards), [s.menus, cards]);
  const selected = open ? work.byId.get(open) : undefined;
  const selectedId = selected?.id;
  const scope = menuFilter === NO_MENU || work.byId.get(menuFilter)?.kind === "Menu" ? menuFilter : "";
  const unseen = newSince(s.history, historySeen);
  const relatedIds = useRef(work.byId);
  ids.current = work.ids;
  relatedIds.current = work.byId;

  const set = (p: Partial<Prefs>) =>
    setPrefs((old) => {
      const next = { ...old, ...p };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  const filterMenu = (id: string) => {
    setMenuFilter(id);
    try {
      localStorage.setItem(MENU_SCOPE, id);
    } catch {}
  };
  const search = (text: string, now = false) => {
    setFind(text);
    try {
      sessionStorage.setItem(FIND, text);
    } catch {}
    clearTimeout(later.current);
    if (now) setQuery(text);
    else later.current = setTimeout(() => setQuery(text), SEARCH_MS);
  };
  const jump = (id: string) => { if (relatedIds.current.has(id)) location.hash = itemHref(id); };

  useEffect(() => {
    try {
      const saved = localStorage.getItem(PREFS_KEY);
      const prefs = readPrefs(saved ?? localStorage.getItem(LEGACY_PREFS_KEY));
      setPrefs(saved === null && s.legacyDoneWasForced ? { ...prefs, done: DEFAULT_PREFS.done } : prefs);
      setMenuFilter(localStorage.getItem(MENU_SCOPE) ?? "");
      const f = sessionStorage.getItem(FIND) ?? "";
      setFind(f);
      setQuery(f);
      setHistorySeen(Number(localStorage.getItem(HISTORY_SEEN)) || 0);
    } catch {}
    let typed = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const hash = location.hash;
      const next = hash === DEPENDENCIES ? null : at(hash);
      if (!next) setDependencyView(hash === DEPENDENCIES);
      setOpen(next);
      if (hash === DEPENDENCIES) {
        clearTimeout(timer);
        typed = "";
        setResultsOpen(false);
        setAdding(false);
        setHistory(false);
      }
      if (!next) {
        parents.current = [];
        returned.current = null;
      } else if (!overviewDecision.current?.restore && overviewDecision.current?.id !== next && !parents.current.length) {
        delete overviewDecision.current;
      }
    };
    // In the capture phase, so the shell's keys (digits open modules, / searches them) see these as taken.
    const key = (e: globalThis.KeyboardEvent) => {
      if (!field.current || !plain(e) || inField(e.target) || (e.target as Element | null)?.closest?.("#module-nav,.drawer-toggle") || document.querySelector("dialog[open]")) return;
      if (e.key === "/") return (e.preventDefault(), field.current.focus());
      if (e.key.length !== 1) return;
      clearTimeout(timer);
      if (!typed && e.key === "n") return (e.preventDefault(), setAdding(true));
      let m = typedId(typed + e.key, ids.current);
      typed = m.begins ? typed + e.key : e.key;
      if (!m.begins) m = typedId(typed, ids.current);
      if (!m.begins) return void (typed = "");
      e.preventDefault();
      const id = m.id;
      if (id && !m.more) return (jump(id), void (typed = ""));
      timer = setTimeout(() => (id && jump(id), (typed = "")), TYPED_MS);
    };
    read();
    addEventListener("hashchange", read);
    addEventListener("keydown", key, true);
    return () => (clearTimeout(timer), clearTimeout(later.current), removeEventListener("hashchange", read), removeEventListener("keydown", key, true));
  }, []);

  // A moved card is drawn again in its new lane: keep the keyboard on it.
  useEffect(() => {
    if (focus && !open) lanes.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(focus)}"]`)?.focus();
  }, [s, focus, open]);

  useEffect(() => {
    if (!open && inspected.current) {
      const source = opener.current ?? viewport.current?.querySelector<HTMLElement>(
        `:is([data-id="${CSS.escape(inspected.current)}"] .board-title,[data-work-link="${CSS.escape(inspected.current)}"])`,
      );
      (source?.isConnected && source.getClientRects().length ? source : field.current)?.focus();
      opener.current = null;
    }
    inspected.current = open;
  }, [selectedId, open]);

  const show = (id: string, from?: HTMLElement) => {
    if (!open) {
      opener.current = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      parents.current = [];
    }
    returned.current = null;
    location.hash = itemHref(id);
  };
  const close = () => {
    const parent = parents.current.pop();
    if (parent) {
      returned.current = open;
      location.hash = itemHref(parent);
    } else if (overviewDecision.current) {
      overviewDecision.current.restore = true;
      location.hash = "overview";
    } else location.hash = dependencyView ? DEPENDENCIES : "board";
  };
  const follow = (event: Click<HTMLElement>) => {
    if (!plain(event) || event.shiftKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#board/"]');
    const target = link && at(link.hash);
    if (!target || target === open || !open) return;
    event.preventDefault();
    if (target === parents.current.at(-1)) return close();
    parents.current.push(open);
    show(target);
  };
  const move: Move = async (c, to) => {
    if (!to || to === c.status) return;
    const item = work.byId.get(c.id);
    if (item?.kind === "Card" && item.deferred) return;
    if (ro) return;
    setFocus(c.id);
    if (to === "done") {
      const reason = doneBlocked(c, runs);
      if (reason) return setSaid({ text: `${c.id} not moved: ${reason}`, bad: true });
    }
    const r = await write("move", { id: c.id, seen: c.updated, version: c.version, to });
    setSaid(r.ok ? { text: `Moved ${c.id} to ${LANE_NAMES[to]}.` } : { text: `${c.id} not moved: ${r.why}`, bad: true });
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
    // Enter on a control inside a tile presses that control.
    if (!el || el !== e.target || !plain(e) || e.shiftKey || !el.dataset.id) return;
    const id = el.dataset.id;
    if (e.key === "Enter") return (e.preventDefault(), show(id));
    const c = work.cardsById.get(id);
    if (c && (e.key === "[" || e.key === "]")) return (e.preventDefault(), void move(c, beside(c, e.key === "[" ? -1 : 1)));
    const next = step(el, e.key);
    if (next === undefined) return;
    e.preventDefault();
    next?.focus();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const drop = (to: Status, e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const c = work.cardsById.get(e.dataTransfer.getData("text/plain"));
    if (c) void move(c, to);
  };
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => setSaid({ text: `Copied ${what}.` }),
      () => setSaid({ text: `Could not copy ${what}.`, bad: true }),
    );

  const words = wordsOf(query);
  const areas = [...new Set(cards.map((c) => c.area))].sort();
  const filtered = !!(scope || prefs.area || prefs.needs);
  const laneCards = cards.filter((c) => {
    const item = work.byId.get(c.id);
    return item?.kind !== "Card" || !item.deferred;
  });
  const exactQuery = words.length > 0 ? exactWorkId(query, work.ids) : null;
  const finds = (item: { id: string; title: string }) => !words.length || (exactQuery ? item.id === exactQuery : itemMatches(item, words));
  const shown = sortCards(laneCards.filter((c) => {
    if ((c.archived && !prefs.archived && !words.length) || (prefs.area && c.area !== prefs.area) || (prefs.needs && !asksOf(c, runs).length)) return false;
    const item = work.byId.get(c.id);
    const parent = item?.kind === "Card" ? item.menu : null;
    if (scope && scope !== (parent?.id ?? NO_MENU)) return false;
    if (!words.length) return true;
    return (exactQuery ? c.id === exactQuery : matches(c, words)) ||
      (item?.kind === "Card" && (item.slices.some(finds) || finds(item.menu)));
  }), prefs.sort, runs);
  const menuItems = work.items.filter((m) =>
    (!scope || m.id === scope) && (!prefs.area || m.cards.some((c) => c.live?.area === prefs.area)) &&
    (finds(m) || m.cards.some((c) => finds(c) || c.slices.some(finds))),
  );
  const menuApprovals = menuItems.filter(menuNeedsApproval);
  const shownMenus = prefs.needs ? menuApprovals : menuItems;
  const lanesShown = STATUSES.filter((st) => st !== "done" || prefs.done);
  const doneCount = cards.filter((card) => card.status === "done" && !card.archived).length +
    work.items.filter((menu) => menu.lane === "done").length;
  const activeStage = lanesShown.includes(stage) ? stage : "review";
  const menuList = (prefs.needs
    ? menuItems.filter((m) => menuNeedsApproval(m) || shown.some((c) => m.cards.some((child) => child.id === c.id)))
    : menuItems).filter((m) => lanesShown.includes(m.lane));
  const listCards = prefs.view === "list" ? new Map(shown.filter((c) => lanesShown.includes(c.status)).map((c) => [c.id, c])) : null;
  const inMenuList = prefs.view === "list" ? new Set(menuList.flatMap((m) => m.cards.map((c) => c.id))) : null;
  const ordinaryList = listCards && [...listCards.values()].filter((c) => !inMenuList?.has(c.id));
  const line = s.line;
  const onLine = line?.cooks.ok ? line.cooks.value : [];
  const face = (c: Card, tab: boolean) => {
    const item = work.byId.get(c.id);
    const declared = item?.kind === "Card" ? item.slices : undefined;
    const own = (name: string) => name.toUpperCase().startsWith(`${c.id.toUpperCase()}-S`) || !!declared?.some((slice) => slice.id.toUpperCase() === name.toUpperCase());
    return <CardFace key={c.id} c={c} runs={runs} parent={item?.kind === "Card" ? item.menu.id : undefined} current={c.id === selectedId}
      blockedBy={blockedBy(c, item?.kind === "Card" ? item.dependsOn : undefined, work.cardsById)}
      cooks={onLine.filter((cook) => own(cook.name)).map((cook) => cook.name)}
      tab={tab} compact={prefs.compact} readOnly={ro}
      live={liveOf(c, onLine, line?.plates.ok ? line.plates.value : [], declared)}
      onOpen={show} onMove={item?.kind === "Card" && item.deferred ? undefined : move} onMenu={menu} onPriority={prioritise} />;
  };
  /** The card's More menu: copy its id or path, or (the chef's, with the owner key) archive it or bring it back. */
  const menu = async (c: Card, what: More) => {
    if (what === "id" || what === "path") return void (what === "id" ? copy(c.id, c.id) : copy(c.file, `${c.id}'s path`));
    if (ro) return;
    const r = await write("archive", { id: c.id, seen: c.updated, version: c.version, archived: what === "archive" });
    setSaid(r.ok ? { text: what === "archive" ? `Archived ${c.id}. Show it with Archived, or find it by search.` : `Brought ${c.id} back.` } : { text: `${c.id} not changed: ${r.why}`, bad: true });
  };
  /** The badge's menu on a face: one write, as the open card's, and a refusal said in words. */
  const prioritise = async (c: Card, priority: Priority | null) => {
    if (ro) return;
    const r = await write("priority", { id: c.id, seen: c.updated, version: c.version, priority });
    if (!r.ok) setSaid({ text: `${c.id} not changed: ${r.why}`, bad: true });
  };
  const related = selected?.kind === "Card" && !selected.deferred ? selected : undefined;
  const card = related?.live ?? (open && !selected ? work.cardsById.get(open) : undefined);
  const needsDecision = !!open && overviewDecision.current?.id === open && !overviewDecision.current.restore && !parents.current.length;
  const results = useMemo(() => find.trim() ? findWorkItems(find, work) : null, [find, work]);
  const missingId = results?.length === 0 && /^[a-z][a-z0-9]*-?\d+(?:-s\d+)?$/i.test(find.trim()) ? find.trim().toUpperCase() : null;
  const none = words.length ? " for this search" : filtered ? " with these filters" : "";
  const plans = useMemo(() => dependencyView && s.ok && s.menus ? dependencyPlans(s.menus) : [], [dependencyView, s]);
  const planShown = plans.find((p) => p.id === plan);
  /** Kanban, List or the Dependency map, as the prototypes' View menu offers them. Kanban and List replace the
   *  address rather than add to Back; the map is a place of its own, so Back leaves it. */
  const layout = (to: Prefs["view"] | "map", name: string) => (
    <button type="button" className="board-tool" aria-pressed={dependencyView ? to === "map" : to === prefs.view} onClick={() => {
      if (to === "map") return void (location.hash = DEPENDENCIES);
      set({ view: to });
      location.replace("#board");
    }}>{name}</button>
  );

  return (
    <ReadOnly.Provider value={ro}>
      <div className="board-viewport" ref={viewport}>
      <div className="board-bar" role="toolbar" aria-label="Find, filter and view the board">
        <span className="board-command-title" aria-hidden="true">Board</span>
        <form
          className="board-group"
          role="search"
          ref={searchForm}
          onFocus={() => setResultsOpen(true)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            if (e.target === field.current) {
              if (find) search("", true);
              else field.current?.blur();
            } else field.current?.focus();
            setResultsOpen(false);
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const [found, next] = results ?? [];
            if (found && !next) {
              search("", true);
              setResultsOpen(false);
              show(found.id, field.current ?? undefined);
            } else search(find, true);
          }}
        >
          <label className="board-find">
            <Search aria-hidden size={16} />
            <input
              type="search"
              ref={field}
              aria-label="Search work items by title or ID"
              aria-keyshortcuts="/"
              value={find}
              onChange={(e) => (setResultsOpen(true), search(e.target.value))}
              placeholder="Search board"
              autoComplete="off"
              spellCheck={false}
            />
            {results && (
              <span className="board-count" role="status">
                {missingId ? "No match" : `${results.length} ${results.length === 1 ? "match" : "matches"}`}
              </span>
            )}
            {find ? (
              <button type="button" className="board-clear" aria-label="Clear search" onClick={() => (search("", true), field.current?.focus())}>
                <X aria-hidden size={14} strokeWidth={2.4} />
              </button>
            ) : (
              <kbd aria-hidden>/</kbd>
            )}
          </label>
          {resultsOpen && results && (
            <div className="board-results">
              {results.length === 0 && <p className="board-none">{missingId ? `No work item ${missingId}.` : "No work items match."}</p>}
              {results.length > 0 && <ul className="board-work-rows" aria-label="Search results">{results.map((item) => (
                <li key={item.id}>
                  <a href={itemHref(item.id)} onClick={(e) => {
                    if (!plain(e) || e.shiftKey) return;
                    e.preventDefault();
                    search("", true);
                    setResultsOpen(false);
                    show(item.id, field.current ?? undefined);
                  }}>
                    <b>{item.title}</b><span className="board-work-meta">{item.kind} <code>{item.id}</code></span>
                  </a>
                </li>
              ))}</ul>}
            </div>
          )}
        </form>
        {/* Filters, Sort and Compact choose cards for the lanes and the list; the map draws every connected card. */}
        {!dependencyView && <BoardOptions heading={<><ListFilter aria-hidden size={16} /> Filters</>}>
          {work.items.length > 0 && <Menu label="Menu filter" value={scope} options={[
            { value: "", label: "All menus" }, ...work.items.map((m) => ({ value: m.id, label: m.id })), { value: NO_MENU, label: "No menu" },
          ]} onChange={filterMenu} />}
          <Menu label="Area" value={prefs.area} options={[{ value: "", label: "Every area" }, ...areas.map((a) => ({ value: a, label: a }))]} onChange={(area) => set({ area })} />
          <Toggle on={prefs.needs} onChange={(needs) => set({ needs })}>Needs me</Toggle>
          <Toggle on={prefs.archived} onChange={(archived) => set({ archived })}>Archived</Toggle>
          {filtered && <button type="button" className="board-link" onClick={() => (filterMenu(""), set({ area: "", needs: false }))}>Clear filters</button>}
        </BoardOptions>}
        <BoardOptions heading={<><SlidersHorizontal aria-hidden size={16} /> View</>}>
          <div className="board-layouts" role="group" aria-label="Board layout">
            {layout("board", "Kanban")}
            {layout("list", "List")}
            {layout("map", "Dependency map")}
          </div>
          {!dependencyView && <>
            <Menu<SortKey> label="Sort" value={prefs.sort} options={Object.entries(SORTS).map(([k, v]) => ({ value: k as SortKey, label: v.name }))} onChange={(sort) => set({ sort })} />
            <Toggle on={prefs.compact} onChange={(compact) => set({ compact })}>Compact</Toggle>
          </>}
        </BoardOptions>
        {plans.length > 1 && <Menu label="Plan" value={plan} options={[{ value: "", label: "All menus" }, ...plans.map((p) => ({ value: p.id, label: `${p.id} · ${p.title}` }))]}
          onChange={setPlan} trigger={<>Plan: <span className="board-menu-value">{planShown?.id ?? "All menus"}</span> <ChevronDown aria-hidden size={12} strokeWidth={2.4} /></>} />}
        <button type="button" className="board-tool" aria-pressed={prefs.done} onClick={() => set({ done: !prefs.done })}>
          {prefs.done ? <Eye aria-hidden size={16} /> : <EyeOff aria-hidden size={16} />} Done <span className="count">{doneCount}</span>
        </button>
        <div className="board-group" role="group" aria-label="Make">
          {/* What the executive chef changed for the chef, with Undo; the count is what came since he last looked. */}
          <button
            type="button"
            className="board-tool"
            aria-haspopup="dialog"
            onClick={() => {
              const now = Date.now();
              setHistory(true);
              setHistorySeen(now);
              try {
                localStorage.setItem(HISTORY_SEEN, String(now));
              } catch {}
            }}
          >
            <History aria-hidden size={16} /><span className="board-history-word">History</span>{unseen > 0 && <b className="board-new" aria-label={`${unseen} new changes`}>{unseen}</b>}
          </button>
          <button ref={newCardButton} type="button" className="board-tool primary" disabled={ro} onClick={() => setAdding(true)}>
            <Plus aria-hidden size={16} /> New card
          </button>
        </div>
      </div>
      <p className={`board-said${said?.bad ? " bad" : ""}`} role="status">
        {said?.text}
      </p>
      {dependencyView ? (
        <BoardDependencies menus={s.ok ? s.menus : undefined} cards={work.cardsById} unavailable={s.ok ? undefined : s.why}
          plan={planShown ? plan : ""} done={prefs.done} incomplete={!!s.menuProblems?.length} face={(c) => face(c, true)} onOpen={show}>
          {s.factoryProgress && <FactoryProgressPanel progress={s.factoryProgress} />}
        </BoardDependencies>
      ) : <>
      {s.ok && prefs.view === "board" && <div className="board-stages" role="group" aria-label="Kanban columns">
        {lanesShown.map((status) => <button key={status} type="button" className="board-tool" aria-pressed={activeStage === status} onClick={() => {
          setStage(status);
          requestAnimationFrame(() => lanes.current?.scrollIntoView({ block: "start" }));
        }}>{LANE_NAMES[status]}<span className="count">{shown.filter((c) => c.status === status).length + shownMenus.filter((m) => m.lane === status).length}</span></button>)}
      </div>}
      <ScrollPane className="board-content" label="Board workspace">
        <div className="board-wrap">
          <div className="board-main" onKeyDown={keys}>
          {s.ok && s.problems.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
          {s.menuProblems?.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
          {s.verificationProblem && <Missing file={s.verificationProblem.file} why={s.verificationProblem.why} />}
          {!s.ok ? (s.pending ? <p className="board-none">{s.why}</p> : <Missing file={s.file} why={s.why} />) :
              prefs.view === "list" ? (
                menuList.length || ordinaryList?.length ?
                  <WorkTree items={menuList} current={open} cards={work.cardsById} line={line} runs={runs} readOnly={ro} compact={prefs.compact}
                    visibleCards={listCards ?? undefined} ordinary={ordinaryList ?? undefined} onOpen={show} onMove={move} onMenu={menu} />
                  : <p className="board-none">No work items{none}.</p>
              ) : (
                <div className="board-lanes" ref={lanes}>
                  {lanesShown.map((st) => {
                    const here = shown.filter((c) => c.status === st);
                    const menus = shownMenus.filter((m) => m.lane === st);
                    const count = here.length + menus.length;
                    return <section key={st} className={`board-lane${over === st ? " over" : ""}`} data-stage-current={st === activeStage}
                      aria-labelledby={`board-${st}`} onDragOver={(e) => (e.preventDefault(), over !== st && setOver(st))}
                      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)} onDrop={(e) => drop(st, e)}>
                      <h2 id={`board-${st}`}>{LANE_NAMES[st]} <span className="count">{count}</span></h2>
                      {count ? <ul data-lane={st}>
                        {menus.map((m) => <MenuTile key={m.id} item={m} tab current={selectedId === m.id} onOpen={show} />)}
                        {here.map((c) => face(c, true))}
                      </ul> : <p className="board-none">{none ? `Nothing here${none}.` : NONE[st]}</p>}
                    </section>;
                  })}
                </div>
              )}
          </div>
        </div>
      </ScrollPane>
      </>}
      </div>
      {adding && !ro && (
        <NewIdea
          areas={areas}
          write={write}
          onDone={(id) => {
            setAdding(false);
            if (id) {
              setStage("idea");
              setSaid({ text: `Added ${id}.` });
              setFocus(id);
              show(id, newCardButton.current ?? undefined);
            }
          }}
        />
      )}
      {card ? <Sheet key={card.id} c={card} runs={runs} chef={s.chef} write={write} onClose={close} onMove={move} onSaid={setSaid}
        back={parents.current.length > 0} decision={needsDecision} onFollow={follow} returnTo={returned.current ?? undefined}
        item={related} line={line} cards={work.cardsById} /> :
        selected && <WorkDialog key={selected.id} item={selected} line={line} back={parents.current.length > 0}
          returnTo={returned.current ?? undefined} decision={needsDecision} onFollow={follow} onClose={close} />}
      {history && <HistorySheet changes={s.history} cards={deck} write={write} onClose={() => setHistory(false)} />}
    </ReadOnly.Provider>
  );
}

/** Where an arrow key goes from a card: along its lane, or to the next lane's card at the same height.
 *  undefined: not a key of ours. null: ours, but nowhere to go. */
function step(card: HTMLElement, key: string): HTMLElement | null | undefined {
  const lanes = [...(card.closest(".board-lanes")?.querySelectorAll<HTMLElement>("[data-lane]") ?? [])];
  const at = lanes.findIndex((l) => l.contains(card));
  const cards = (l: HTMLElement | undefined) => [...(l?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
  const here = cards(lanes[at]);
  const n = here.indexOf(card);
  const across = (by: number) => {
    const there = cards(lanes[at + by]);
    return there[Math.min(n, there.length - 1)] ?? null;
  };
  const to: Record<string, () => HTMLElement | null> = {
    ArrowDown: () => here[n + 1] ?? null,
    ArrowUp: () => here[n - 1] ?? null,
    ArrowRight: () => across(1),
    ArrowLeft: () => across(-1),
    Home: () => here[0] ?? null,
    End: () => here.at(-1) ?? null,
  };
  return at < 0 ? undefined : to[key]?.();
}

// Requirement: BOARD-13 View and Filters remain open while selecting their controls
// Safari may move focus to main on a click inside the disclosure; use the pointer target, not blur.
// Relied on: BOARD-13 View choices apply without closing the options on an inside click
function BoardOptions({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const details = ref.current!;
    const outside = (event: PointerEvent) => {
      if (details.open && !details.contains(event.target as Node)) details.open = false;
    };
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, []);
  return <details ref={ref} className="board-group board-options" onKeyDown={(e) => {
    if (e.key !== "Escape" || !e.currentTarget.open) return;
    e.preventDefault();
    e.currentTarget.open = false;
    e.currentTarget.querySelector("summary")?.focus();
  }}>
    <summary className="board-tool">{heading}</summary>
    <div className="board-options-body">{children}</div>
  </details>;
}

/** An on/off choice, named by what it is and pressed while on. The mark is always drawn, so its width holds. */
function Toggle({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  const Mark = on ? CircleCheck : Circle;
  return (
    <button type="button" className="board-tool" aria-pressed={on} onClick={() => onChange(!on)}>
      <Mark aria-hidden size={14} strokeWidth={2.2} /> {children}
    </button>
  );
}


// Requirement: BOARD-9 An open card keeps its whole frame in view, and a click outside closes it
// An open card SHALL keep its frame, its id and title and its actions in view however far it scrolls: only what
// is between them scrolls, inside the frame. A click on the dimmed backdrop SHALL close it as Escape does, and hand
// the keyboard back to the card that opened it. A form with words typed in it MUST NOT close on such a click.
// Relied on: BOARD-9 the open card keeps its frame while it scrolls, and a click outside closes it

/** A modal dialog, open while mounted. Escape closes it, and so does a click on the dimmed backdrop outside its
 *  frame, as makersketch's open card does: spread `away` on the dialog. A press must start and end there, so a drag
 *  that selects text inside and lets go outside closes nothing. Closing hands focus back to what opened it.
 *  `self`: focus the dialog, not its first field, so its keys work at once. */
function useModal(self = false) {
  const ref = useRef<HTMLDialogElement>(null);
  const down = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // showModal focuses the first control it can, scrolling it into view: in an opened card that is a check's
    // evidence link, which hid the description. With autofocus the dialog takes focus itself and opens at its top.
    d.autofocus = self;
    if (!d.open) d.showModal();
  }, [self]);
  const away = {
    onPointerDown: (e: Press<HTMLDialogElement>) => void (down.current = e.target === e.currentTarget),
    onClick: (e: Click<HTMLDialogElement>) => void (down.current && e.target === e.currentTarget && e.currentTarget.close()),
  };
  return { ref, away };
}

type WorkChrome = { onClose: () => void; onFollow: (event: Click<HTMLElement>) => void; returnTo?: string };

// Requirement: BOARD-14 The column picker is above the open card's details
// The header menu SHALL receive pointer input even where it overlaps the scrolling card body.
// Relied on: BOARD-14 the open column picker is drawn above the card's scrolling details
function WorkSheet({ onClose, onFollow, returnTo, onKeyDown, decision, children }: WorkChrome & {
  children: ReactNode; onKeyDown?: (event: KeyboardEvent) => void; decision?: string;
}) {
  const { ref, away } = useModal(true);
  useEffect(() => {
    const target = returnTo ? ref.current?.querySelector<HTMLElement>(`[data-work-link="${CSS.escape(returnTo)}"]`)
      : decision ? ref.current?.querySelector<HTMLElement>(decision) : null;
    target?.closest("details")?.setAttribute("open", "");
    if (target && !target.matches("a,button,summary,input,[tabindex]")) target.tabIndex = -1;
    target?.focus();
  }, [ref, returnTo, decision]);
  return <dialog ref={ref} className="board-sheet board-work-sheet" tabIndex={-1} aria-labelledby="board-card-title"
    onClose={onClose} onKeyDown={onKeyDown} {...away} onClick={(event) => { away.onClick(event); onFollow(event); }}>
    <div className="board-paper sk">{children}</div>
  </dialog>;
}

function WorkDialog({ item, line, back, onClose, onFollow, returnTo, decision }: WorkChrome & { item: WorkItem; line: Line | null; back: boolean; decision: boolean }) {
  const [menuCards, setMenuCards] = useState(() => item.kind === "Menu" && !!returnTo && item.cards.some(({ id }) => id === returnTo));
  return <WorkSheet onClose={onClose} onFollow={onFollow} returnTo={returnTo}>
    <WorkItemHeader item={item} onBack={back ? onClose : undefined} onClose={onClose}
      menuCards={menuCards} toggleMenuCards={() => setMenuCards(!menuCards)} />
    {item.kind === "Menu" ? <WorkItemsPanel item={item} line={line} menuCards={menuCards} implementation={decision && menuNeedsApproval(item)} onEscape={onClose} />
      : <ScrollPane className="board-modal-scroll" label={`${item.id} details`}>
      <WorkItemsPanel item={item} line={line} />
    </ScrollPane>}
  </WorkSheet>;
}

function NewIdea({ areas, write, onDone }: { areas: string[]; write: Write; onDone: (id?: string) => void }) {
  // A click outside drops nothing typed: the form closes on one only while it is empty.
  const { ref, away } = useModal();
  const words = useRef<HTMLTextAreaElement>(null);
  const [f, setF] = useState({ title: "", kind: "idea" as "idea" | CardKind, body: "", issue: "", fix: "", screenshots: "", area: areas[0] ?? "" });
  const isReport = f.kind === "bug" || f.kind === "security";
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const make = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.title.trim() || !f.area.trim()) return setWhy(f.title.trim() ? "Enter an area." : "Enter a title.");
    if (isReport && (!f.issue.trim() || !f.fix.trim())) return setWhy("Enter the issue and the proposed fix.");
    const screenshots = f.screenshots.trim().split(/\s+/).filter(Boolean);
    if (isReport && (screenshots.length > 8 || screenshots.some((link) => !/^https?:\/\//i.test(link) || !URL.canParse(link)))) {
      return setWhy("Enter up to eight HTTP or HTTPS image URLs, one per line.");
    }
    setWhy("");
    setBusy(true);
    const common = { area: f.area.trim(), title: f.title.trim() };
    const r = await write("create", isReport
      ? { ...common, kind: f.kind, issue: f.issue, fix: f.fix, screenshots }
      : { ...common, ...(f.kind === "feature" ? { kind: f.kind } : {}), body: f.body });
    setBusy(false);
    if (!r.ok) return setWhy(r.why);
    onDone(r.text);
  };
  return (
    <dialog ref={ref} className="board-sheet" aria-labelledby="board-new" onClose={() => onDone()} {...(f.title || f.body || f.issue || f.fix || f.screenshots ? {} : away)}>
      <form className="board-paper sk" onSubmit={make}>
        <header>
          <h2 id="board-new">New card</h2>
        </header>
        <ScrollPane className="board-modal-scroll" label="New card fields">
        <fieldset className="board-fieldset board-kind-options">
          <legend>Work item type</legend>
          {(["idea", ...CARD_KINDS] as const).map((kind) => (
            <label key={kind}><input type="radio" name="kind" checked={f.kind === kind} onChange={() => setF({ ...f, kind })} /> {cap(kind)}</label>
          ))}
        </fieldset>
        <label className="field">
          <span className="lbl">Title</span>
          <span className="wrap">
            <input
              value={f.title}
              autoFocus
              autoComplete="off"
              maxLength={200}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              // Title, then words: Enter goes on to the words.
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), words.current?.focus())}
            />
          </span>
        </label>
        {isReport ? <>
          <label className="field"><span className="lbl">Issue</span>
            <span className="wrap"><textarea ref={words} rows={3} value={f.issue} onChange={(e) => setF({ ...f, issue: e.target.value })} required /></span>
          </label>
          <label className="field"><span className="lbl">Proposed fix</span>
            <span className="wrap"><textarea rows={3} value={f.fix} onChange={(e) => setF({ ...f, fix: e.target.value })} required /></span>
          </label>
          <label className="field"><span className="lbl">Screenshot URLs (optional)</span>
            <span className="wrap"><textarea rows={2} value={f.screenshots} onChange={(e) => { setF({ ...f, screenshots: e.target.value }); setWhy(""); }} /></span>
            <span className="help">One HTTP or HTTPS image URL per line.</span>
          </label>
        </> : <label className="field">
          <span className="lbl">Your words</span>
          <span className="wrap"><textarea ref={words} value={f.body} rows={6} onChange={(e) => setF({ ...f, body: e.target.value })} /></span>
        </label>}
        <label className="field">
          <span className="lbl">Area</span>
          <span className="wrap">
            {areas.length ? (
              <select value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}>
                {areas.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            ) : (
              <input value={f.area} autoComplete="off" onChange={(e) => setF({ ...f, area: e.target.value })} />
            )}
          </span>
        </label>
        {why && (
          <p className="board-why" role="alert">
            Not added: {why}
          </p>
        )}
        </ScrollPane>
        <footer className="board-actions">
          <button type="submit" className="btn small primary" disabled={busy}>
            <span>{busy ? "Adding…" : `Add ${f.kind} card`}</span>
          </button>
          <button type="button" className="btn small ghost board-close" onClick={() => ref.current?.close()}>
            <span>Cancel</span>
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** What the executive chef changed on the board for the chef, and the chef's own undos, newest first, in words, each
 *  with Undo or Put back (BOARD-11). */
function HistorySheet({ changes, cards, write, onClose }: { changes: Change[]; cards: readonly Card[]; write: Write; onClose: () => void }) {
  const ro = useContext(ReadOnly);
  const { ref, away } = useModal(true);
  const [why, setWhy] = useState("");
  // Pressed here: said at once, until the next read of the history brings the undo (a new newest row) and with it
  // each row's state, so a change put back from here shows its Undo again.
  const [pressed, setPressed] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const undo = async (sha: string) => {
    const head = changes[0]?.sha;
    const r = await write("undo", { sha });
    setWhy(r.ok ? "" : refusal(r.why, r.value, changes, cards));
    if (r.ok) setPressed((u) => new Map([...u, [sha, head]]));
  };
  return (
    <dialog ref={ref} className="board-sheet" tabIndex={-1} aria-labelledby="board-history" onClose={onClose} {...away}>
      <div className="board-paper sk">
        <header>
          <h2 id="board-history">History</h2>
          <p className="board-meta">Board changes, newest first. Undo only affects that change.</p>
        </header>
        {why && (
          <p className="board-why" role="alert">
            Not done: {why}
          </p>
        )}
        <ScrollPane className="board-modal-scroll" label="Board changes">
          <BoardHistory changes={changes} cards={cards} readOnly={ro} onUndo={undo} pending={pressed} />
        </ScrollPane>
        <footer className="board-actions">
          <button type="button" className="btn small ghost board-close" onClick={() => ref.current?.close()}>
            <span>Close</span>
          </button>
        </footer>
      </div>
    </dialog>
  );
}

type SheetProps = WorkChrome & {
  c: Card; runs?: VerificationRuns; chef: string; write: Write; onMove: Move; onSaid: (s: Said) => void; back: boolean; decision: boolean;
  item?: CardItem; line: Line | null; cards: ReadonlyMap<string, Card>;
};

// Requirement: R-PPUI-16 An opened card is laid out as Jira's and Linear's issue views are
// The open card SHALL show its ID, priority badge, state and title at the top; its description, shown, not folded;
// each check on one line with its state and its evidence in words; its slices with who works each by name; and its
// context fields beside them, below the title in a pane under 900 px wide. A check's full evidence and command, and
// the history, are a second level, each opened in place by a named control. There is never a third level, and the
// card never scrolls sideways.
// Relied on: R-PPUI-16 an opened card at Play Pen's pane size shows its description, checks and context fields, with evidence and history one named click away
// Relied on: R-PPUI-16 a card's history opens in place from its named control, every event newest first

/** An open card, laid out as an issue: its context fields beside its words, checks, slices and history. [ and ] move
 *  it here too, when the keyboard is not in a field. */
function Sheet({ c, runs, chef, write, onClose, onMove, onSaid, back, decision, item, line, cards, onFollow, returnTo }: SheetProps) {
  const ro = useContext(ReadOnly);
  const proposed = suggestedChecks(c);
  const [mode, setMode] = useState<"read" | "edit" | "split">("read");
  const [why, setWhy] = useState("");
  const act = async (action: string, input: Record<string, unknown>) => {
    const r = await write(action, { id: c.id, seen: c.updated, version: c.version, ...input });
    setWhy(r.ok ? "" : r.why);
    return r;
  };
  const forward = beside(c, 1);
  const blocked = forward === "done" ? doneBlocked(c, runs) : forward === "ready" && !c.acceptance.length ? "Accept a check before moving to Ready." : null;
  const target = decision ? [
    ro ? ".board-sheet-verification h3" : ".board-mark-done", ".board-look-due strong", ".board-proposed-title",
    ".board-suggestions-title", ro ? ".board-sheet-verification h3" : ".board-approve", ".board-properties h3",
  ][asksOf(c, runs)[0]?.rank ?? 5] : undefined;
  const approveIdea = async () => {
    if ((await act("approve", {})).ok) onSaid({ text: `${c.id} approved. It stays in Ideas.` });
  };
  const keys = (e: KeyboardEvent) => {
    if (!plain(e) || inField(e.target)) return;
    if (e.key === "[" || e.key === "]") (e.preventDefault(), void onMove(c, e.key === "[" ? beside(c, -1) : forward));
  };
  const { parts } = readingOf(c.body);
  return (
    <WorkSheet onClose={onClose} onFollow={onFollow} onKeyDown={keys} decision={target} returnTo={returnTo}>
        <header>
          <div className="board-work-top-bar board-card-type" data-card-kind={c.kind} aria-hidden="true" />
          <div className="board-sheet-kicker">
            <div className="board-meta board-sheet-meta">
              <code className="board-id">{c.id}</code>
              {c.kind && <span>{cap(c.kind)}</span>}
              <PriorityMenu c={c} readOnly={ro} onSet={(_, priority) => void act("priority", { priority })} />
            </div>
            <ColumnPicker card={c} runs={runs} move={onMove} readOnly={ro} />
            <button type="button" className="btn small ghost board-close" onClick={onClose}><span>{back ? "Back" : "Close"}</span></button>
          </div>
          <h2 id="board-card-title">{c.title}</h2>
          {c.status === "idea" && c.approvedAt && <p className="board-meta board-approved" role="status">Approved idea</p>}
        </header>
        {why && (
          <p className="board-why" role="alert">
            Not saved: {why}
          </p>
        )}
        <ScrollPane className="board-modal-scroll" label={`${c.id} details`}>
        {c.archived && (
          <p className="board-agent">
            Archived <Age since={Date.parse(c.archived)} />: off the lanes, and nothing changes it until you bring it back from its menu.
          </p>
        )}
        {mode === "edit" ? (
          <fieldset className="board-fieldset" disabled={ro}>
            <EditWords c={c} act={act} onDone={() => setMode("read")} />
          </fieldset>
        ) : mode === "split" ? (
          <fieldset className="board-fieldset" disabled={ro}>
            <Split c={c} act={act} onDone={(id) => (setMode("read"), id && onSaid({ text: `Split ${c.id}: added ${id}.` }))} />
          </fieldset>
        ) : (
          <div className="board-issue">
            <CardProperties c={c} chef={chef} runs={runs} menu={item?.menu} blockers={blockedBy(c, item?.dependsOn, cards)} cards={cards} act={act} readOnly={ro} />
            <div className="board-issue-main">
              <CardDescription parts={parts} />
              <section className="board-sheet-verification">
                <h3>Done when</h3>
                {c.acceptance.length ? <Verification c={c} runs={runs} act={act} /> : (
                  <p className="board-none">{proposed.length ? "No approved checks yet." : "No checks yet."}</p>
                )}
                <fieldset className="board-fieldset" disabled={ro}>
                  {proposed.length > 0 && (
                    <>
                      <h4 className="board-proposed-title">{proposed.length} proposed {proposed.length === 1 ? "check" : "checks"}</h4>
                      <ul className="board-checks">
                        {proposed.map((s) => (
                          <Suggested key={s.id} s={s} chef={chef} act={act} />
                        ))}
                      </ul>
                    </>
                  )}
                  <AddCheck act={act} chef={chef} />
                </fieldset>
              </section>
              {item && <WorkItemSlices item={item} line={line} card={c} />}
              {c.suggestions.some((x) => x.kind !== "check") && (
                <section>
                  <h3 className="board-suggestions-title">Suggestions</h3>
                  <ul className="board-asks">
                    {c.suggestions
                      .filter((x) => x.kind !== "check")
                      .map((x) => (
                        <li key={x.id} className={x.state}>
                          {x.kind !== "words" ? (
                            <p>{x.text}</p>
                          ) : x.state === "open" ? (
                            <>
                              <p>New words for this card. Accepting replaces yours with these, and they are yours from then on:</p>
                              <div className="board-body">
                                <Markdown remarkPlugins={[remarkGfm]}>{x.text}</Markdown>
                              </div>
                            </>
                          ) : (
                            <p>New words for this card.</p>
                          )}
                          <p className="board-meta">
                            {x.by}, <Age since={Date.parse(x.at)} />
                            {x.state !== "open" && `. ${cap(x.state)}.`}
                          </p>
                          {x.state === "open" && (
                            <fieldset className="board-fieldset board-actions" disabled={ro}>
                              <button type="button" className="btn small primary" onClick={() => act("decide", { suggestion: x.id, state: "accepted" })}>
                                <span>Accept</span>
                              </button>
                              <button type="button" className="btn small" onClick={() => act("decide", { suggestion: x.id, state: "rejected" })}>
                                <span>Reject</span>
                              </button>
                            </fieldset>
                          )}
                        </li>
                      ))}
                  </ul>
                </section>
              )}
              <CardHistory key={c.id} log={c.log} chef={chef} />
            </div>
          </div>
        )}
        </ScrollPane>
        <footer className="board-actions" hidden={ro}>
          {mode === "read" && (
            <fieldset className="board-fieldset" disabled={ro}>
              {c.status === "idea" && !c.approvedAt && !c.archived && <button type="button" className="btn small primary board-approve" onClick={approveIdea}><span>Approve idea</span></button>}
              {forward && (
                <button
                  type="button"
                  className={`btn small${forward === "done" ? " primary board-mark-done" : ""}`}
                  disabled={!!blocked}
                  title={blocked ?? undefined}
                  onClick={() => onMove(c, forward)}
                >
                  <span>{forward === "done" ? "Mark Done" : `Move to ${LANE_NAMES[forward]}`}</span>
                </button>
              )}
              <button type="button" className="btn small ghost" onClick={() => setMode("edit")}>
                <span>Edit words</span>
              </button>
              <button type="button" className="btn small ghost" onClick={() => setMode("split")}>
                <span>Split in two</span>
              </button>
            </fieldset>
          )}
        </footer>
    </WorkSheet>
  );
}

/** What holds a check: a test or law that runs by itself, or the chef looks when nothing automatic can, and why. */
function Metric({ how, command, why, chef }: { how: Item["how"] | null | undefined; command: string | null | undefined; why?: string; chef: string }) {
  if (how === "command" && command)
    return (
      <p className="board-meta">
        Held automatically by <code>{command}</code>
      </p>
    );
  return <p className="board-meta">{how === "look" ? `${cap(chef)} looks at it: ${why ?? "nothing automatic can hold it."}` : "Nothing holds it yet."}</p>;
}

/** The reason field a look check needs (CARD-7): shown while no command is given. */
function Why({ value, onChange }: { value: string; onChange: (why: string) => void }) {
  return (
    <label className="field">
      <span className="lbl">Why no command can prove it</span>
      <span className="wrap">
        <input value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      </span>
      <span className="help">A card has at most one check you look at, and it comes last.</span>
    </label>
  );
}

/** What a check is held by, said plainly: a command runs it, or the chef looks. */
function CheckHow({ i }: { i: Item }) {
  if (i.how === "look") return <span data-tip={i.why ?? undefined}>You check this by looking</span>;
  return i.command ? "Checked automatically" : "Nothing checks it yet";
}

/** The newest evidence a check has, in words: a signed verdict, then the independent run's result at its commit,
 *  then a cook's claim. */
function evidenceOf(i: Item, state: VerificationRun["checks"][string]["state"] | undefined, commit: string | undefined): string {
  if (i.verified) return `${i.verified.result === "pass" ? "Passed" : "Failed"}, signed by ${i.verified.by}${i.verified.note ? `: ${i.verified.note}` : ""}`;
  if (state) return `${CHECK_WORD[state]}${commit ? ` at ${commit.slice(0, 7)}` : ""}`;
  if (i.claim) return `${i.claim.by} says it ${i.claim.result === "pass" ? "passes" : "fails"}${i.claim.note ? `: ${i.claim.note}` : ""}`;
  return "No evidence yet";
}

function Verification({ c, runs, act }: { c: Card; runs?: VerificationRuns; act: Act }) {
  const { looks, outcome, tone } = verificationOf(c, runs);
  return (
    <>
      {outcome && <p className="board-verification" role="status" data-state={tone}><strong>{outcome}</strong></p>}
      <ul className="board-checks board-verification-checks">
        {c.acceptance.map((i, n) => <CheckRow key={i.id} c={c} i={i} n={n} runs={runs} looks={looks} act={act} />)}
      </ul>
    </>
  );
}

/** One check on one line, its requirement a chip after its words, how it is checked and its evidence in words under
 *  it; the evidence in full and the command are a second level, opened in place by a named control. */
function CheckRow({ c, i, n, runs, looks, act }: { c: Card; i: Item; n: number; runs?: VerificationRuns; looks: number; act: Act }) {
  const ro = useContext(ReadOnly);
  const [open, setOpen] = useState(false);
  const evidence = useId();
  const published = publishedCheck(c, i, runs);
  const state = checkState(i, published?.state, looks);
  const { title, requirement } = checkWords(i.text);
  const due = looks > 0 && i.how === "look" && i.verified?.result !== "pass";
  const control = i.how === "command" && i.command ? "evidence and command" : "evidence";
  return (
    <li className={`board-check${due ? " board-look-due" : ""}`}>
      <div className="board-check-head">
        <span className="board-check-number">{n + 1}</span>
        <strong>{title}{requirement && <> <code className="board-check-requirement">{requirement}</code></>}</strong>
        <span className="board-check-state" data-state={state}>{CHECK_WORD[state]}</span>
      </div>
      <p className="board-check-line">
        <span><CheckHow i={i} /> · {evidenceOf(i, published?.state, published && runs?.[c.id]?.commit)}</span>
        <button type="button" className="board-link" aria-expanded={open} aria-controls={evidence} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} {control}</button>
      </p>
      <div id={evidence} className="board-check-evidence" hidden={!open}>
        {i.how === "look" && <p>{i.why ?? "Nothing automatic can hold it."}</p>}
        {i.verified && <p>{i.verified.result === "pass" ? "Passed" : "Failed"}, signed by {i.verified.by}, <Age since={Date.parse(i.verified.at)} />{i.verified.note && `: ${i.verified.note.replace(/\.$/, "")}`}.</p>}
        {i.claim && (
          <p>
            {i.claim.by} says it {i.claim.result === "pass" ? "passes" : "fails"}, <Age since={Date.parse(i.claim.at)} />{i.claim.note && `: ${i.claim.note.replace(/\.$/, "")}`}. Evidence:{" "}
            {/^https?:\/\//i.test(i.claim.evidence) ? <a href={i.claim.evidence} target="_blank" rel="noreferrer">{i.claim.evidence}</a> : <code>{i.claim.evidence}</code>}
          </p>
        )}
        {!i.verified && !i.claim && !published && <p>No evidence yet.</p>}
        {i.how === "command" && i.command && <code className="board-check-command" data-tip={i.command}>{i.command}</code>}
        {published?.detail && <pre>{published.detail}</pre>}
      </div>
      {due && <fieldset className="board-fieldset" disabled={ro}><LookVerdict item={i.id} act={act} /></fieldset>}
    </li>
  );
}

function LookVerdict({ item, act }: { item: string; act: Act }) {
  const [failing, setFailing] = useState(false);
  const [note, setNote] = useState("");
  if (!failing) return (
    <div className="board-actions">
      <button type="button" className="btn small primary" onClick={() => act("verify", { item, result: "pass", note: null })}><span>Pass</span></button>
      <button type="button" className="btn small" onClick={() => setFailing(true)}><span>Fail</span></button>
    </div>
  );
  return (
    <form className="board-look-verdict" onSubmit={async (e) => {
      e.preventDefault();
      if (note.trim() && (await act("verify", { item, result: "fail", note: note.trim() })).ok) {
        setFailing(false);
        setNote("");
      }
    }}>
      <label className="field">
        <span className="lbl">Failure note</span>
        <span className="wrap"><input required maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></span>
      </label>
      <div className="board-actions">
        <button type="submit" className="btn small primary" disabled={!note.trim()}><span>Record failure</span></button>
        <button type="button" className="btn small ghost" onClick={() => setFailing(false)}><span>Cancel</span></button>
      </div>
    </form>
  );
}


/** A check an agent suggests, with its metric: the chef approves it, rejects it, or edits it and approves his words. */
function Suggested({ s, chef, act }: { s: Suggestion; chef: string; act: Act }) {
  const [f, setF] = useState<{ text: string; command: string; why: string } | null>(null);
  const approve = async (e: FormEvent) => {
    e.preventDefault();
    if (!f?.text.trim()) return;
    const command = f.command.trim();
    const metric = command ? { how: "command", command } : { how: "look", command: null, why: f.why.trim() || null };
    if ((await act("decide", { suggestion: s.id, state: "accepted", text: f.text.trim(), ...metric })).ok) setF(null);
  };
  if (f)
    return (
      <li className="board-check">
        <form className="board-add" onSubmit={approve}>
          <label className="field">
            <span className="lbl">The check, in your words</span>
            <span className="wrap">
              <input value={f.text} autoFocus autoComplete="off" onChange={(e) => setF({ ...f, text: e.target.value })} />
            </span>
          </label>
          <label className="field">
            <span className="lbl">Test or law that holds it</span>
            <span className="wrap">
              <input value={f.command} autoComplete="off" spellCheck={false} onChange={(e) => setF({ ...f, command: e.target.value })} />
            </span>
            <span className="help">Leave it empty only when nothing automatic can hold it: then {chef} looks at it.</span>
          </label>
          {!f.command.trim() && <Why value={f.why} onChange={(why) => setF({ ...f, why })} />}
          <p className="board-actions">
            <button type="submit" className="btn small primary" disabled={!f.text.trim()}>
              <span>Approve</span>
            </button>
            <button type="button" className="btn small ghost board-close" onClick={() => setF(null)}>
              <span>Cancel</span>
            </button>
          </p>
        </form>
      </li>
    );
  return (
    <li className="board-check proposed">
      <p>{s.text}</p>
      <Metric how={s.how} command={s.command} why={s.why} chef={chef} />
      <p className="board-actions">
        <button type="button" className="btn small primary" onClick={() => act("decide", { suggestion: s.id, state: "accepted" })}>
          <span>Approve</span>
        </button>
        <button type="button" className="btn small ghost" onClick={() => setF({ text: s.text, command: s.how === "command" ? (s.command ?? "") : "", why: s.why ?? "" })}>
          <span>Edit</span>
        </button>
        <button type="button" className="btn small" onClick={() => act("decide", { suggestion: s.id, state: "rejected" })}>
          <span>Reject</span>
        </button>
      </p>
    </li>
  );
}


/** The chef's own check, behind a link under the proposals: the agent writes checks, he approves them. His words,
 *  and the test or law that holds it; with none, he looks at it. */
function AddCheck({ act, chef }: { act: Act; chef: string }) {
  const [f, setF] = useState<{ text: string; command: string; why: string } | null>(null);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!f?.text.trim()) return;
    const command = f.command.trim();
    const r = await act("addItem", { text: f.text.trim(), ...(command ? { how: "command", command } : { how: "look", command: null, why: f.why.trim() || null }) });
    if (r.ok) setF(null);
  };
  if (!f)
    return (
      <p className="board-actions">
        <button type="button" className="board-link" onClick={() => setF({ text: "", command: "", why: "" })}>
          Add your own check
        </button>
      </p>
    );
  return (
    <form className="board-add" onSubmit={add}>
      <label className="field">
        <span className="lbl">Your check</span>
        <span className="wrap">
          <input value={f.text} autoFocus autoComplete="off" onChange={(e) => setF({ ...f, text: e.target.value })} />
        </span>
      </label>
      <label className="field">
        <span className="lbl">Test or law that holds it</span>
        <span className="wrap">
          <input value={f.command} autoComplete="off" spellCheck={false} onChange={(e) => setF({ ...f, command: e.target.value })} />
        </span>
        <span className="help">Leave it empty only when nothing automatic can hold it: then {chef} looks at it.</span>
      </label>
      {!f.command.trim() && <Why value={f.why} onChange={(why) => setF({ ...f, why })} />}
      <p className="board-actions">
        <button type="submit" className="btn small primary" disabled={!f.text.trim()}>
          <span>Add check</span>
        </button>
        <button type="button" className="btn small ghost board-close" onClick={() => setF(null)}>
          <span>Cancel</span>
        </button>
      </p>
    </form>
  );
}


function EditWords({ c, act, onDone }: { c: Card; act: Act; onDone: () => void }) {
  const [title, setTitle] = useState(c.title);
  const [body, setBody] = useState(c.body);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // `was`: a save never overwrites words changed since this form opened. Title and words go as one write.
    const edits = { ...(title.trim() !== c.title && { title: { was: c.title, to: title.trim() } }), ...(body !== c.body && { body: { was: c.body, to: body } }) };
    if (Object.keys(edits).length && !(await act("edit", edits)).ok) return;
    onDone();
  };
  return (
    <form className="board-edit" onSubmit={save}>
      <label className="field">
        <span className="lbl">Title</span>
        <span className="wrap">
          <input value={title} autoFocus autoComplete="off" maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </span>
      </label>
      <label className="field">
        <span className="lbl">Your words</span>
        <span className="wrap">
          <textarea value={body} rows={12} onChange={(e) => setBody(e.target.value)} />
        </span>
      </label>
      <p className="board-actions">
        <button type="submit" className="btn small primary" disabled={!title.trim()}>
          <span>Save</span>
        </button>
        <button type="button" className="btn small ghost board-close" onClick={onDone}>
          <span>Cancel</span>
        </button>
      </p>
    </form>
  );
}

/** Split a card in two: its words divide between it and a new card in the same area. The new card starts in
 *  Ideas, as every new card does; both logs say so. */
function Split({ c, act, onDone }: { c: Card; act: Act; onDone: (id?: string) => void }) {
  const [f, setF] = useState({ stays: c.body, title: "", moves: "" });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // One write, one commit: the new card says where it came from, this one where the rest went.
    const r = await act("split", { title: f.title.trim(), body: f.moves, ...(f.stays !== c.body && { keep: { was: c.body, to: f.stays } }) });
    if (r.ok) onDone((r.value as Card[])[1]!.id);
  };
  return (
    <form className="board-edit" onSubmit={save}>
      <label className="field">
        <span className="lbl">What stays in {c.id}</span>
        <span className="wrap">
          <textarea value={f.stays} rows={7} onChange={(e) => setF({ ...f, stays: e.target.value })} />
        </span>
      </label>
      <label className="field">
        <span className="lbl">New card&rsquo;s title</span>
        <span className="wrap">
          <input value={f.title} autoFocus autoComplete="off" maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </span>
      </label>
      <label className="field">
        <span className="lbl">What moves to it</span>
        <span className="wrap">
          <textarea value={f.moves} rows={5} onChange={(e) => setF({ ...f, moves: e.target.value })} />
        </span>
        <span className="help">Its checks stay with {c.id}. Add the new card&rsquo;s own once it is made.</span>
      </label>
      <p className="board-actions">
        <button type="submit" className="btn small primary" disabled={!f.title.trim()}>
          <span>Split</span>
        </button>
        <button type="button" className="btn small ghost board-close" onClick={() => onDone()}>
          <span>Cancel</span>
        </button>
      </p>
    </form>
  );
}
