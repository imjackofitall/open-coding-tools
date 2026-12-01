"use client";
// The board, the display's first screen, on makersketch's Board. One row of tools on top (search, filters,
// Sort, Compact, Done, List, New idea), Waiting on you above the lanes, five lanes (Ideas, Ready, Doing, Review,
// and Done behind its toggle), and the kitchen line in a narrow panel beside them: cooks, lane verdicts and today.
// The list is a switch, never the default. Choices are kept per browser, the search per tab.
// Keys: `/` searches, a card's id typed anywhere jumps to it, `n` adds an idea, Enter opens a card, `[` and `]`
// move it a lane, arrows move between cards; a card can be dragged to any lane. An open card shows the human's
// words, what done means (each check with the agent's claim and the human's verdict), the agents' suggestions to
// accept or reject, and the log. The rules (Ready needs a check, Done needs every check passed) are core/cards';
// a refused write says why.
import { Bot, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck, Ellipsis, Hand, Search, X } from "lucide-react";
import { createContext, type CSSProperties, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent as Click, type PointerEvent as Press, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewProps, Written } from "../../core/contract";
import { type Card, type Item, PRIORITIES, sizeOf, STATUSES, type Status, type Suggestion, suggestedChecks } from "../../core/cards";
import { inField } from "../../core/shell/keys";
import { READ_ONLY, useOwner } from "../../core/shell/owner";
import { Age, Missing } from "../../core/ui/ui";
import {
  agentLine,
  asksOf,
  beside,
  cardIdOf,
  clockTime,
  COOK_WORD,
  DEFAULT_PREFS,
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
  readPrefs,
  type SortKey,
  SORTS,
  sortCards,
  todoOf,
  typedId,
  VERDICT_WORD,
  waitingOnYou,
  wordsOf,
} from "./face";
import type { Board } from "./index";
import { type Change, newSince, pressOf, refusal, said, stateOf } from "./history";
import type { Line, Part } from "./line";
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

const at = (hash: string) => decodeURIComponent(/^#board\/(.+)$/.exec(hash)?.[1] ?? "") || null;
const plain = (e: KeyboardEvent | globalThis.KeyboardEvent) => !(e.metaKey || e.ctrlKey || e.altKey);

export default function BoardView({ section: s, write: send }: ViewProps<Board>) {
  // The open card lives in the hash (#board/PS-12), so a link opens it and Back closes it.
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [allAsks, setAllAsks] = useState(false);
  const [history, setHistory] = useState(false);
  const [historySeen, setHistorySeen] = useState(0);
  const [said, setSaid] = useState<Said>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const ro = !useOwner();
  // `find` is what the chef typed; `query` is what the board is filtered by, set once per burst of keys.
  const [find, setFind] = useState("");
  const [query, setQuery] = useState("");
  const [missed, setMissed] = useState("");
  // The card a jump went to: drawn whatever the filters say, then focused and flashed.
  const [jumped, setJumped] = useState<{ id: string; n: number } | null>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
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
  const cards = s.ok ? latest(s.cards, fresh) : [];
  const unseen = newSince(s.history, historySeen);
  ids.current = cards.map((c) => c.id);

  const set = (p: Partial<Prefs>) =>
    setPrefs((old) => {
      const next = { ...old, ...p };
      try {
        localStorage.setItem(PREFS, JSON.stringify(next));
      } catch {}
      return next;
    });
  const search = (text: string, now = false) => {
    setFind(text);
    setMissed("");
    try {
      sessionStorage.setItem(FIND, text);
    } catch {}
    clearTimeout(later.current);
    if (now) setQuery(text);
    else later.current = setTimeout(() => setQuery(text), SEARCH_MS);
  };
  const jump = (id: string) => setJumped((j) => ({ id, n: (j?.n ?? 0) + 1 }));

  useEffect(() => {
    try {
      setPrefs(readPrefs(localStorage.getItem(PREFS)));
      const f = sessionStorage.getItem(FIND) ?? "";
      setFind(f);
      setQuery(f);
      setHistorySeen(Number(localStorage.getItem(HISTORY_SEEN)) || 0);
    } catch {}
    const read = () => setOpen(at(location.hash));
    let typed = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // In the capture phase, so the shell's keys (digits open modules, / searches them) see these as taken.
    const key = (e: globalThis.KeyboardEvent) => {
      if (!plain(e) || inField(e.target) || document.querySelector("dialog[open]")) return;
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

  // A jump lands once the card is drawn: in view, focused and flashed.
  useEffect(() => {
    if (!jumped) return;
    const el = document.querySelector<HTMLElement>(`.board-main [data-card][data-id="${CSS.escape(jumped.id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.focus({ preventScroll: true });
    el.classList.add("flash");
    const t = setTimeout(() => el.classList.remove("flash"), 1600);
    return () => clearTimeout(t);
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
  }, []);

  const show = (id: string | null) => {
    if (!id && open) setFocus(open);
    location.hash = id ? `board/${encodeURIComponent(id)}` : "board";
  };
  const move: Move = async (c, to) => {
    if (!to || to === c.status) return;
    if (ro) return setSaid({ text: READ_ONLY, bad: true });
    setFocus(c.id);
    // An idea moved to Ready is approved: its proposed checks become the chef's in the same step.
    if (c.status === "idea" && to === "ready") {
      const r = await write("approve", { id: c.id, seen: c.updated });
      return setSaid(r.ok ? { text: approved(c) } : { text: `${c.id} not approved: ${r.why}`, bad: true });
    }
    const r = await write("move", { id: c.id, seen: c.updated, to });
    setSaid(r.ok ? { text: `Moved ${c.id} to ${LANE_NAMES[to]}.` } : { text: `${c.id} not moved: ${r.why}`, bad: true });
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
    const c = el && cards.find((x) => x.id === el.dataset.id);
    // Only a card itself: Enter on a control inside it presses that control.
    if (!el || el !== e.target || !c || !plain(e) || e.shiftKey) return;
    if (e.key === "Enter") return (e.preventDefault(), show(c.id));
    if (e.key === "[" || e.key === "]") return (e.preventDefault(), void move(c, beside(c, e.key === "[" ? -1 : 1)));
    const next = step(el, e.key);
    if (next === undefined) return;
    e.preventDefault();
    next?.focus();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const drop = (to: Status, e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const c = cards.find((x) => x.id === e.dataTransfer.getData("text/plain"));
    if (c) void move(c, to);
  };
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => setSaid({ text: `Copied ${what}.` }),
      () => setSaid({ text: `Could not copy ${what}.`, bad: true }),
    );

  const words = wordsOf(query);
  const areas = [...new Set(cards.map((c) => c.area))].sort();
  const filtered = !!(prefs.area || prefs.needs);
  // An archived card is drawn only when the archive is shown, a search finds it, or a jump goes to it.
  const keep = (c: Card) =>
    c.id === jumped?.id || ((!c.archived || prefs.archived || words.length > 0) && matches(c, words) && (!prefs.area || c.area === prefs.area) && (!prefs.needs || asksOf(c).length > 0));
  const shown = sortCards(cards.filter(keep), prefs.sort);
  const strip = waitingOnYou(shown);
  const eyes = s.ok ? eyesOf(s.cards) : 0;
  // Done is drawn while its toggle is on, while a search finds a card in it, and for a jump to one of its cards.
  const doneShown = prefs.done || shown.some((c) => c.status === "done" && (words.length > 0 || c.id === jumped?.id));
  const lanesShown = STATUSES.filter((st) => st !== "done" || doneShown);
  const line = s.line;
  const live = (c: Card) => liveOf(c, line?.cooks.ok ? line.cooks.value : [], line?.plates.ok ? line.plates.value : []);
  const face = (c: Card, tab: boolean) => <Face key={c.id} c={c} tab={tab} compact={prefs.compact} live={live(c)} onOpen={show} onMove={move} onMenu={menu} />;
  /** The card's More menu: copy its id or path, or (the chef's, with the owner key) archive it or bring it back. */
  const menu = async (c: Card, what: More) => {
    if (what === "id" || what === "path") return void (what === "id" ? copy(c.id, c.id) : copy(c.file, `${c.id}'s path`));
    if (ro) return setSaid({ text: READ_ONLY, bad: true });
    const r = await write("archive", { id: c.id, seen: c.updated, archived: what === "archive" });
    setSaid(r.ok ? { text: what === "archive" ? `Archived ${c.id}. Show it with Archived, or find it by search.` : `Brought ${c.id} back.` } : { text: `${c.id} not changed: ${r.why}`, bad: true });
  };
  const card = open ? cards.find((c) => c.id === open) : undefined;
  const none = words.length ? " for this search" : filtered ? " with these filters" : "";

  return (
    <ReadOnly.Provider value={ro}>
      {s.ok && s.problems.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
      {/* One row in four groups: find a card, filter the cards, choose how they are shown, make one. */}
      <div className="board-bar" role="toolbar" aria-label="Find, filter and view the board">
        <form
          className="board-group"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            search(find, true);
            const id = cardIdOf(find, ids.current);
            if (id) jump(id);
            else if (/^[a-z]+-?\d+$/i.test(find.trim())) setMissed(find.trim().toUpperCase());
          }}
        >
          <label className="board-find">
            <Search aria-hidden size={16} />
            <input
              ref={field}
              aria-label="Search cards, Done included"
              aria-keyshortcuts="/"
              value={find}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && (find ? search("", true) : e.currentTarget.blur())}
              placeholder="Search cards"
              autoComplete="off"
              spellCheck={false}
            />
            {/* Inside the field, so a count never widens the bar onto a second row. */}
            {words.length > 0 && (
              <span className="board-count" role="status">
                {shown.length === 1 ? "1 card" : `${shown.length} cards`}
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
          {missed && <span className="board-said bad">No card {missed}</span>}
        </form>
        <div className="board-group" role="group" aria-label="Filter">
          <Menu label="Area" value={prefs.area} options={[{ value: "", label: "Every area" }, ...areas.map((a) => ({ value: a, label: a }))]} onChange={(area) => set({ area })} />
          <Toggle on={prefs.needs} onChange={(needs) => set({ needs })}>
            Needs me
          </Toggle>
          <Toggle on={prefs.archived} onChange={(archived) => set({ archived })}>
            Archived
          </Toggle>
          {filtered && (
            <button type="button" className="board-link" onClick={() => set({ area: "", needs: false })}>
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
      {ro && (
        <div className="note sk callout" role="note">
          <p>{READ_ONLY}</p>
        </div>
      )}
      <p className={`board-said${said?.bad ? " bad" : ""}`} role="status">
        {said?.text}
      </p>
      <div className={`board-wrap${line ? " with-line" : ""}`} ref={wrap}>
        <div className="board-main" onKeyDown={keys}>
          {!s.ok ? (
            s.pending ? (
              <p className="board-none">{s.why}</p>
            ) : (
              <Missing file={s.file} why={s.why} />
            )
          ) : (
            <>
              {/* What needs the chef, each card also in its own lane below. Never a lane. */}
              <section className={`board-strip${strip.length ? "" : " none"}`} aria-labelledby="board-waiting">
                <h2 id="board-waiting">
                  <Hand aria-hidden size={20} strokeWidth={2} /> Waiting on you <span className="count">{strip.length}</span>
                </h2>
                {eyes > 0 && (
                  <p className="board-meta">
                    {eyes === 1 ? "1 check waits" : `${eyes} checks wait`} on your eyes: no command can prove {eyes === 1 ? "it" : "them"}.
                  </p>
                )}
                {strip.length ? (
                  <>
                    <p className="board-todo">{todoOf(strip)}.</p>
                    {/* One line a card, in words: what it wants, then its title, its id last. The card itself is in
                        its lane, so its face is not drawn twice. The first rows, then the rest on asking. */}
                    <ul className="board-asks-list">
                      {(allAsks ? strip : strip.slice(0, ASKS_SHOWN)).map((c) => (
                        <li key={c.id}>
                          <button type="button" className="board-ask" onClick={() => show(c.id)}>
                            <b>{asksOf(c).map((a) => a.what).join("; ")}</b> {c.title} <code className="board-id">{c.id}</code>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {strip.length > ASKS_SHOWN && (
                      <button type="button" className="board-link" onClick={() => setAllAsks(!allAsks)}>
                        {allAsks ? "Show fewer" : `Show all ${strip.length}`}
                      </button>
                    )}
                  </>
                ) : (
                  <p className="board-none">Nothing waits on you{none}: no card to approve or mark Done, no check to accept or sign off, no suggestion to answer.</p>
                )}
              </section>
              {prefs.view === "list" ? (
                <List cards={lanesShown.flatMap((st) => shown.filter((c) => c.status === st))} onOpen={show} />
              ) : (
                <div className="board-lanes" ref={lanes} style={{ "--lanes": lanesShown.length } as CSSProperties}>
                  {lanesShown.map((st) => {
                    const here = shown.filter((c) => c.status === st);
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
                          {LANE_NAMES[st]} <span className="count">{here.length}</span>
                        </h2>
                        {here.length ? <ul data-lane={st}>{here.map((c, n) => face(c, n === 0))}</ul> : <p className="board-none">{none ? `Nothing here${none}.` : NONE[st]}</p>}
                      </section>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
        {line && <Kitchen line={line} at={s.at} />}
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
      {card && <Sheet key={card.id} c={card} chef={s.ok ? s.chef : ""} write={write} onClose={() => show(null)} onMove={move} onSaid={setSaid} />}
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
}: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; trigger?: ReactNode; className?: string; disabled?: boolean }) {
  const [at, setAt] = useState<CSSProperties | null>(null);
  const open = at !== null;
  const setOpen = (on: boolean) => {
    const r = box.current?.getBoundingClientRect();
    // Every list opens rightwards from its button's left edge: a card's controls sit at its right end, so a list
    // opened leftwards from them would spill out of the first lane over the side list. A long list ends at the
    // window's foot and scrolls inside its own frame.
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
            <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} onClick={() => (setOpen(false), onChange(o.value))}>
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
function LaneMove({ c, onMove }: { c: Card; onMove: Move }) {
  const ro = useContext(ReadOnly);
  const arrow = (by: -1 | 1) => {
    const to = beside(c, by);
    const Icon = by < 0 ? ChevronLeft : ChevronRight;
    return (
      <button type="button" className="board-arrow" disabled={!to || ro} aria-label={to ? `Move ${c.id} to ${LANE_NAMES[to]}` : `${c.id} is in the ${by < 0 ? "first" : "last"} lane`} data-tip={to ? `Move to ${LANE_NAMES[to]}` : undefined} onClick={() => onMove(c, to)}>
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
        options={STATUSES.filter((st) => st !== c.status).map((st) => ({ value: st, label: LANE_NAMES[st] }))}
        onChange={(to) => onMove(c, to)}
        disabled={ro}
        trigger={
          <span className="board-lane-name">
            {LANE_NAMES[c.status]} <ChevronDown aria-hidden size={11} strokeWidth={2.4} />
          </span>
        }
      />
      {arrow(1)}
    </span>
  );
}

/** Each check as a segment: passed, failed, claimed and waiting on you, or not yet claimed. With none yet, checks
 *  proposed for it are already counted in its "n for you", so the face says nothing more. */
function Progress({ c }: { c: Card }) {
  if (!c.acceptance.length) return suggestedChecks(c).length ? null : <p className="board-progress">No checks yet</p>;
  const state = (i: Item) => (i.verified ? i.verified.result : i.claim ? "claimed" : "open");
  const word = { pass: "passed", fail: "failed", claimed: "claimed, to check", open: "not claimed" } as const;
  return (
    <p className="board-progress">
      <span>
        Checks <b>{passed(c)}/{c.acceptance.length}</b>
      </span>
      <span className="board-segs" role="img" aria-label={`${passed(c)} of ${c.acceptance.length} checks passed`}>
        {c.acceptance.map((i) => (
          <i key={i.id} className={state(i)} data-tip={`${i.text}: ${word[state(i)]}`} />
        ))}
      </span>
    </p>
  );
}

/** What a card's More menu does. */
type More = "id" | "path" | "archive" | "unarchive";
type FaceProps = { c: Card; tab: boolean; compact: boolean; live: Live; onOpen: (id: string) => void; onMove: Move; onMenu: (c: Card, what: More) => void };

/** A card on the board: its id, its priority and what is for you on the head, with More and its lane beside them
 *  while the pointer or keyboard is on the card; the whole title; the live line while an agent works it; its checks
 *  as segments; who is on it. Compact off adds its words and checks. */
function Face({ c, tab, compact, live, onOpen, onMove, onMenu }: FaceProps) {
  const asks = asksOf(c);
  const n = forYou(c);
  const pri = priorityOf(c);
  return (
    <li
      className={`board-card sk${n ? " needs" : ""}${compact ? "" : " full"}`}
      data-card
      data-id={c.id}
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
        {n > 0 && (
          <button type="button" className="board-for-you" data-tip={asks.map((a) => a.what).join("; ")} onClick={() => onOpen(c.id)}>
            {n} for you
          </button>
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
          <LaneMove c={c} onMove={onMove} />
        </span>
      </div>
      <p className="board-title">
        {c.archived && (
          <>
            <span className="board-archived">Archived</span>{" "}
          </>
        )}
        {c.title}
      </p>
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
      <Progress c={c} />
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
function List({ cards, onOpen }: { cards: Card[]; onOpen: (id: string) => void }) {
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
            <td>{forYou(c) || ""}</td>
            <td>{c.acceptance.length ? `${passed(c)} of ${c.acceptance.length}` : "none"}</td>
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

/** The kitchen line beside the lanes, as makersketch puts Tests and builds beside its Board: what changed today,
 *  each cook and each lane verdict, in plain words and the chef's own clock. Cooks that are done or ended, and
 *  plates that passed, are one line each, so trouble and work in hand fit the first screen. */
function Kitchen({ line: l, at }: { line: Line; at: number }) {
  return (
    <aside className="board-side sk" aria-labelledby="board-kitchen">
      <h2 id="board-kitchen">In the kitchen</h2>
      <section aria-labelledby="board-today">
        <h3 id="board-today">Today</h3>
        {show(l.decisions, (n) => (
          <p>
            <b>{n}</b> decisions today
          </p>
        ))}
        {show(l.faults, (f) => (
          <p>
            <b>
              {f.changed} of {f.logged}
            </b>{" "}
            faults today turned into kitchen changes
          </p>
        ))}
        {show(l.hypotheses, (h) => (
          <p>
            Hypotheses{" "}
            {h.measured ? (
              <>
                <b>measured</b>, {h.from} to {h.to}
              </>
            ) : (
              <>
                <b>not measured</b>: only one wave so far
              </>
            )}
          </p>
        ))}
        {l.hypotheses.ok && l.hypotheses.value.measured && (
          <table className="board-rows">
            <thead>
              <tr>
                <th scope="col">Hypothesis</th>
                <th scope="col">Before</th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              {l.hypotheses.value.rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{r.before}</td>
                  <td>{r.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="board-cooks">
        <h3 id="board-cooks">Cooks</h3>
        {show(l.cooks, (v) => {
          if (!v.length) return <p className="board-none">No cook has a to-do list.</p>;
          const busy = v.filter((c) => c.state !== "done" && c.state !== "ended");
          return (
            <>
              {/* What each cook is on, in words: its brief's title, else its task in hand. Its code comes after. A
                  role (named without a digit, as the coordinator) is named as itself, its task under it, so its
                  task is never read as a slice cook's. */}
              <ul className="board-cooks">
                {busy.map((c) => {
                  const role = !/\d/.test(c.name);
                  const what = c.title ?? (role ? cap(c.name) : (c.doing ?? NO_BRIEF));
                  const task = c.note ?? (c.title || role ? `${c.doing ?? "nothing in progress"} (${c.done} of ${c.total} done)` : `${c.done} of ${c.total} done`);
                  return (
                    <li key={c.name} className={c.state}>
                      <b className="board-cook">{what}</b>
                      {/* Its state leads the line under its name, so "working" never reads as part of the name. */}
                      <span className="board-doing">
                        <span className="board-state">{cap(COOK_WORD[c.state])}</span>: {task}
                        {c.since !== null && ` · last change ${clockTime(c.since, at)}`}
                        {!role && ` · ${c.name}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {(
                [
                  ["done", "Done"],
                  ["ended", "Ended"],
                ] as const
              ).map(([st, name]) => {
                const these = v.filter((c) => c.state === st);
                return (
                  these.length > 0 && (
                    <details key={st} className="board-group-line">
                      <summary>
                        <b>{name}</b> ({these.length})
                      </summary>
                      <ul className="board-names">
                        {these.map((c) => (
                          <li key={c.name}>
                            {c.title ?? NO_BRIEF}
                            <span className="board-code"> · {c.name}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )
                );
              })}
            </>
          );
        })}
      </section>
      <section aria-labelledby="board-plates">
        <h3 id="board-plates">Independent checks</h3>
        {show(l.plates, (v) => {
          if (!v.length) return <p className="board-none">No one has checked a plate yet.</p>;
          // Trouble is news while a cook still works its slice; once none does, it was fixed or handed on, and it
          // folds away with the passes. With no cooks to read, the last day's trouble stands in.
          const working = l.cooks.ok ? new Set(l.cooks.value.filter((c) => c.state !== "done" && c.state !== "ended").map((c) => c.name.toUpperCase())) : null;
          const live = (p: (typeof v)[number]) => (working ? working.has(p.slice.toUpperCase()) : !!p.at && at - Date.parse(p.at) < DAY);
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

type SheetProps = { c: Card; chef: string; write: Write; onClose: () => void; onMove: (c: Card, to: Status | undefined) => Promise<void>; onSaid: (s: Said) => void };

/** An open card. [ and ] move it here too, when the keyboard is not in a field. */
function Sheet({ c, chef, write, onClose, onMove, onSaid }: SheetProps) {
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
        {ro && (
          <p className="board-readonly" role="note">
            {READ_ONLY}
          </p>
        )}
        <fieldset className="board-fieldset" disabled={ro}>
        {mode === "edit" ? (
          <EditWords c={c} act={act} onDone={() => setMode("read")} />
        ) : mode === "split" ? (
          <Split c={c} act={act} onDone={(id) => (setMode("read"), id && onSaid({ text: `Split ${c.id}: added ${id}.` }))} />
        ) : (
          <>
            {/* What the chef has to do comes first: the checks, the agent's proposals among them, then the words. */}
            <section>
              <h3>Done when</h3>
              {c.acceptance.length > 0 && (
                <ul className="board-checks">
                  {c.acceptance.map((i) => (
                    <Check key={i.id} i={i} chef={chef} />
                  ))}
                </ul>
              )}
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
                          {x.state !== "open" && `. ${x.state[0]!.toUpperCase()}${x.state.slice(1)}.`}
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
                disabled={!on || (c.status === "idea" && !c.acceptance.length && !proposed.length)}
                data-tip={c.status === "idea" && !c.acceptance.length && !proposed.length ? "No checks yet: a card needs one before it is Ready" : undefined}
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

/** Evidence as a link when it is one, else as written: a path or a commit. */
const Evidence = ({ of }: { of: string }) =>
  /^https?:\/\//.test(of) ? (
    <a href={of} target="_blank" rel="noreferrer">
      {of}
    </a>
  ) : (
    <code>{of}</code>
  );

/** What holds a check: a test or law that runs by itself, or the chef looks when nothing automatic can, and why. */
function Metric({ how, command, why, chef }: { how: Item["how"] | null | undefined; command: string | null | undefined; why?: string; chef: string }) {
  if (how === "command" && command)
    return (
      <p className="board-meta">
        Held automatically by <code>{command}</code>
      </p>
    );
  const who = `${chef.charAt(0).toUpperCase()}${chef.slice(1)}`;
  return <p className="board-meta">{how === "look" ? `${who} looks at it: ${why ?? "nothing automatic can hold it."}` : "Nothing holds it yet."}</p>;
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

/** One check: what done means, how it is checked, the agent's claim and the human's verdict. */
function Check({ i, chef }: { i: Item; chef: string }) {
  return (
    <li className={`board-check${i.verified ? ` ${i.verified.result}` : ""}`}>
      <p>{i.text}</p>
      <Metric how={i.how} command={i.command} why={i.why} chef={chef} />
      {i.claim && (
        <p className="board-agent">
          {i.claim.by} says it {i.claim.result === "pass" ? "passes" : "fails"}, <Age since={Date.parse(i.claim.at)} />
          {i.claim.note && `: ${i.claim.note}`}. Evidence: <Evidence of={i.claim.evidence} />
        </p>
      )}
      <p className="board-verdict">
        {i.verified ? (
          <>
            {i.verified.result === "pass" ? "Passed" : "Failed"} by {i.verified.by}, <Age since={Date.parse(i.verified.at)} />
            {i.verified.note && `: ${i.verified.note}`}.
          </>
        ) : i.claim ? (
          <>
            Waiting on you: check it on <a href="#verify">Verify</a>.
          </>
        ) : (
          "Not done yet."
        )}
      </p>
    </li>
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
