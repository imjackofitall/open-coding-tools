"use client";
// Verify: one list of acceptance items without a pass, the chef's first. The picked item opens its
// evidence inline. `y` passes it; `x` fails it with a one-line note. j and k (or the arrows) move.
import { useEffect, useRef, useState } from "react";
import type { ViewProps, Written } from "../../core/contract";
import { inField } from "../../core/shell/keys";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { evidenceOf } from "./evidence";
import type { Row, Verify } from "./index";
import "./verify.css";

type Write = ViewProps<Verify>["write"];
type Seen = Map<string, Written>;
const keyOf = (r: Row) => `${r.card}/${r.item}`;
const since = (at: string) => Date.parse(at) || 0;

/** The claim's evidence: a link opens in its own tab; a file or commit is read when its item is picked. */
function Evidence({ row, open, write, seen }: { row: Row; open: boolean; write: Write; seen: Seen }) {
  const claim = row.claim!;
  const e = evidenceOf(claim.evidence);
  const key = `${claim.evidence}@${claim.at}`;
  const [got, setGot] = useState(seen.get(key));
  useEffect(() => {
    if (!open || e.kind === "url" || seen.has(key)) return setGot(seen.get(key));
    let live = true;
    write("evidence", { evidence: claim.evidence }).then((r) => (seen.set(key, r), live && setGot(r)));
    return () => void (live = false);
  }, [open, key, e.kind, claim.evidence, write, seen]);

  const ref = e.kind === "url" ? <a href={e.href} target="_blank" rel="noreferrer">{e.href}</a> : <code>{claim.evidence}</code>;
  if (!open) return <p className="verify-ref">Evidence: {ref}</p>;
  return (
    <div className="verify-evidence">
      <p className="verify-ref">Evidence: {ref}</p>
      {e.kind === "url" ? (
        e.image && <img src={e.href} alt={`Evidence for ${row.card} ${row.item}`} />
      ) : !got ? (
        <p className="verify-quiet">Opening it…</p>
      ) : !got.ok ? (
        <p className="verify-quiet">Can't open it: {got.why}.</p>
      ) : got.text?.startsWith("data:image/") ? (
        <img src={got.text} alt={`Evidence for ${row.card} ${row.item}`} />
      ) : (
        <pre>{got.text || "(empty)"}</pre>
      )}
    </div>
  );
}

function Item({ row, open, write, seen, failing, onFail, onPick }: { row: Row; open: boolean; write: Write; seen: Seen; failing: boolean; onFail: (note: string | null) => void; onPick: () => void }) {
  const note = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (failing) note.current?.focus();
  }, [failing]);
  return (
    <li className={`verify-item sk${open ? " open" : ""}${row.yours ? "" : " theirs"}`} data-key={keyOf(row)} aria-current={open || undefined} onClick={onPick}>
      <p className="verify-head">
        <code>{row.card}</code> {row.title} <span className="verify-quiet">{row.area}, {row.status}</span>
      </p>
      <button type="button" className="verify-text verify-pick" aria-label={`${row.card}: ${row.text}`} aria-expanded={open}>
        {row.text}
      </button>
      {row.how === "command" ? (
        row.command && (
          <p>
            Run <code>{row.command}</code>
          </p>
        )
      ) : (
        <p>Check this by eye{row.claim ? ", in the evidence below" : ", in the work on the card"}.</p>
      )}
      {row.claim ? (
        <>
          <p className={`verify-claim ${row.claim.result}`}>
            <strong>{row.claim.by}</strong> says it {row.claim.result === "pass" ? "passes" : "fails"}, <Age since={since(row.claim.at)} />
            {row.claim.note && <>: {row.claim.note}</>}
          </p>
          <Evidence row={row} open={open} write={write} seen={seen} />
        </>
      ) : (
        <p className="verify-quiet">No claim yet{row.yours ? "." : "; an agent is on it."}</p>
      )}
      {row.failed && (
        <p className="verify-quiet">
          You failed it, <Age since={since(row.failed.at)} />
          {row.failed.note && <>: {row.failed.note}</>}
        </p>
      )}
      {open &&
        (failing ? (
          <form
            className="verify-note field"
            onSubmit={(e) => {
              e.preventDefault();
              const text = note.current?.value.trim();
              if (text) onFail(text);
            }}
          >
            <span className="wrap">
              <input ref={note} type="text" maxLength={200} aria-label="Why it fails, in one line" placeholder="Why it fails, in one line. Enter saves, Esc cancels." onKeyDown={(e) => e.key === "Escape" && onFail(null)} />
            </span>
          </form>
        ) : (
          <p className="verify-keys">
            <button type="button" className="btn small primary" data-verdict="pass">
              <span>
                Pass <kbd>y</kbd>
              </span>
            </button>
            <button type="button" className="btn small accent" data-verdict="fail">
              <span>
                Fail <kbd>x</kbd>
              </span>
            </button>
          </p>
        ))}
    </li>
  );
}

export default function VerifyView({ section: s, write }: ViewProps<Verify>) {
  const [area, setArea] = useState("");
  const [card, setCard] = useState("");
  const [picked, setPicked] = useState("");
  const [failing, setFailing] = useState(false);
  const [said, setSaid] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const seen = useRef<Seen>(new Map()).current;

  const rows = s.ok ? s.rows : [];
  const areas = [...new Set(rows.map((r) => r.area))].sort();
  const inArea = rows.filter((r) => !area || r.area === area);
  const cards = [...new Map(inArea.map((r) => [r.card, r.title])).entries()];
  const shown = inArea.filter((r) => !card || r.card === card);
  // The picked item, or the first when it has gone (verified, or filtered out).
  const at = Math.max(0, shown.findIndex((r) => keyOf(r) === picked));
  const row = shown[at];

  // `#verify/PS-12` opens on that card's items, so the board can link here.
  useEffect(() => {
    const read = () => {
      const [id, c] = location.hash.slice(1).split("/");
      if (id === "verify") (setArea(""), setCard(c ?? ""), setPicked(""), setFailing(false));
    };
    read();
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);

  const verdict = async (result: "pass" | "fail", note: string | null) => {
    if (!row) return;
    setFailing(false);
    // The next item stays picked once this one leaves the list.
    setPicked(shown[at + 1] ? keyOf(shown[at + 1]!) : shown[at - 1] ? keyOf(shown[at - 1]!) : "");
    const r = await write("verify", { id: row.card, item: row.item, result, note, seen: row.seen });
    setSaid(r.ok ? `${result === "pass" ? "Passed" : "Failed"} ${row.card} ${row.item}.` : `Not saved: ${r.why}`);
    if (!r.ok) setPicked(keyOf(row));
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || inField(e.target) || !row) return;
      const go = (n: number) => shown[n] && (setPicked(keyOf(shown[n]!)), setFailing(false));
      const act = { j: () => go(at + 1), ArrowDown: () => go(at + 1), k: () => go(at - 1), ArrowUp: () => go(at - 1), y: () => verdict("pass", null), x: () => setFailing(true) }[e.key];
      if (!act) return;
      e.preventDefault();
      act();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  // Keep the filters in view on entry. Only an explicit pick moves the pane.
  useEffect(() => {
    if (picked) list.current?.querySelector(`[data-key="${CSS.escape(picked)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [picked]);

  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const yours = shown.filter((r) => r.yours).length;
  return (
    <>
      {s.problems.map((p) => (
        <Missing key={p.file + p.why} file={p.file} why={p.why} />
      ))}
      <div className="verify-bar">
        <label>
          Area{" "}
          <select value={area} onChange={(e) => (setArea(e.target.value), setCard(""))}>
            <option value="">All areas</option>
            {areas.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <label>
          Card{" "}
          <select value={card} onChange={(e) => setCard(e.target.value)}>
            <option value="">All cards</option>
            {card && !cards.some(([id]) => id === card) && <option value={card}>{card}</option>}
            {cards.map(([id, title]) => (
              <option key={id} value={id}>
                {id} {title}
              </option>
            ))}
          </select>
        </label>
        <span className="verify-quiet">
          {yours} waiting for your verdict{shown.length > yours && `, ${shown.length - yours} with an agent`}
        </span>
      </div>
      <p className="verify-keys-hint">
        <kbd>j</kbd> <kbd>k</kbd> move, <kbd>y</kbd> passes, <kbd>x</kbd> fails with a note.
      </p>
      <p className="verify-said" role="status">
        {said}
      </p>
      {!shown.length ? (
        <Empty>{rows.length ? "Nothing to verify here." : "Nothing to verify. Every claimed item has your verdict."}</Empty>
      ) : (
        <ul
          ref={list}
          className="verify-list"
          onClick={(e) => {
            const v = (e.target as HTMLElement).closest<HTMLElement>("[data-verdict]")?.dataset.verdict;
            if (v === "pass") verdict("pass", null);
            else if (v === "fail") setFailing(true);
          }}
        >
          {shown.map((r) => (
            <Item
              key={keyOf(r)}
              row={r}
              open={r === row}
              write={write}
              seen={seen}
              failing={r === row && failing}
              onFail={(note) => (note ? verdict("fail", note) : setFailing(false))}
              onPick={() => keyOf(r) !== keyOf(row!) && (setPicked(keyOf(r)), setFailing(false))}
            />
          ))}
        </ul>
      )}
    </>
  );
}
