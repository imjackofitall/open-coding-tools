"use client";
// The board's command bar, decision queue, lanes and one work-item dialog.
import { Circle, CircleCheck, Eye, EyeOff, Hand, History, ListFilter, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { createContext, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent as Click, type PointerEvent as Press, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewProps, Written } from "../../core/contract";
import { type Card, type Item, PRIORITIES, sizeOf, STATUSES, type Status, type Suggestion, suggestedChecks } from "../../core/cards";
import { CARD_KINDS, type CardKind } from "../../core/cards/card";
import { inField } from "../../core/shell/keys";
import { useOwner } from "../../core/shell/owner";
import { Age, Missing } from "../../core/ui/ui";
import { CardAssignee } from "./card-assignee";
import { BoardHistory } from "./board-history";
import { CardBrief, CardDescription, CardHistory } from "./card-reading";
import { CardFace, ColumnPicker, DecisionQueue, Menu, type More, type Move } from "./card-face";
import { ScrollPane } from "../../core/shell/scroll-pane";
import { overviewDecision } from "./decision-route";
import {
  asksOf,
  beside,
  CHECK_WORD,
  checkState,
  clockTime,
  COOK_WORD,
  DEFAULT_PREFS,
  doneBlocked,
  LEGACY_PREFS_KEY,
  PREFS_KEY,
  LANE_NAMES,
  liveOf,
  matches,
  latest,
  priorityOf,
  type Prefs,
  proposer,
  publishedCheck,
  readPrefs,
  type SortKey,
  SORTS,
  sortCards,
  typedId,
  VERDICT_WORD,
  verificationOf,
  type VerificationRuns,
  waitingOnYou,
  wordsOf,
} from "./face";
import type { Board } from "./index";
import { type Change, newSince, refusal } from "./history";
import type { Line, Part } from "./line";
import { menuNeedsApproval } from "./menu-lane";
import { exactWorkId, findWorkItems, indexWork, itemHref, itemMatches, MenuTile, WorkItemHeader, WorkItemsPanel, WorkItemSlices, type WorkItem, WorkTree } from "./work-items-view";
import "./board.css";

type Write = ViewProps<Board>["write"];
type Said = { text: string; bad?: boolean } | null;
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
const DECISION_GROUPS = ["Mark Done", "Sign off checks", "Review suggested checks", "Answer suggestions", "Approve ideas", "Refine or approve"];
const FIND = "dash.board.find";
const MENU_SCOPE = "dash.board.menu";
const NO_MENU = "-";
/** When the chef last opened History, per browser: changes after it count as new in the top bar. */
const HISTORY_SEEN = "dash.board.history-seen";
/** The search filters once per burst of keys, as makersketch's does. */
const SEARCH_MS = 150;
/** How long a typed id waits for a longer one (PS-1, then PS-12). */
const TYPED_MS = 800;
/** A lane verdict older than this is history, not news. */
const DAY = 24 * 3_600_000;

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

export default function BoardView({ section: s, write: send }: ViewProps<Board>) {
  // The selected work item lives in the hash, so a link opens it and Back closes it.
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [stage, setStage] = useState<Status>("doing");
  const newCardButton = useRef<HTMLButtonElement>(null);
  const [decision, setDecision] = useState(false);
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
  const write: Write = async (action, input) => {
    const r = await send(action, input);
    const made = r.ok && Array.isArray(r.value) ? (r.value as Card[]) : [];
    if (made.length) setFresh((m) => new Map([...m, ...made.map((c) => [c.id, c] as const)]));
    return r;
  };
  const runs = s.verification;
  const cards = useMemo(() => s.ok ? latest(s.cards, fresh) : [], [s, fresh]);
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
    const read = () => {
      const next = at(location.hash);
      setOpen(next);
      if (!next) {
        parents.current = [];
        returned.current = null;
        setDecision(false);
      } else if (!overviewDecision.current?.restore && overviewDecision.current?.id !== next && !parents.current.length) {
        delete overviewDecision.current;
      }
    };
    let typed = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // In the capture phase, so the shell's keys (digits open modules, / searches them) see these as taken.
    const key = (e: globalThis.KeyboardEvent) => {
      if (!plain(e) || inField(e.target) || (e.target as Element | null)?.closest?.("#module-nav,.drawer-toggle") || document.querySelector("dialog[open]")) return;
      if (e.key === "/") return (e.preventDefault(), field.current?.focus());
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

  const show = (id: string, from?: HTMLElement, atDecision = false) => {
    if (!open) {
      opener.current = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      parents.current = [];
    }
    returned.current = null;
    setDecision(atDecision);
    location.hash = itemHref(id);
  };
  const close = () => {
    const parent = parents.current.pop();
    if (parent) {
      returned.current = open;
      setDecision(false);
      location.hash = itemHref(parent);
    } else if (overviewDecision.current) {
      overviewDecision.current.restore = true;
      location.hash = "overview";
    } else location.hash = "board";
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
    const r = await write("move", { id: c.id, seen: c.updated, to });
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
  const asks = [
    ...menuApprovals.map((menu) => ({ id: menu.id, title: menu.title, action: "Approve implementation plan", group: "Approve implementation plans", menu, card: undefined })),
    ...waitingOnYou(shown, runs).map((card) => {
      const pending = asksOf(card, runs);
      return { id: card.id, title: card.title, action: pending.map((a) => a.what).join(" · "), group: DECISION_GROUPS[pending[0]!.rank]!, card, menu: undefined };
    }),
  ];
  const groups = new Map<string, typeof asks>();
  if (prefs.view === "board") for (const item of asks) {
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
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
  const live = (c: Card) => liveOf(c, line?.cooks.ok ? line.cooks.value : [], line?.plates.ok ? line.plates.value : []);
  const face = (c: Card, tab: boolean, decision?: string) => {
    const item = work.byId.get(c.id);
    return <CardFace key={c.id} c={c} runs={runs} parent={item?.kind === "Card" ? item.menu.id : undefined} current={c.id === selectedId}
      tab={tab} compact={prefs.compact} live={live(c)} decision={decision} readOnly={ro}
      onOpen={(id, from) => show(id, from, !!decision)} onMove={move} onMenu={menu} />;
  };
  /** The card's More menu: copy its id or path, or (the chef's, with the owner key) archive it or bring it back. */
  const menu = async (c: Card, what: More) => {
    if (what === "id" || what === "path") return void (what === "id" ? copy(c.id, c.id) : copy(c.file, `${c.id}'s path`));
    if (ro) return;
    const r = await write("archive", { id: c.id, seen: c.updated, archived: what === "archive" });
    setSaid(r.ok ? { text: what === "archive" ? `Archived ${c.id}. Show it with Archived, or find it by search.` : `Brought ${c.id} back.` } : { text: `${c.id} not changed: ${r.why}`, bad: true });
  };
  const related = selected?.kind === "Card" && !selected.deferred ? selected : undefined;
  const card = related?.live ?? (open && !selected ? work.cardsById.get(open) : undefined);
  const needsDecision = decision || (!!open && overviewDecision.current?.id === open && !overviewDecision.current.restore);
  const results = useMemo(() => find.trim() ? findWorkItems(find, work) : null, [find, work]);
  const missingId = results?.length === 0 && /^[a-z][a-z0-9]*-?\d+(?:-s\d+)?$/i.test(find.trim()) ? find.trim().toUpperCase() : null;
  const none = words.length ? " for this search" : filtered ? " with these filters" : "";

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
        <BoardOptions heading={<><ListFilter aria-hidden size={16} /> Filters</>}>
          {work.items.length > 0 && <Menu label="Menu filter" value={scope} options={[
            { value: "", label: "All menus" }, ...work.items.map((m) => ({ value: m.id, label: m.id })), { value: NO_MENU, label: "No menu" },
          ]} onChange={filterMenu} />}
          <Menu label="Area" value={prefs.area} options={[{ value: "", label: "Every area" }, ...areas.map((a) => ({ value: a, label: a }))]} onChange={(area) => set({ area })} />
          <Toggle on={prefs.needs} onChange={(needs) => set({ needs })}>Needs me</Toggle>
          <Toggle on={prefs.archived} onChange={(archived) => set({ archived })}>Archived</Toggle>
          {filtered && <button type="button" className="board-link" onClick={() => (filterMenu(""), set({ area: "", needs: false }))}>Clear filters</button>}
        </BoardOptions>
        <BoardOptions heading={<><SlidersHorizontal aria-hidden size={16} /> View</>}>
          <Menu label="Layout" value={prefs.view} options={[{ value: "board", label: "Kanban" }, { value: "list", label: "List" }]} onChange={(view) => set({ view })} />
          <Menu<SortKey> label="Sort" value={prefs.sort} options={Object.entries(SORTS).map(([k, v]) => ({ value: k as SortKey, label: v.name }))} onChange={(sort) => set({ sort })} />
          <Toggle on={prefs.compact} onChange={(compact) => set({ compact })}>Compact</Toggle>
        </BoardOptions>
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
          {!s.ok ? (s.pending ? <p className="board-none">{s.why}</p> : <Missing file={s.file} why={s.why} />) : <>
            <div className="board-kanban">
              <section className={`board-strip${asks.length ? "" : " none"}`} aria-labelledby="board-waiting">
                <h2 id="board-waiting"><Hand aria-hidden size={18} /> Waiting on you <span className="count">{asks.length}</span></h2>
                {prefs.view === "board" && asks.length > 0 && (
                  <ScrollPane className="board-decision-list" label="Pending decisions">
                    {[...groups].map(([group, items]) => (
                      <section key={group}>
                        <h3>{group}</h3>
                        <ul role="list" aria-label={group}>{items.map(({ id, title }) => (
                          <li key={id}>
                            <a href={itemHref(id)} aria-current={id === selectedId || undefined} onClick={(e) => {
                              if (!plain(e) || e.shiftKey) return;
                              e.preventDefault();
                              show(id, e.currentTarget, true);
                            }}>
                              <span className="board-title">{title}</span><span className="board-decision-id">{id}</span>
                            </a>
                          </li>
                        ))}</ul>
                      </section>
                    ))}
                  </ScrollPane>
                )}
                <DecisionQueue items={asks}>{(item) => item.card ? face(item.card, true, item.action) : item.menu && <MenuTile item={item.menu} tab
                  current={selectedId === item.id} decision={item.action} onOpen={(id, from) => show(id, from, true)} />}</DecisionQueue>
              </section>
              {prefs.view === "list" ? <div>
                {menuList.length > 0 && <WorkTree items={menuList} current={selectedId ?? null} searching={words.length > 0}
                  openMenu={show} cardFace={(id) => {
                    const c = listCards?.get(id);
                    const item = work.byId.get(id);
                    return c ? face(c, true) : item?.kind === "Card" && item.live && !item.deferred ? null : undefined;
                  }} />}
                {ordinaryList?.length ? <ul className="board-card-list">{ordinaryList.map((c) => face(c, true))}</ul> : null}
                {!menuList.length && !ordinaryList?.length && <p className="board-none">No work items{none}.</p>}
              </div> : (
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
            {line && <details className="board-kitchen-disclosure"><summary>Work in progress</summary><Kitchen line={line} at={s.at} work={work.byId} /></details>}
          </>}
          </div>
        </div>
      </ScrollPane>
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
        related={related && <WorkItemSlices item={related} line={line} />} /> :
        selected && <WorkDialog key={selected.id} item={selected} line={line} back={parents.current.length > 0}
          returnTo={returned.current ?? undefined} decision={needsDecision} onFollow={follow} onClose={close} />}
      {history && <HistorySheet changes={s.history} cards={s.ok ? s.cards : []} write={write} onClose={() => setHistory(false)} />}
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



/** The part's answer, or why it can't say: still reading, or Missing naming the file. */
function show<T>(p: Part<T>, body: (v: T) => ReactNode) {
  if (p.ok) return body(p.value);
  return p.pending ? <p className="board-none">{p.why}</p> : <Missing file={p.file} why={p.why} />;
}

/** A cook or plate with no brief and no words in its records: said so, its code after, never the code alone. */
const NO_BRIEF = "Work with no brief";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The activity beside the lanes: current cook stations and checks first, historical numbers on demand. */
function Kitchen({ line: l, at, work }: { line: Line; at: number; work: ReadonlyMap<string, WorkItem> }) {
  return (
    <aside className="board-side sk" aria-labelledby="board-kitchen">
      <h2 id="board-kitchen">Work in progress</h2>
      <section aria-labelledby="board-cooks">
        <h3 id="board-cooks">Active cooks</h3>
        {show(l.cooks, (v) => {
          if (!v.length) return <p className="board-none">No cook has a to-do list.</p>;
          const busy = v.filter((c) => c.state !== "done" && c.state !== "ended");
          const cooks = busy.filter((c) => /\d/.test(c.name));
          const roles = busy.filter((c) => !/\d/.test(c.name));
          const row = (c: (typeof busy)[number]) => {
            const role = !/\d/.test(c.name);
            const item = work.get(c.name);
            const slice = item?.kind === "Slice" ? item : undefined;
            const what = slice?.title ?? c.title ?? (role ? cap(c.name) : (c.doing ?? NO_BRIEF));
            const task = c.note ?? (slice || c.title || role ? `${c.doing ?? "nothing in progress"} (${c.done} of ${c.total} done)` : `${c.done} of ${c.total} done`);
            return (
              <li key={c.name} className={c.state}>
                <b className="board-cook">{slice ? <a href={itemHref(slice.id)}>{what}</a> : what}</b>
                {slice && <span className="board-work-meta">{slice.parent.title} · {slice.phase}</span>}
                <span className="board-doing">
                  <span className="board-state">{cap(COOK_WORD[c.state])}</span>: {task}
                  {c.since !== null && ` · last change ${clockTime(c.since, at)}`}
                  {!role && ` · ${c.name}`}
                </span>
              </li>
            );
          };
          const past = v.length - busy.length;
          return (
            <>
              {cooks.length ? <ul className="board-cooks">{cooks.map(row)}</ul> : <p className="board-none">No active cook stations.</p>}
              {(past > 0 || roles.length > 0) && <details className="board-group-line">
                <summary>Other activity</summary>
                {roles.length > 0 && <ul className="board-cooks">{roles.map(row)}</ul>}
                {([["done", "Done"], ["ended", "Ended"]] as const).map(([st, name]) => {
                  const these = v.filter((c) => c.state === st);
                  return these.length > 0 && (
                    <details key={st} className="board-group-line">
                      <summary><b>{name}</b> ({these.length})</summary>
                      <ul className="board-names">
                        {these.map((c) => <li key={c.name}>{c.title ?? NO_BRIEF}<span className="board-code"> · {c.name}</span></li>)}
                      </ul>
                    </details>
                  );
                })}
              </details>}
            </>
          );
        })}
      </section>
      <section aria-labelledby="board-plates">
        <h3 id="board-plates">Independent checks</h3>
        {show(l.plates, (v) => {
          if (!v.length) return <p className="board-none">No one has checked a plate yet.</p>;
          // An unresolved check stays current while its card is underway, even after the cook stops.
          const working = l.cooks.ok ? new Set(l.cooks.value.filter((c) => c.state !== "done" && c.state !== "ended").map((c) => c.name.toUpperCase())) : null;
          const live = (p: (typeof v)[number]) => {
            const item = work.get(p.slice);
            const status = item?.kind === "Slice" ? item.parent.live?.status : undefined;
            return status === "doing" || status === "review" || (working ? working.has(p.slice.toUpperCase()) : !!p.at && at - Date.parse(p.at) < DAY);
          };
          const trouble = v.filter((p) => p.verdict !== "PASS" && live(p));
          const older = v.filter((p) => p.verdict !== "PASS" && !live(p));
          const passed = v.filter((p) => p.verdict === "PASS");
          // The slice and commit follow the words, small, for the reader who wants them.
          const code = (p: (typeof v)[number]) => [p.slice, p.commit && `at ${p.commit}`].filter(Boolean).join(" ");
          return (
            <>
              {trouble.length > 0 && (
                <ul className="board-trouble">
                  {trouble.map((p) => (
                    <li key={p.slice}>
                      <b>{p.title ?? NO_BRIEF}</b>
                      <span className="board-doing">
                        <span className="board-state">{cap(VERDICT_WORD[p.verdict])}</span> · {code(p)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {trouble.length === 0 && <p className="board-none">No check issues on active work.</p>}
              {older.length > 0 && (
                <details className="board-group-line">
                  <summary>
                    <b>Earlier trouble</b> ({older.length})
                  </summary>
                  <ul className="board-names">
                    {older.map((p) => (
                      <li key={p.slice}>
                        {p.title ?? NO_BRIEF}: {VERDICT_WORD[p.verdict]}
                        <span className="board-code"> · {code(p)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {passed.length > 0 && (
                <details className="board-group-line">
                  <summary>
                    <b>Passed</b> ({passed.length})
                  </summary>
                  <ul className="board-names">
                    {passed.map((p) => (
                      <li key={p.slice}>
                        {p.title ?? NO_BRIEF}
                        <span className="board-code"> · {code(p)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          );
        })}
      </section>
      <details className="board-group-line">
        <summary>Today’s numbers</summary>
        {show(l.decisions, (n) => <p><b>{n}</b> decisions today</p>)}
        {show(l.faults, (f) => <p><b>{f.changed} of {f.logged}</b> faults today turned into kitchen changes</p>)}
        {l.hypotheses && show(l.hypotheses, (h) => <p>Hypotheses {h.measured ? <><b>measured</b>, {h.from} to {h.to}</> : <><b>not measured</b>: only one wave so far</>}</p>)}
        {l.hypotheses?.ok && l.hypotheses.value.measured && (
          <table className="board-rows">
            <thead><tr><th scope="col">Hypothesis</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
            <tbody>{l.hypotheses.value.rows.map((r) => <tr key={r.label}><td>{r.label}</td><td>{r.before}</td><td>{r.after}</td></tr>)}</tbody>
          </table>
        )}
      </details>
    </aside>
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
    if (d && !d.open) d.showModal();
    // showModal focuses the first control it can, which in a read-only sheet is Close at the foot: open at the top.
    if (self && d) d.focus();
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

type SheetProps = WorkChrome & { c: Card; runs?: VerificationRuns; chef: string; write: Write; onMove: Move; onSaid: (s: Said) => void; back: boolean; decision: boolean; related?: ReactNode };

/** An open card. [ and ] move it here too, when the keyboard is not in a field. */
function Sheet({ c, runs, chef, write, onClose, onMove, onSaid, back, decision, related, onFollow, returnTo }: SheetProps) {
  const ro = useContext(ReadOnly);
  const by = proposer(c);
  const proposed = suggestedChecks(c);
  const pri = priorityOf(c);
  const [mode, setMode] = useState<"read" | "edit" | "split">("read");
  const [why, setWhy] = useState("");
  const act = async (action: string, input: Record<string, unknown>) => {
    const r = await write(action, { id: c.id, seen: c.updated, ...input });
    setWhy(r.ok ? "" : r.why);
    return r;
  };
  const forward = beside(c, 1);
  const blocked = forward === "done" ? doneBlocked(c, runs) : forward === "ready" && !c.acceptance.length ? "Accept a check before moving to Ready." : null;
  const target = decision ? [
    ro ? ".board-sheet-verification h3" : ".board-mark-done", ".board-look-due summary", ".board-proposed-title",
    ".board-suggestions-title", ro ? ".board-sheet-verification h3" : ".board-approve", ".board-properties summary",
  ][asksOf(c, runs)[0]?.rank ?? 5] : undefined;
  const approveIdea = async () => {
    if ((await act("approve", {})).ok) onSaid({ text: `${c.id} approved. It stays in Ideas.` });
  };
  const keys = (e: KeyboardEvent) => {
    if (!plain(e) || inField(e.target)) return;
    if (e.key === "[" || e.key === "]") (e.preventDefault(), void onMove(c, e.key === "[" ? beside(c, -1) : forward));
  };
  const report = c.kind === "bug" || c.kind === "security";
  return (
    <WorkSheet onClose={onClose} onFollow={onFollow} onKeyDown={keys} decision={target} returnTo={returnTo}>
        <header>
          <div className="board-work-top-bar board-card-type" data-card-kind={c.kind} aria-hidden="true" />
          <div className="board-sheet-kicker">
            <div className="board-meta board-sheet-meta">
              <code className="board-id">{c.id}</code>
              {c.kind && <span>{cap(c.kind)}</span>}
              {pri && <span className={`board-pri${pri.proposed ? " proposed" : ""}`} title={pri.proposed ? "Proposed priority" : "Priority"}>{pri.p}</span>}
            </div>
            <ColumnPicker card={c} runs={runs} move={onMove} readOnly={ro} />
            <button type="button" className="btn small ghost board-close" onClick={onClose}><span>{back ? "Back" : "Close"}</span></button>
          </div>
          <h2 id="board-card-title">{c.title}</h2>
          {c.status === "idea" && c.approvedAt && <p className="board-meta board-approved" role="status">Approved idea</p>}
          {(c.agent || c.agentModel) && <div className="board-sheet-byline"><CardAssignee card={c} /></div>}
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
          <>
            {!report && <CardBrief body={c.body} />}
            <section className="board-sheet-verification">
              <h3>Done when</h3>
              {c.acceptance.length ? <Verification c={c} runs={runs} chef={chef} act={act} /> : (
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
            {report ? <details className="board-reading-disclosure board-description">
              <summary>Read full description</summary>
              <div className="board-body board-report"><Markdown remarkPlugins={[remarkGfm]} components={{
                img: ({ node: _node, ...image }) => <img {...image} loading="lazy" referrerPolicy="no-referrer" />,
              }}>{c.body}</Markdown></div>
            </details> : <CardDescription body={c.body} />}
            <details className="board-reading-disclosure board-properties">
              <summary>Card properties</summary>
              <p className="board-meta board-sheet-meta">
                <span>Area: {c.area}</span>
                <span>Owner: {c.owner}</span>
                <CardAssignee card={c} prefix={by ? "Proposed by " : "Assigned to "} />
              </p>
              <fieldset className="board-fieldset" disabled={ro}>
                <h3>Priority</h3>
                <p className="board-sizes" role="group" aria-label="Priority">
                  {PRIORITIES.map((p) => (
                    <button key={p} type="button" className="btn small" aria-pressed={c.priority === p} onClick={() => act("priority", { priority: c.priority === p ? null : p })}>
                      <span>{p}</span>
                    </button>
                  ))}
                </p>
                <Size c={c} chef={chef} act={act} />
              </fieldset>
            </details>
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
            {related}
            <CardHistory key={c.id} log={c.log} chef={chef} />
          </>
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

function Verification({ c, runs, chef, act }: { c: Card; runs?: VerificationRuns; chef: string; act: Act }) {
  const ro = useContext(ReadOnly);
  const { looks, passed: count, outcome, tone } = verificationOf(c, runs);
  const checks = c.acceptance.map((i) => {
    const published = publishedCheck(c, i, runs);
    return { i, state: checkState(i, published?.state, looks), detail: published?.detail };
  });
  return (
    <>
      <div className="board-verification" role="status" data-state={tone}>
        <div>{outcome && <strong>{outcome}</strong>}<span className="board-meta">{count} of {checks.length} checks passed</span></div>
        <div className="board-verification-meter" aria-hidden="true">
          {checks.map(({ i, state }) => <span key={i.id} data-state={state} />)}
        </div>
      </div>
      <ul className="board-checks board-verification-checks">
        {checks.map(({ i, state, detail }, n) => (
          <li key={i.id} className={`board-check${looks > 0 && i.how === "look" && i.verified?.result !== "pass" ? " board-look-due" : ""}`}>
            <details>
              <summary>
                <span className="board-check-number">{n + 1}</span>
                <strong>{i.text}</strong>
                <span className="board-check-state" data-state={state}>{CHECK_WORD[state]}</span>
              </summary>
              <div className="board-verification-detail">
                <Metric how={i.how} command={i.command} why={i.why} chef={chef} />
                {detail && <pre>{detail}</pre>}
                {i.claim && (
                  <p className="board-agent">
                    {i.claim.by} says it {i.claim.result === "pass" ? "passes" : "fails"}, <Age since={Date.parse(i.claim.at)} />
                    {i.claim.note && `: ${i.claim.note}`}. Evidence:{" "}
                    {/^https?:\/\//i.test(i.claim.evidence) ? (
                      <a href={i.claim.evidence} target="_blank" rel="noreferrer">{i.claim.evidence}</a>
                    ) : <code>{i.claim.evidence}</code>}
                  </p>
                )}
                {i.verified && (
                  <p className="board-meta">
                    {i.verified.result === "pass" ? "Passed" : "Failed"} by {i.verified.by}, <Age since={Date.parse(i.verified.at)} />
                    {i.verified.note && `: ${i.verified.note}`}.
                  </p>
                )}
              </div>
            </details>
            {looks > 0 && i.how === "look" && i.verified?.result !== "pass" && (
              <fieldset className="board-fieldset" disabled={ro}><LookVerdict item={i.id} act={act} /></fieldset>
            )}
          </li>
        ))}
      </ul>
    </>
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

type Act = (action: string, input: Record<string, unknown>) => Promise<Written>;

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

/** The card's size: the agent's estimate, shown, never asked of the chef. He may change it; then it is his. */
function Size({ c, chef, act }: { c: Card; chef: string; act: Act }) {
  const e = c.estimate;
  const [to, setTo] = useState<string | null>(null);
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    if (to?.trim() && (await act("estimate", { range: to.trim() })).ok) setTo(null);
  };
  return (
    <section>
      <h3>Size</h3>
      {to === null ? (
        <p className="board-estimate">
          {!e ? (
            "Not estimated yet. The agent sizes it, not you."
          ) : e.confidence ? (
            <>
              {e.by} estimates <b>{sizeOf(e)}</b>, confidence {e.confidence} of 5: {e.why}
            </>
          ) : (
            <>
              {e.by === chef ? "You" : e.by} set it to <b>{sizeOf(e)}</b>.
            </>
          )}{" "}
          <button type="button" className="board-link" onClick={() => setTo(e?.range ?? "")}>
            Change
          </button>
        </p>
      ) : (
        <form className="board-add" onSubmit={save}>
          <label className="field">
            <span className="lbl">Size in % of your week</span>
            <span className="wrap">
              <input value={to} autoFocus autoComplete="off" spellCheck={false} placeholder="0.3-0.7" onChange={(ev) => setTo(ev.target.value)} />
            </span>
          </label>
          <p className="board-actions">
            <button type="submit" className="btn small primary" disabled={!to.trim()}>
              <span>Save</span>
            </button>
            <button type="button" className="btn small ghost board-close" onClick={() => setTo(null)}>
              <span>Cancel</span>
            </button>
          </p>
        </form>
      )}
    </section>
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
