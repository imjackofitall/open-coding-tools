"use client";
// The board: six lanes, a card per idea. `n` adds an idea, Enter opens a card, `[` and `]` move it a lane
// left or right, and a card can be dragged to any lane. An open card shows the human's words, what done
// means (each check with the agent's claim and the human's verdict), the agents' suggestions to accept or
// reject, and the log. Shaping: edit the words, add checks, set the size, split the card in two.
// The rules (Ready needs a check, Done needs every check passed) are core/cards'; a refused write says why.
import { type DragEvent, type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewProps, Written } from "../../core/contract";
import { type Card, type Deck, type Item, SIZES, STATUSES, type Status } from "../../core/cards";
import { inField } from "../../core/shell/keys";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { agentLine, LANE_NAMES, needsYou, passed } from "./index";
import "./board.css";

type Write = ViewProps<Deck>["write"];
type Said = { text: string; bad?: boolean } | null;

/** What an empty lane says. */
const NONE: Record<Status, string> = {
  idea: "Press n to add an idea.",
  shaping: "Nothing being shaped.",
  ready: "Nothing ready for an agent.",
  doing: "No agent is on anything.",
  review: "Nothing to check.",
  done: "Nothing done yet.",
};
/** Done grows for ever: the newest few show until asked. */
const DONE_SHOWN = 8;

/** The lane `by` steps from a card's own, if there is one. */
const beside = (c: Card, by: -1 | 1): Status | undefined => STATUSES[STATUSES.indexOf(c.status) + by];
const at = (hash: string) => decodeURIComponent(/^#board\/(.+)$/.exec(hash)?.[1] ?? "") || null;
const plain = (e: KeyboardEvent | globalThis.KeyboardEvent) => !(e.metaKey || e.ctrlKey || e.altKey);

export default function BoardView({ section: s, write }: ViewProps<Deck>) {
  // The open card lives in the hash (#board/PS-12), so a link opens it and Back closes it.
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [allDone, setAllDone] = useState(false);
  const lanes = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const read = () => setOpen(at(location.hash));
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "n" || !plain(e) || inField(e.target) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      setAdding(true);
    };
    read();
    addEventListener("hashchange", read);
    addEventListener("keydown", key);
    return () => (removeEventListener("hashchange", read), removeEventListener("keydown", key));
  }, []);

  // A moved card is drawn again in its new lane: keep the keyboard on it.
  useEffect(() => {
    if (focus && !open) lanes.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(focus)}"]`)?.focus();
  }, [s, focus, open]);

  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;

  const show = (id: string | null) => {
    if (!id && open) setFocus(open);
    location.hash = id ? `board/${encodeURIComponent(id)}` : "board";
  };
  const move = async (c: Card, to: Status | undefined) => {
    if (!to || to === c.status) return;
    setFocus(c.id);
    const r = await write("move", { id: c.id, seen: c.updated, to });
    setSaid(r.ok ? { text: `Moved ${c.id} to ${LANE_NAMES[to]}.` } : { text: `${c.id} not moved: ${r.why}`, bad: true });
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
    const c = el && s.cards.find((x) => x.id === el.dataset.id);
    if (!el || !c || !plain(e) || e.shiftKey) return;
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
    const c = s.cards.find((x) => x.id === e.dataTransfer.getData("text/plain"));
    if (c) void move(c, to);
  };
  // New cards go in the area of the last card touched; the reader can pick another.
  const areas = [...new Set(s.cards.map((c) => c.area))];
  const card = open ? s.cards.find((c) => c.id === open) : undefined;

  return (
    <>
      {s.problems.map((p) => (
        <Missing key={p.file + p.why} file={p.file} why={p.why} />
      ))}
      <div className="board-bar">
        <button type="button" className="btn small primary" onClick={() => setAdding(true)}>
          <span>New idea</span>
        </button>
        <p className="board-keys">n adds an idea. Enter opens a card. [ and ] move it, or drag it.</p>
        <p className={`board-said${said?.bad ? " bad" : ""}`} role="status">
          {said?.text}
        </p>
      </div>
      <div className="board-lanes" ref={lanes} onKeyDown={keys}>
        {STATUSES.map((st) => {
          const all = s.cards.filter((c) => c.status === st);
          const cards = st === "done" && !allDone ? all.slice(0, DONE_SHOWN) : all;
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
                {LANE_NAMES[st]} <span className="count">{all.length}</span>
              </h2>
              {cards.length ? (
                <ul data-lane={st}>
                  {cards.map((c, n) => (
                    <Face key={c.id} c={c} tab={n === 0} onOpen={show} />
                  ))}
                </ul>
              ) : (
                <p className="board-none">{NONE[st]}</p>
              )}
              {cards.length < all.length && (
                <button type="button" className="board-more" onClick={() => setAllDone(true)}>
                  Show all {all.length}
                </button>
              )}
            </section>
          );
        })}
      </div>
      {adding && (
        <NewIdea
          areas={areas}
          write={write}
          onDone={(id) => {
            setAdding(false);
            if (id) (setSaid({ text: `Added ${id}.` }), setFocus(id));
          }}
        />
      )}
      {card && <Sheet key={card.id} c={card} write={write} onClose={() => show(null)} onMove={move} onSaid={setSaid} />}
    </>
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
  return to[key]?.();
}

/** A card in its lane: id, area, size, title, what the agents are doing, and how far its checks are. */
function Face({ c, tab, onOpen }: { c: Card; tab: boolean; onOpen: (id: string) => void }) {
  const line = agentLine(c);
  const asks = c.suggestions.filter((x) => x.state === "open").length;
  const checks = c.acceptance.length ? `${passed(c)} of ${c.acceptance.length} checks passed` : "No checks yet";
  return (
    <li
      className={`board-card sk${needsYou(c) ? " tint needs" : ""}`}
      data-card
      data-id={c.id}
      tabIndex={tab ? 0 : -1}
      draggable
      onDragStart={(e) => (e.dataTransfer.setData("text/plain", c.id), (e.dataTransfer.effectAllowed = "move"))}
      onClick={() => onOpen(c.id)}
    >
      <p className="board-head">
        <code className="board-id">{c.id}</code>
        <span className="board-area">{c.area}</span>
        {c.size && <span className="board-size">{c.size}</span>}
      </p>
      <p className="board-title">{c.title}</p>
      {line && <p className="board-agent">{line}</p>}
      <p className="board-foot">
        {checks}
        {asks > 0 && `, ${asks} ${asks === 1 ? "suggestion" : "suggestions"}`}
      </p>
    </li>
  );
}

/** A modal dialog, open while mounted. Escape closes it. */
/** `self`: focus the dialog, not its first field, so its keys work at once. */
function useModal(self = false) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    if (self) d?.focus();
  }, [self]);
  return ref;
}

function NewIdea({ areas, write, onDone }: { areas: string[]; write: Write; onDone: (id?: string) => void }) {
  const ref = useModal();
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
    <dialog ref={ref} className="board-sheet" aria-labelledby="board-new" onClose={() => onDone()}>
      <form className="board-paper sk" onSubmit={make}>
        <h2 id="board-new">New idea</h2>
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
        <p className="board-actions">
          <button type="button" className="btn small ghost" onClick={() => ref.current?.close()}>
            <span>Cancel</span>
          </button>
          <button type="submit" className="btn small primary" disabled={busy}>
            <span>{busy ? "Adding…" : "Add idea"}</span>
          </button>
        </p>
      </form>
    </dialog>
  );
}

type SheetProps = { c: Card; write: Write; onClose: () => void; onMove: (c: Card, to: Status | undefined) => Promise<void>; onSaid: (s: Said) => void };

/** An open card. [ and ] move it here too, when the keyboard is not in a field. */
function Sheet({ c, write, onClose, onMove, onSaid }: SheetProps) {
  const ref = useModal(true);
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
    <dialog ref={ref} className="board-sheet" tabIndex={-1} aria-labelledby="board-card-title" onClose={onClose} onKeyDown={keys}>
      <div className="board-paper sk">
        <header>
          <p className="board-head">
            <code className="board-id">{c.id}</code>
            <span className="board-area">{c.area}</span>
            <span className="board-lane-name">{LANE_NAMES[c.status]}</span>
          </p>
          <h2 id="board-card-title">{c.title}</h2>
          <p className="board-meta">
            {c.owner}&rsquo;s card{c.agent && `, ${c.agent} working it`}. Added <Age since={Date.parse(c.created)} />, changed <Age since={Date.parse(c.updated)} />.
          </p>
          {agentLine(c) && <p className="board-agent">{agentLine(c)}</p>}
        </header>
        {why && (
          <p className="board-why" role="alert">
            Not saved: {why}
          </p>
        )}
        {mode === "edit" ? (
          <EditWords c={c} act={act} onDone={() => setMode("read")} />
        ) : mode === "split" ? (
          <Split c={c} write={write} act={act} onWhy={setWhy} onDone={(id) => (setMode("read"), id && onSaid({ text: `Split ${c.id}: added ${id}.` }))} />
        ) : (
          <>
            <section>
              <h3>Your words</h3>
              {c.body.trim() ? (
                <div className="board-body">
                  <Markdown remarkPlugins={[remarkGfm]}>{c.body}</Markdown>
                </div>
              ) : (
                <p className="board-none">No words yet.</p>
              )}
            </section>
            <section>
              <h3>Done when</h3>
              {c.acceptance.length ? (
                <ul className="board-checks">
                  {c.acceptance.map((i) => (
                    <Check key={i.id} i={i} />
                  ))}
                </ul>
              ) : (
                <p className="board-none">No checks yet. A card needs one before it is Ready.</p>
              )}
              <AddCheck act={act} />
            </section>
            <section>
              <h3>Size</h3>
              <p className="board-sizes" role="group" aria-label="Size">
                {SIZES.map((z) => (
                  <button key={z} type="button" className="btn small" aria-pressed={c.size === z} onClick={() => act("size", { size: c.size === z ? null : z })}>
                    <span>{z}</span>
                  </button>
                ))}
              </p>
            </section>
            {c.suggestions.length > 0 && (
              <section>
                <h3>Suggestions</h3>
                <ul className="board-asks">
                  {c.suggestions.map((x) => (
                    <li key={x.id} className={x.state}>
                      <p>{x.text}</p>
                      <p className="board-meta">
                        {x.by}, <Age since={Date.parse(x.at)} />
                        {x.state !== "open" && `. ${x.state === "accepted" ? "Accepted" : "Rejected"}.`}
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
                    <Age since={Date.parse(l.at)} /> <strong>{l.by}</strong> {l.text}
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
        <footer className="board-actions">
          {mode === "read" && (
            <>
              <button type="button" className="btn small" disabled={!back} onClick={() => onMove(c, back)}>
                <span>{back ? `Back to ${LANE_NAMES[back]}` : "First lane"}</span>
              </button>
              <button type="button" className="btn small primary" disabled={!on} onClick={() => onMove(c, on)}>
                <span>{on ? `On to ${LANE_NAMES[on]}` : "Last lane"}</span>
              </button>
              <button type="button" className="btn small ghost" onClick={() => setMode("edit")}>
                <span>Edit words</span>
              </button>
              <button type="button" className="btn small ghost" onClick={() => setMode("split")}>
                <span>Split in two</span>
              </button>
            </>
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

/** One check: what done means, how it is checked, the agent's claim and the human's verdict. */
function Check({ i }: { i: Item }) {
  return (
    <li className={`board-check${i.verified ? ` ${i.verified.result}` : ""}`}>
      <p>{i.text}</p>
      <p className="board-meta">{i.how === "command" && i.command ? <>Run <code>{i.command}</code></> : "Checked by eye."}</p>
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

function AddCheck({ act }: { act: Act }) {
  const [f, setF] = useState({ text: "", how: "look" as Item["how"], command: "" });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.text.trim() || (f.how === "command" && !f.command.trim())) return;
    const r = await act("addItem", { text: f.text.trim(), how: f.how, command: f.how === "command" ? f.command.trim() : null });
    if (r.ok) setF({ ...f, text: "", command: "" });
  };
  return (
    <form className="board-add" onSubmit={add}>
      <label className="field">
        <span className="lbl">Add a check</span>
        <span className="wrap">
          <input value={f.text} autoComplete="off" placeholder="The board opens in under 100 ms" onChange={(e) => setF({ ...f, text: e.target.value })} />
        </span>
      </label>
      <p className="board-how" role="radiogroup" aria-label="How it is checked">
        {(["look", "command"] as const).map((h) => (
          <label key={h}>
            <input type="radio" name="board-how" checked={f.how === h} onChange={() => setF({ ...f, how: h })} /> {h === "look" ? "You look" : "A command"}
          </label>
        ))}
      </p>
      {f.how === "command" && (
        <label className="field">
          <span className="lbl">Command</span>
          <span className="wrap">
            <input value={f.command} autoComplete="off" spellCheck={false} placeholder="npm test" onChange={(e) => setF({ ...f, command: e.target.value })} />
          </span>
        </label>
      )}
      <button type="submit" className="btn small">
        <span>Add check</span>
      </button>
    </form>
  );
}

function EditWords({ c, act, onDone }: { c: Card; act: Act; onDone: () => void }) {
  const [title, setTitle] = useState(c.title);
  const [body, setBody] = useState(c.body);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // `was`: a save never overwrites words changed since this form opened.
    if (title.trim() !== c.title && !(await act("edit", { field: "title", was: c.title, to: title.trim() })).ok) return;
    if (body !== c.body && !(await act("edit", { field: "body", was: c.body, to: body })).ok) return;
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
        <button type="button" className="btn small ghost" onClick={onDone}>
          <span>Cancel</span>
        </button>
        <button type="submit" className="btn small primary" disabled={!title.trim()}>
          <span>Save</span>
        </button>
      </p>
    </form>
  );
}

/** Split a card in two: its words divide between it and a new card in the same area. The new card starts
 *  where this one is, as far as Shaping; both logs say so. */
function Split({ c, write, act, onWhy, onDone }: { c: Card; write: Write; act: Act; onWhy: (why: string) => void; onDone: (id?: string) => void }) {
  const [f, setF] = useState({ stays: c.body, title: "", moves: "" });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const made = await write("create", { area: c.area, title: f.title.trim(), body: f.moves });
    if (!made.ok || !made.text) return onWhy(made.ok ? "no id came back" : made.why);
    const id = made.text;
    const steps: [string, Record<string, unknown>][] = [
      ...(c.status === "idea" ? [] : [["move", { id, to: "shaping" }] as [string, Record<string, unknown>]]),
      ["log", { id, text: `split from ${c.id}` }],
    ];
    for (const [action, input] of steps) {
      const r = await write(action, input);
      if (!r.ok) return onWhy(`${id} added, but ${r.why}`);
    }
    if (f.stays !== c.body && !(await act("edit", { field: "body", was: c.body, to: f.stays })).ok) return;
    if ((await act("log", { text: `split into ${id}` })).ok) onDone(id);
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
        <button type="button" className="btn small ghost" onClick={() => onDone()}>
          <span>Cancel</span>
        </button>
        <button type="submit" className="btn small primary" disabled={!f.title.trim()}>
          <span>Split</span>
        </button>
      </p>
    </form>
  );
}
