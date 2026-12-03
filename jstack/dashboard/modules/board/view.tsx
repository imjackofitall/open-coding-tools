"use client";
// The board's tools, Waiting on you, and its five lanes. Menu, Card and Slice relations open in the right rail;
// otherwise the rail shows the kitchen line. Only the List switch changes lanes to a list.
// Keys: `/` searches, an id typed anywhere jumps to it, `n` adds an idea, Enter opens an item, `[` and `]`
// move it a lane, arrows move between cards; a card can be dragged to any lane. An open card shows the human's
// words, verification progress, the agents' suggestions to accept or reject, and the log. The rules (Ready needs
// a check, Done needs every check passed) are core/cards';
// a refused write says why.
import { Bot, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck, Ellipsis, Hand, Search, X } from "lucide-react";
import { createContext, type CSSProperties, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent as Click, type PointerEvent as Press, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewProps, Written } from "../../core/contract";
import { type Card, type Item, PRIORITIES, sizeOf, STATUSES, type Status, type Suggestion, suggestedChecks } from "../../core/cards";
import { inField } from "../../core/shell/keys";
import { useOwner } from "../../core/shell/owner";
import { Age, Missing } from "../../core/ui/ui";
import {
  agentLine,
  asksOf,
  beside,
  CHECK_WORD,
  checkState,
  clockTime,
  COOK_WORD,
  DEFAULT_PREFS,
  doneBlocked,
  eyesOf,
  forYou,
  LANE_NAMES,
  type Live,
  liveOf,
  matches,
  passed,
  latest,
  plainLog,
  priorityOf,
  type Prefs,
  proposer,
  publishedCheck,
  readPrefs,
  type SortKey,
  SORTS,
  sortCards,
  todoOf,
  typedId,
  VERDICT_WORD,
  verificationOf,
  type VerificationRuns,
  waitingOnYou,
  wordsOf,
} from "./face";
import type { Board } from "./index";
import { type Change, newSince, pressOf, refusal, said, stateOf } from "./history";
import type { Line, Part } from "./line";
import { menuNeedsApproval } from "./menu-lane";
import { exactWorkId, findWorkItems, indexWork, itemHref, itemMatches, MenuTile, WorkInspector, type WorkItem, WorkTree } from "./work-items-view";
import "./board.css";

type Write = ViewProps<Board>["write"];
type Said = { text: string; bad?: boolean } | null;
type Move = (c: Card, to: Status | undefined) => Promise<void>;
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
// Versioned: the default sort became priority, and a choice saved before then said "Last changed" only because it
// was the default.
const PREFS = "dash.board.2";
const FIND = "dash.board.find";
const MENU_SCOPE = "dash.board.menu";
const NO_MENU = "-";
/** When the chef last opened History, per browser: changes after it count as new in the top bar. */
const HISTORY_SEEN = "dash.board.history-seen";
/** The search filters once per burst of keys, as makersketch's does. */
const SEARCH_MS = 150;
/** How long a typed id waits for a longer one (PS-1, then PS-12). */
const TYPED_MS = 800;
/** How many cards Waiting on you lists before "Show all": two rows at most, so the lanes start on the first screen. */
const ASKS_SHOWN = 4;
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
  const [checks, setChecks] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [allAsks, setAllAsks] = useState(false);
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
  // The card a jump went to: drawn whatever the filters say, then focused and flashed.
  const [jumped, setJumped] = useState<{ id: string; n: number } | null>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const inspectorTitle = useRef<HTMLHeadingElement>(null);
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
  const inspectedCard = selected?.kind === "Card" ? selected : selected?.kind === "Slice" ? selected.parent : undefined;
  const scope = menuFilter === NO_MENU || work.byId.get(menuFilter)?.kind === "Menu" ? menuFilter : "";
  const unseen = newSince(s.history, historySeen);
  const relatedIds = useRef(work.byId);
  ids.current = work.ids;
  relatedIds.current = work.byId;

  const set = (p: Partial<Prefs>) =>
    setPrefs((old) => {
      const next = { ...old, ...p };
      try {
        localStorage.setItem(PREFS, JSON.stringify(next));
      } catch {}
      return next;
    });
  const filterMenu = (id: string) => {
    setJumped(null);
    setMenuFilter(id);
    try {
      localStorage.setItem(MENU_SCOPE, id);
    } catch {}
  };
  const search = (text: string, now = false) => {
    setJumped(null);
    setFind(text);
    try {
      sessionStorage.setItem(FIND, text);
    } catch {}
    clearTimeout(later.current);
    if (now) setQuery(text);
    else later.current = setTimeout(() => setQuery(text), SEARCH_MS);
  };
  const jump = (id: string) => {
    if (relatedIds.current.has(id)) {
      const href = itemHref(id);
      if (location.hash === href) inspectorTitle.current?.focus();
      else location.hash = href;
    } else setJumped((j) => ({ id, n: (j?.n ?? 0) + 1 }));
  };

  useEffect(() => {
    try {
      setPrefs(readPrefs(localStorage.getItem(PREFS)));
      setMenuFilter(localStorage.getItem(MENU_SCOPE) ?? "");
      const f = sessionStorage.getItem(FIND) ?? "";
      setFind(f);
      setQuery(f);
      setHistorySeen(Number(localStorage.getItem(HISTORY_SEEN)) || 0);
    } catch {}
    const read = () => {
      setOpen(at(location.hash));
      setChecks(null);
    };
    let typed = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // In the capture phase, so the shell's keys (digits open modules, / searches them) see these as taken.
    const key = (e: globalThis.KeyboardEvent) => {
      if (!plain(e) || inField(e.target) || document.querySelector("dialog[open]")) return;
      if (e.key === "/") return (e.preventDefault(), field.current?.focus());
      if (e.key === "Escape" && inspectorTitle.current && !document.querySelector(".board-pop")) return (e.preventDefault(), (location.hash = "board"));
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
    if (selectedId) inspectorTitle.current?.focus();
    else if (!open && inspected.current) {
      const id = CSS.escape(inspected.current);
      (wrap.current?.querySelector<HTMLElement>(`[data-id="${id}"], [data-work-link="${id}"]`) ?? field.current)?.focus();
    }
    inspected.current = selectedId ?? null;
  }, [selectedId, open]);

  // A jump lands once the card is drawn: in view, focused and flashed.
  useEffect(() => {
    if (!jumped) return;
    const el = document.querySelector<HTMLElement>(`.board-main [data-card][data-id="${CSS.escape(jumped.id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.focus({ preventScroll: true });
    el.classList.add("flash");
    const t = setTimeout(() => el.classList.remove("flash"), 1600);
    return () => (clearTimeout(t), el.classList.remove("flash"));
  }, [jumped]);

  // A long lane, and the kitchen panel, scroll on their own and end at the window's foot, so nothing on the first
  // screen is below the fold. Measured, because the heading, the bar and the strip above them vary in height.
  useEffect(() => {
    const fit = () => {
      const box = wrap.current;
      if (!box) return;
      // What the page draws under the board: each enclosing sheet's padding and edge.
      let below = 0;
      for (let el = box.parentElement; el && el !== document.body; el = el.parentElement) {
        const st = getComputedStyle(el);
        below += parseFloat(st.paddingBottom) + parseFloat(st.borderBottomWidth);
      }
      const foot = innerHeight - below - scrollY;
      const room = (el: Element | null | undefined, after = 0) => el && `${Math.max(192, Math.floor(foot - el.getBoundingClientRect().top - after))}px`;
      const main = box.querySelector(".board-main")?.getBoundingClientRect();
      const ln = lanes.current?.getBoundingClientRect();
      const set = (name: string, v: string | null | undefined) => (v ? box.style.setProperty(name, v) : box.style.removeProperty(name));
      set("--lanes-max", room(lanes.current, main && ln ? main.bottom - ln.bottom : 0));
      set("--side-max", room(box.querySelector(".board-side")));
    };
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(document.body);
    addEventListener("resize", fit);
    return () => (seen.disconnect(), removeEventListener("resize", fit));
  }, [!!selected]);

  const show = (id: string | null) => {
    if (!id && open) setFocus(open);
    location.hash = id ? itemHref(id) : "board";
  };
  const move: Move = async (c, to) => {
    if (!to || to === c.status) return;
    const item = work.byId.get(c.id);
    if (item?.kind === "Card" && item.deferred) return;
    if (ro) return;
    setFocus(c.id);
    // An idea moved to Ready is approved: its proposed checks become the chef's in the same step.
    if (c.status === "idea" && to === "ready") {
      const r = await write("approve", { id: c.id, seen: c.updated });
      return setSaid(r.ok ? { text: approved(c) } : { text: `${c.id} not approved: ${r.why}`, bad: true });
    }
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
    if (c.id === jumped?.id) return true;
    if ((c.archived && !prefs.archived && !words.length) || (prefs.area && c.area !== prefs.area) || (prefs.needs && !asksOf(c, runs).length)) return false;
    const item = work.byId.get(c.id);
    const parent = item?.kind === "Card" ? item.menu : null;
    if (scope && scope !== (parent?.id ?? NO_MENU)) return false;
    if (!words.length) return true;
    return (exactQuery ? c.id === exactQuery : matches(c, words)) ||
      (item?.kind === "Card" && (item.slices.some(finds) || finds(item.menu)));
  }), prefs.sort);
  const menuItems = work.items.filter((m) =>
    (!scope || m.id === scope) && (!prefs.area || m.cards.some((c) => c.live?.area === prefs.area)) &&
    (finds(m) || m.cards.some((c) => finds(c) || c.slices.some(finds))),
  );
  const menuApprovals = menuItems.filter(menuNeedsApproval);
  const shownMenus = prefs.needs ? menuApprovals : menuItems;
  const strip = waitingOnYou(shown, runs);
  const asks = [
    ...menuApprovals.map((m) => ({ id: m.id, title: m.title, what: "Approve implementation plan" })),
    ...strip.map((c) => ({ id: c.id, title: c.title, what: asksOf(c, runs).map((a) => a.what).join("; ") })),
  ];
  const todo = todoOf(strip, runs);
  const eyes = eyesOf(strip, runs);
  // Searches and jumps include Done, even while its toggle is off.
  const doneShown = prefs.done || shown.some((c) => c.status === "done" && (words.length > 0 || c.id === jumped?.id)) ||
    (words.length > 0 && shownMenus.some((m) => m.lane === "done")) ||
    (selected?.kind === "Menu" ? selected.lane === "done" : inspectedCard?.live?.status === "done");
  const lanesShown = STATUSES.filter((st) => st !== "done" || doneShown);
  const menuList = prefs.view === "list" && prefs.needs
    ? menuItems.filter((m) => menuNeedsApproval(m) || shown.some((c) => m.cards.some((child) => child.id === c.id)))
    : menuItems;
  const ordinaryList = prefs.view === "list"
    ? lanesShown.flatMap((st) => shown.filter((c) => c.status === st && !work.byId.has(c.id)))
    : [];
  const line = s.line;
  const live = (c: Card) => liveOf(c, line?.cooks.ok ? line.cooks.value : [], line?.plates.ok ? line.plates.value : []);
  const face = (c: Card, tab: boolean) => {
    const item = work.byId.get(c.id);
    return <Face key={c.id} c={c} runs={runs} parent={item?.kind === "Card" ? item.menu.id : undefined} current={c.id === selectedId} tab={tab} compact={prefs.compact} live={live(c)} onOpen={show} onMove={move} onMenu={menu} />;
  };
  /** The card's More menu: copy its id or path, or (the chef's, with the owner key) archive it or bring it back. */
  const menu = async (c: Card, what: More) => {
    if (what === "id" || what === "path") return void (what === "id" ? copy(c.id, c.id) : copy(c.file, `${c.id}'s path`));
    if (ro) return;
    const r = await write("archive", { id: c.id, seen: c.updated, archived: what === "archive" });
    setSaid(r.ok ? { text: what === "archive" ? `Archived ${c.id}. Show it with Archived, or find it by search.` : `Brought ${c.id} back.` } : { text: `${c.id} not changed: ${r.why}`, bad: true });
  };
  const card = selected
    ? inspectedCard && checks === inspectedCard.id && !inspectedCard.deferred ? inspectedCard.live : undefined
    : open ? work.cardsById.get(open) : undefined;
  const results = resultsOpen && find.trim() ? findWorkItems(find, work) : null;
  const none = words.length ? " for this search" : filtered ? " with these filters" : "";

  return (
    <ReadOnly.Provider value={ro}>
      {s.ok && s.problems.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
      {s.menuProblems?.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
      {s.verificationProblem && <Missing file={s.verificationProblem.file} why={s.verificationProblem.why} />}
      {/* One row in four groups: find a card, filter the cards, choose how they are shown, make one. */}
      <div className="board-bar" role="toolbar" aria-label="Find, filter and view the board">
        <form
          className="board-group"
          role="search"
          onFocus={() => setResultsOpen(true)}
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setResultsOpen(false)}
          onSubmit={(e) => {
            e.preventDefault();
            const [found, next] = findWorkItems(find, work);
            if (found && !next) {
              const id = found.id;
              search(work.byId.has(id) ? "" : find, true);
              setResultsOpen(false);
              jump(id);
            } else search(find, true);
          }}
        >
          <label className="board-find">
            <Search aria-hidden size={16} />
            <input
              ref={field}
              aria-label="Search work items by title or ID"
              aria-keyshortcuts="/"
              value={find}
              onChange={(e) => (setResultsOpen(true), search(e.target.value))}
              onKeyDown={(e) => e.key === "Escape" && (find ? search("", true) : e.currentTarget.blur())}
              placeholder="Search work items"
              autoComplete="off"
              spellCheck={false}
            />
            {find ? (
              <button type="button" className="board-clear" aria-label="Clear search" onClick={() => (search("", true), field.current?.focus())}>
                <X aria-hidden size={14} strokeWidth={2.4} />
              </button>
            ) : (
              <kbd aria-hidden>/</kbd>
            )}
          </label>
          {results && (
            <div className="board-results">
              <p className="board-none" role="status">{results.length ? `${results.length} ${results.length === 1 ? "match" : "matches"}` : "No work items match."}</p>
              {results.length > 0 && <ul className="board-work-rows" aria-label="Search results">{results.map((item) => (
                <li key={item.id}>
                  <a href={itemHref(item.id)} onClick={(e) => {
                    if (!plain(e) || e.shiftKey) return;
                    e.preventDefault();
                    search("", true);
                    setResultsOpen(false);
                    if (work.byId.has(item.id)) jump(item.id);
                    else show(item.id);
                  }}>
                    <b>{item.title}</b><span className="board-work-meta">{item.kind} <code>{item.id}</code></span>
                  </a>
                </li>
              ))}</ul>}
            </div>
          )}
        </form>
        <div className="board-group" role="group" aria-label="Filter">
          {work.items.length > 0 && <Menu label="Menu filter" value={scope} options={[
            { value: "", label: "All menus" },
            ...work.items.map((m) => ({ value: m.id, label: m.id })),
            { value: NO_MENU, label: "No menu" },
          ]} onChange={filterMenu} />}
          <Menu label="Area" value={prefs.area} options={[{ value: "", label: "Every area" }, ...areas.map((a) => ({ value: a, label: a }))]} onChange={(area) => set({ area })} />
          <Toggle on={prefs.needs} onChange={(needs) => set({ needs })}>
            Needs me
          </Toggle>
          <Toggle on={prefs.archived} onChange={(archived) => set({ archived })}>
            Archived
          </Toggle>
          {filtered && (
            <button type="button" className="board-link" onClick={() => (filterMenu(""), set({ area: "", needs: false }))}>
              Clear filters
            </button>
          )}
        </div>
        <div className="board-group" role="group" aria-label="View">
          <Menu<SortKey> label="Sort" value={prefs.sort} options={Object.entries(SORTS).map(([k, v]) => ({ value: k as SortKey, label: v.name }))} onChange={(sort) => set({ sort })} />
          <Toggle on={prefs.compact} onChange={(compact) => set({ compact })}>
            Compact
          </Toggle>
          <Toggle on={prefs.done} onChange={(done) => set({ done })}>
            Done
          </Toggle>
          <Toggle on={prefs.view === "list"} onChange={(on) => set({ view: on ? "list" : "board" })}>
            List
          </Toggle>
        </div>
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
            History{unseen > 0 && <b className="board-new">{unseen} new</b>}
          </button>
          <button type="button" className="board-tool primary" disabled={ro} onClick={() => setAdding(true)}>
            New idea
          </button>
        </div>
      </div>
      <p className={`board-said${said?.bad ? " bad" : ""}`} role="status">
        {said?.text}
      </p>
      <div className={`board-wrap${line || selected ? " with-line" : ""}`} ref={wrap}>
        <div className="board-main" onKeyDown={keys}>
          {!s.ok ? (
            s.pending ? (
              <p className="board-none">{s.why}</p>
            ) : (
              <Missing file={s.file} why={s.why} />
            )
          ) : (
            <>
              {/* What needs the chef: the work items are also in their own lanes. */}
              <section className={`board-strip${asks.length ? "" : " none"}`} aria-labelledby="board-waiting">
                <h2 id="board-waiting">
                  <Hand aria-hidden size={20} strokeWidth={2} /> Waiting on you <span className="count">{asks.length}</span>
                </h2>
                {eyes > 0 && (
                  <p className="board-meta">
                    {eyes === 1 ? "1 check waits" : `${eyes} checks wait`} on your eyes: no command can prove {eyes === 1 ? "it" : "them"}.
                  </p>
                )}
                {asks.length ? (
                  <>
                    {menuApprovals.length > 0 && <p className="board-todo">Approve {menuApprovals.length === 1 ? "1 implementation plan" : `${menuApprovals.length} implementation plans`}.</p>}
                    {todo && <p className="board-todo">{todo}.</p>}
                    {/* One line a card, in words: what it wants, then its title, its id last. The card itself is in
                        its lane, so its face is not drawn twice. The first rows, then the rest on asking. */}
                    <ul className="board-asks-list">
                      {(allAsks ? asks : asks.slice(0, ASKS_SHOWN)).map((item) => (
                        <li key={item.id}>
                          <button type="button" className="board-ask" onClick={() => show(item.id)}>
                            <b>{item.what}</b> {item.title} <code className="board-id">{item.id}</code>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {asks.length > ASKS_SHOWN && (
                      <button type="button" className="board-link" onClick={() => setAllAsks(!allAsks)}>
                        {allAsks ? "Show fewer" : `Show all ${asks.length}`}
                      </button>
                    )}
                  </>
                ) : (
                  <p className="board-none">Nothing waits on you{none}: no plan to approve, no card to approve or mark Done, no check to accept or sign off, no suggestion to answer.</p>
                )}
              </section>
              {prefs.view === "list" ? (
                <>
                  {menuList.length > 0 && <WorkTree items={menuList} current={selectedId ?? null} searching={words.length > 0} />}
                  {ordinaryList.length > 0 && <List cards={ordinaryList} runs={runs} onOpen={show} />}
                  {!menuList.length && !ordinaryList.length && <p className="board-none">No work items{none}.</p>}
                </>
              ) : (
                <div className="board-lanes" ref={lanes} style={{ "--lanes": lanesShown.length } as CSSProperties}>
                  {lanesShown.map((st) => {
                    const here = shown.filter((c) => c.status === st);
                    const menus = shownMenus.filter((m) => m.lane === st);
                    const count = here.length + menus.length;
                    return (
                      <section
                        key={st}
                        className={`board-lane${over === st ? " over" : ""}`}
                        aria-labelledby={`board-${st}`}
                        onDragOver={(e) => (e.preventDefault(), over !== st && setOver(st))}
                        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                        onDrop={(e) => drop(st, e)}
                      >
                        <h2 id={`board-${st}`}>
                          {LANE_NAMES[st]} <span className="count">{count}</span>
                        </h2>
                        {count ? (
                          <ul data-lane={st}>
                            {menus.map((m, n) => <MenuTile key={m.id} item={m} tab={n === 0} current={selectedId === m.id} />)}
                            {here.map((c, n) => face(c, n === 0 && !menus.length))}
                          </ul>
                        ) : <p className="board-none">{none ? `Nothing here${none}.` : NONE[st]}</p>}
                      </section>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
        {selected ? <WorkInspector item={selected} line={line} titleRef={inspectorTitle} onClose={() => show(null)} onChecks={setChecks} /> :
          line && <Kitchen line={line} at={s.at} work={work.byId} />}
      </div>
      {adding && !ro && (
        <NewIdea
          areas={areas}
          write={write}
          onDone={(id) => {
            setAdding(false);
            if (id) (setSaid({ text: `Added ${id}.` }), setFocus(id));
          }}
        />
      )}
      {card && <Sheet key={card.id} c={card} runs={runs} chef={s.chef} write={write} onClose={() => selected ? setChecks(null) : show(null)} onMove={move} onSaid={setSaid} />}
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

/** A menu button: its list of choices opens under it. Escape, a choice, a click elsewhere or a scroll closes it.
 *  The list is placed against the window, so a lane that scrolls on its own never clips it. */
function Menu<T extends string>({
  label,
  value,
  options,
  onChange,
  trigger,
  className = "",
  disabled = false,
}: { label: string; value: T; options: { value: T; label: string; blocked?: string | null }[]; onChange: (v: T) => void; trigger?: ReactNode; className?: string; disabled?: boolean }) {
  const [at, setAt] = useState<CSSProperties | null>(null);
  const open = at !== null;
  const setOpen = (on: boolean) => {
    const r = box.current?.getBoundingClientRect();
    // The list opens from its button's left edge and scrolls inside its own frame if it reaches the window's foot.
    setAt(on && r ? { top: r.bottom + 4, maxHeight: innerHeight - r.bottom - 12, left: r.left } : null);
  };
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setAt(null);
    // The page scrolling moves the button from under the list; the list scrolling inside itself does not.
    const moved = (e: Event) => !box.current?.contains(e.target as Node) && setAt(null);
    addEventListener("pointerdown", away);
    addEventListener("scroll", moved, true);
    addEventListener("resize", moved);
    return () => (removeEventListener("pointerdown", away), removeEventListener("scroll", moved, true), removeEventListener("resize", moved));
  }, [open]);
  const current = options.find((o) => o.value === value)?.label ?? label;
  return (
    <span
      className={`board-menu ${className}`}
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        box.current?.querySelector("button")?.focus();
      }}
    >
      <button type="button" className="board-tool" disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${current}`} onClick={() => setOpen(!open)}>
        {trigger ?? (
          <>
            {current} <ChevronDown aria-hidden size={12} strokeWidth={2.4} />
          </>
        )}
      </button>
      {open && (
        <span className="board-pop" role="menu" aria-label={label} style={at ?? undefined}>
          {options.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} disabled={!!o.blocked} title={o.blocked ?? undefined} onClick={() => (setOpen(false), onChange(o.value))}>
              {o.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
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

/** The card's lane, ‹ [Lane ▾] ›: the badge lists every other lane, the arrows move it one along. */
function LaneMove({ c, onMove, blocked }: { c: Card; onMove: Move; blocked: string | null }) {
  const ro = useContext(ReadOnly);
  const arrow = (by: -1 | 1) => {
    const to = beside(c, by);
    const Icon = by < 0 ? ChevronLeft : ChevronRight;
    return (
      <button type="button" className="board-arrow" disabled={!to || ro || (to === "done" && !!blocked)} aria-label={to ? `Move ${c.id} to ${LANE_NAMES[to]}` : `${c.id} is in the ${by < 0 ? "first" : "last"} lane`} data-tip={to === "done" && blocked ? blocked : to ? `Move to ${LANE_NAMES[to]}` : undefined} onClick={() => onMove(c, to)}>
        <Icon aria-hidden size={13} strokeWidth={2.4} />
      </button>
    );
  };
  return (
    <span className="board-lane-move" role="group" aria-label={`${c.id}'s lane`}>
      {arrow(-1)}
      <Menu<Status>
        label={`${c.id}'s lane`}
        className="board-lane-menu"
        value={c.status}
        options={STATUSES.filter((st) => st !== c.status).map((st) => ({ value: st, label: LANE_NAMES[st], blocked: st === "done" ? blocked : null }))}
        onChange={(to) => onMove(c, to)}
        disabled={ro}
        trigger={
          <span className="board-lane-name">
            <span className="board-lane-label">{LANE_NAMES[c.status]}</span> <ChevronDown aria-hidden size={11} strokeWidth={2.4} />
          </span>
        }
      />
      {arrow(1)}
    </span>
  );
}

/** The same live check states shown in the card, without counting cook claims as passes. */
function Progress({ c, runs, looks }: { c: Card; runs?: VerificationRuns; looks: number }) {
  if (!c.acceptance.length) return suggestedChecks(c).length ? null : <p className="board-progress">No checks yet</p>;
  const count = passed(c, runs);
  return (
    <p className="board-progress">
      <span>
        Checks <b>{count}/{c.acceptance.length}</b>
      </span>
      <span className="board-segs" role="img" aria-label={`${count} of ${c.acceptance.length} checks passed`}>
        {c.acceptance.map((i) => {
          const state = checkState(i, publishedCheck(c, i, runs)?.state, looks);
          return <i key={i.id} data-state={state} data-tip={`${i.text}: ${CHECK_WORD[state]}`} />;
        })}
      </span>
    </p>
  );
}

/** What a card's More menu does. */
type More = "id" | "path" | "archive" | "unarchive";
type FaceProps = { c: Card; runs?: VerificationRuns; parent?: string; current: boolean; tab: boolean; compact: boolean; live: Live; onOpen: (id: string) => void; onMove: Move; onMenu: (c: Card, what: More) => void };

/** A card on the board with its metadata, live line and checks. Compact off adds its words. */
function Face({ c, runs, parent, current, tab, compact, live, onOpen, onMove, onMenu }: FaceProps) {
  const asks = asksOf(c, runs);
  const n = asks.reduce((sum, a) => sum + a.n, 0);
  const pri = priorityOf(c);
  const verification = c.status === "review" ? verificationOf(c, runs) : null;
  return (
    <li
      className={`board-card sk${n ? " needs" : ""}${compact ? "" : " full"}`}
      data-card
      data-id={c.id}
      aria-current={current ? "true" : undefined}
      tabIndex={tab ? 0 : -1}
      draggable={!useContext(ReadOnly)}
      onDragStart={(e) => (e.dataTransfer.setData("text/plain", c.id), (e.dataTransfer.effectAllowed = "move"))}
      onClick={(e) => !(e.target as HTMLElement).closest("button, a, .board-menu") && onOpen(c.id)}
    >
      <div className="board-head">
        <code className="board-id">{c.id}</code>
        {pri && (
          <span
            className={`board-pri${pri.proposed ? " proposed" : ""}`}
            aria-label={pri.proposed ? `${pri.p}, proposed` : `Priority ${pri.p}`}
            data-tip={pri.proposed ? `Proposed priority ${pri.p}: yours to set` : `Priority ${pri.p}`}
          >
            {pri.p}
          </span>
        )}
        <span className="board-controls">
          <Menu<More | "">
            label={`${c.id} more`}
            className="board-more"
            value=""
            options={[
              { value: "id", label: "Copy id" },
              { value: "path", label: "Copy path" },
              c.archived ? { value: "unarchive", label: "Bring back from the archive" } : { value: "archive", label: "Archive" },
            ]}
            onChange={(v) => v && onMenu(c, v)}
            trigger={<Ellipsis aria-hidden size={14} strokeWidth={2} />}
          />
          <LaneMove c={c} onMove={onMove} blocked={doneBlocked(c, runs)} />
        </span>
        {n > 0 && (
          <button type="button" className="board-for-you" data-tip={asks.map((a) => a.what).join("; ")} onClick={() => onOpen(c.id)}>
            {n} for you
          </button>
        )}
      </div>
      <p className="board-title">
        {c.archived && (
          <>
            <span className="board-archived">Archived</span>{" "}
          </>
        )}
        {c.title}
      </p>
      {parent && <p className="board-foot board-parent">Menu <a href={itemHref(parent)}>{parent}</a></p>}
      {/* The live line only while an agent works the card: on an idea or a ready card the lane already says it all. */}
      {(c.status === "doing" || c.status === "review") && (live.text || live.last) && (
        <p className="board-live">
          <b>Live</b> {live.text}
          {live.text && live.last && " · "}
          {live.last && (
            <>
              {live.last.by} {live.last.text}, <Age since={Date.parse(live.last.at)} />
            </>
          )}
        </p>
      )}
      {!compact && c.body.trim() && <p className="board-about">{c.body.trim().split(/\n\s*\n/)[0]}</p>}
      {!compact && c.acceptance.length > 0 && (
        <p className="board-about">
          <b>Done when</b> {c.acceptance.map((i) => i.text).join("; ")}
        </p>
      )}
      <Progress c={c} runs={runs} looks={verification?.looks ?? 0} />
      {verification?.tone && <p><span className="board-check-state" data-state={verification.tone}>{verification.outcome}</span></p>}
      <p className="board-foot">
        {c.agent && (
          <span className="board-who">
            <Bot aria-hidden size={14} strokeWidth={2.2} /> {c.agent}
          </span>
        )}
        <span className="board-area">{c.area}</span>
        {c.estimate && (
          <span className="board-size" data-tip={`${c.estimate.confidence ? "Estimated" : "Sized"} ${sizeOf(c.estimate)}`}>
            {c.estimate.range.replace("-", "–")}%
          </span>
        )}
      </p>
    </li>
  );
}

/** The list: every shown card as a row, lane by lane. Reached only by the List switch. */
function List({ cards, runs, onOpen }: { cards: Card[]; runs?: VerificationRuns; onOpen: (id: string) => void }) {
  return (
    <table className="board-list">
      <thead>
        <tr>
          <th scope="col">Card</th>
          <th scope="col">Title</th>
          <th scope="col">Lane</th>
          <th scope="col">For you</th>
          <th scope="col">Checks</th>
          <th scope="col">Who</th>
          <th scope="col">Changed</th>
        </tr>
      </thead>
      <tbody>
        {cards.map((c, n) => (
          <tr key={c.id} data-card data-id={c.id} tabIndex={n === 0 ? 0 : -1} onClick={() => onOpen(c.id)}>
            <td>
              <code>{c.id}</code>
            </td>
            <td>{c.title}</td>
            <td>{LANE_NAMES[c.status]}</td>
            <td>{forYou(c, runs) || ""}</td>
            <td>{c.acceptance.length ? `${passed(c, runs)} of ${c.acceptance.length}` : "none"}</td>
            <td>{c.agent ?? ""}</td>
            <td>
              <Age since={Date.parse(c.updated)} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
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
        {show(l.hypotheses, (h) => <p>Hypotheses {h.measured ? <><b>measured</b>, {h.from} to {h.to}</> : <><b>not measured</b>: only one wave so far</>}</p>)}
        {l.hypotheses.ok && l.hypotheses.value.measured && (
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

function NewIdea({ areas, write, onDone }: { areas: string[]; write: Write; onDone: (id?: string) => void }) {
  // A click outside drops nothing typed: the form closes on one only while it is empty.
  const { ref, away } = useModal();
  const words = useRef<HTMLTextAreaElement>(null);
  const [f, setF] = useState({ title: "", body: "", area: areas[0] ?? "" });
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const make = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!f.title.trim() || !f.area.trim()) return setWhy(f.title.trim() ? "it needs an area." : "it needs a title.");
    setBusy(true);
    const r = await write("create", { area: f.area.trim(), title: f.title.trim(), body: f.body });
    setBusy(false);
    if (!r.ok) return setWhy(r.why);
    onDone(r.text);
  };
  return (
    <dialog ref={ref} className="board-sheet" aria-labelledby="board-new" onClose={() => onDone()} {...(f.title || f.body ? {} : away)}>
      <form className="board-paper sk" onSubmit={make}>
        <header>
          <h2 id="board-new">New idea</h2>
        </header>
        <div className="board-scroll">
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
        <label className="field">
          <span className="lbl">Your words</span>
          <span className="wrap">
            <textarea ref={words} value={f.body} rows={6} onChange={(e) => setF({ ...f, body: e.target.value })} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && make()} />
          </span>
          <span className="help">The idea as you see it. Agents never change these words. Cmd+Enter adds it.</span>
        </label>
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
        </div>
        <footer className="board-actions">
          <button type="submit" className="btn small primary" disabled={busy}>
            <span>{busy ? "Adding…" : "Add idea"}</span>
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
          <p className="board-meta">What the executive chef changed on the board for you, and what you undid, newest first. Undo takes a change back and Put back makes it again; the rest of each card stays as it is.</p>
        </header>
        {why && (
          <p className="board-why" role="alert">
            Not done: {why}
          </p>
        )}
        <div className="board-scroll">
          {changes.length ? (
            <ul className="board-checks">
              {changes.map((c) => {
                const shown = pressed.has(c.sha) && pressed.get(c.sha) === changes[0]?.sha ? { ...c, live: false } : c;
                return (
                  <li key={c.sha} className="board-check proposed">
                    <p title={`${c.sha.slice(0, 7)}: ${c.what}`}>{said(c, cards)}</p>
                    <p className="board-meta">
                      {c.by ?? "you"} · <Age since={Date.parse(c.at)} />
                    </p>
                    <p className="board-actions">
                      {shown.live ? (
                        <button type="button" className="btn small" disabled={ro} onClick={() => undo(c.sha)}>
                          <span>{pressOf(c)}</span>
                        </button>
                      ) : (
                        <span className="board-meta">{stateOf(shown)}</span>
                      )}
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="board-none">The executive chef has changed nothing on the board yet.</p>
          )}
        </div>
        <footer className="board-actions">
          <button type="button" className="btn small ghost board-close" onClick={() => ref.current?.close()}>
            <span>Close</span>
          </button>
        </footer>
      </div>
    </dialog>
  );
}

type SheetProps = { c: Card; runs?: VerificationRuns; chef: string; write: Write; onClose: () => void; onMove: Move; onSaid: (s: Said) => void };

/** An open card. [ and ] move it here too, when the keyboard is not in a field. */
function Sheet({ c, runs, chef, write, onClose, onMove, onSaid }: SheetProps) {
  const ro = useContext(ReadOnly);
  const by = proposer(c);
  const proposed = suggestedChecks(c);
  const { ref, away } = useModal(true);
  const [mode, setMode] = useState<"read" | "edit" | "split">("read");
  const [why, setWhy] = useState("");
  const act = async (action: string, input: Record<string, unknown>) => {
    const r = await write(action, { id: c.id, seen: c.updated, ...input });
    setWhy(r.ok ? "" : r.why);
    return r;
  };
  const back = beside(c, -1);
  const on = beside(c, 1);
  const blocked = on === "done" ? doneBlocked(c, runs) : c.status === "idea" && !c.acceptance.length && !proposed.length
    ? "No checks yet: a card needs one before it is Ready" : null;
  const keys = (e: KeyboardEvent) => {
    if (!plain(e) || (e.target as HTMLElement).closest("input, textarea, select")) return;
    if (e.key === "[" || e.key === "]") (e.preventDefault(), void onMove(c, e.key === "[" ? back : on));
  };
  return (
    <dialog ref={ref} className="board-sheet" tabIndex={-1} aria-labelledby="board-card-title" onClose={onClose} onKeyDown={keys} {...away}>
      <div className="board-paper sk">
        <header>
          <p className="board-head">
            <code className="board-id">{c.id}</code>
            <span className="board-area">{c.area}</span>
            <span className="board-lane-name">{LANE_NAMES[c.status]}</span>
          </p>
          <h2 id="board-card-title">{c.title}</h2>
          <p className="board-meta">
            {by ? (
              <>
                Proposed by {by} <Age since={Date.parse(c.created)} />. Nobody is on it yet.
              </>
            ) : (
              <>
                {c.owner === chef ? "Your" : `${c.owner}'s`} card{c.agent && `, ${c.agent} working it`}. Added <Age since={Date.parse(c.created)} />, changed <Age since={Date.parse(c.updated)} />.
              </>
            )}
          </p>
        </header>
        {why && (
          <p className="board-why" role="alert">
            Not saved: {why}
          </p>
        )}
        {/* Only this scrolls: the frame, the header and the actions stay in view. */}
        <div className="board-scroll">
        {!by && agentLine(c) && <p className="board-agent">{agentLine(c)}</p>}
        {c.archived && (
          <p className="board-agent">
            Archived <Age since={Date.parse(c.archived)} />: off the lanes, and nothing changes it until you bring it back from its menu.
          </p>
        )}
        <fieldset className="board-fieldset" disabled={ro}>
        {mode === "edit" ? (
          <EditWords c={c} act={act} onDone={() => setMode("read")} />
        ) : mode === "split" ? (
          <Split c={c} act={act} onDone={(id) => (setMode("read"), id && onSaid({ text: `Split ${c.id}: added ${id}.` }))} />
        ) : (
          <>
            <section>
              <h3>{by ? `Proposed by ${by}` : "Your words"}</h3>
              {c.body.trim() ? (
                <div className="board-body">
                  <Markdown remarkPlugins={[remarkGfm]}>{c.body}</Markdown>
                </div>
              ) : (
                <p className="board-none">No words yet.</p>
              )}
            </section>
            <section>
              <h3>Verification</h3>
              <Verification c={c} runs={runs} chef={chef} act={act} />
              {proposed.length > 0 && (
                <>
                  <h4>{proposed.length === 1 ? "A check" : `${proposed.length} checks`} proposed for you to approve</h4>
                  <ul className="board-checks">
                    {proposed.map((s) => (
                      <Suggested key={s.id} s={s} chef={chef} act={act} />
                    ))}
                  </ul>
                </>
              )}
              {!c.acceptance.length && !proposed.length && <p className="board-none">No checks yet. An agent proposes them for you to approve; a card needs one before it is Ready.</p>}
              <AddCheck act={act} chef={chef} />
            </section>
            <section>
              <h3>Priority</h3>
              <p className="board-sizes" role="group" aria-label="Priority">
                {PRIORITIES.map((p) => (
                  <button key={p} type="button" className="btn small" aria-pressed={c.priority === p} onClick={() => act("priority", { priority: c.priority === p ? null : p })}>
                    <span>{p}</span>
                  </button>
                ))}
                {!c.priority && priorityOf(c) && <span className="board-meta">Proposed: {priorityOf(c)!.p}</span>}
              </p>
            </section>
            <Size c={c} chef={chef} act={act} />
            {c.suggestions.some((x) => x.kind !== "check") && (
              <section>
                <h3>Suggestions</h3>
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
                          <p className="board-actions">
                            <button type="button" className="btn small primary" onClick={() => act("decide", { suggestion: x.id, state: "accepted" })}>
                              <span>Accept</span>
                            </button>
                            <button type="button" className="btn small" onClick={() => act("decide", { suggestion: x.id, state: "rejected" })}>
                              <span>Reject</span>
                            </button>
                          </p>
                        )}
                      </li>
                    ))}
                </ul>
              </section>
            )}
            <section>
              <h3>Log</h3>
              <ul className="board-log">
                {c.log.map((l, n) => (
                  <li key={n}>
                    <Age since={Date.parse(l.at)} /> <strong>{l.by === chef ? "You" : l.by}</strong> {plainLog(l.text)}
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
        </fieldset>
        </div>
        <footer className="board-actions">
          {mode === "read" && (
            <fieldset className="board-fieldset" disabled={ro}>
              {back && (
                <button type="button" className="btn small" onClick={() => onMove(c, back)}>
                  <span>Back to {LANE_NAMES[back]}</span>
                </button>
              )}
              {/* On an idea, the way on is the chef's approval: his proposed checks accepted and Ready, in one step. */}
              <button
                type="button"
                className="btn small primary"
                disabled={!on || !!blocked}
                data-tip={blocked ?? undefined}
                onClick={async () => (c.status === "idea" ? (await act("approve", {})).ok && onSaid({ text: approved(c) }) : onMove(c, on))}
              >
                <span>{c.status === "idea" ? (proposed.length ? `Approve: accept the ${proposed.length === 1 ? "check" : `${proposed.length} checks`} and move to Ready` : "Approve: move to Ready") : on ? `On to ${LANE_NAMES[on]}` : "Last lane"}</span>
              </button>
              <button type="button" className="btn small ghost" onClick={() => setMode("edit")}>
                <span>Edit words</span>
              </button>
              <button type="button" className="btn small ghost" onClick={() => setMode("split")}>
                <span>Split in two</span>
              </button>
            </fieldset>
          )}
          <button type="button" className="btn small ghost board-close" onClick={() => ref.current?.close()}>
            <span>Close</span>
          </button>
        </footer>
      </div>
    </dialog>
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
  const { looks, finished, outcome, tone } = verificationOf(c, runs);
  if (!c.acceptance.length) return null;
  const checks = c.acceptance.map((i) => {
    const published = publishedCheck(c, i, runs);
    return { i, state: checkState(i, published?.state, looks), detail: published?.detail };
  });
  return (
    <>
      <div className="board-verification" role="status" data-state={tone}>
        <div><strong>{outcome}</strong><span className="board-meta">{finished} of {checks.length} checks finished</span></div>
        <div className="board-verification-meter" aria-hidden="true">
          {checks.map(({ i, state }) => <span key={i.id} data-state={state} />)}
        </div>
      </div>
      <ul className="board-checks board-verification-checks">
        {checks.map(({ i, state, detail }) => (
          <li key={i.id} className="board-check">
            <details>
              <summary>
                <strong>{i.text}</strong>
                <span className="board-check-state" data-state={state}>{CHECK_WORD[state]}</span>
              </summary>
              <div className="board-verification-detail">
                <Metric how={i.how} command={i.command} why={i.why} chef={chef} />
                {detail && <pre>{detail}</pre>}
                {i.claim && (
                  <p className="board-agent">
                    {i.claim.by} says it {i.claim.result === "pass" ? "passes" : "fails"}, <Age since={Date.parse(i.claim.at)} />
                    {i.claim.note && `: ${i.claim.note}`}. Evidence: <code>{i.claim.evidence}</code>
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
            {looks > 0 && i.how === "look" && i.verified?.result !== "pass" && <LookVerdict item={i.id} act={act} />}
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
        <span className="wrap"><input required value={note} onChange={(e) => setNote(e.target.value)} /></span>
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

/** What the board says when the chef approves an idea: its proposed checks became his and it went Ready. */
function approved(c: Card) {
  const n = suggestedChecks(c).length;
  return `Approved ${c.id}: ${n ? `accepted ${n === 1 ? "its proposed check" : `its ${n} proposed checks`} and ` : ""}moved it to Ready.`;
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
