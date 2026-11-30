"use client";
// The Invariants page, from makersketch's Invariants tab: the count of each status, and of those proved,
// first, which is also the filter, then every requirement with where it lives, its test and its proof.
// What owes a test leads, drawn loud. Enter or a click opens one requirement with what to do next.
//
// Requirement: INV-2 Every status filters on its own and the choice survives a reload
// The filter SHALL offer All, each status on its own and Proved, each with its count, and SHALL show
// only the requirements it names. The choice SHALL survive a reload of the tab.
// Scenario: WHEN each status, or Proved, is chosen THEN only its requirements remain.
// Scenario: WHEN the page reloads THEN the choice is restored.
// Relied on: INV-2 each status filters on its own and a reload keeps the choice
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import { type Invariants, loud, type Proof, proved, type Requirement, type Status, STATUSES } from "./index";
import "./invariants.css";

/** Each status in plain words, its tone and what it means. */
export const WORDS: Record<Status, { name: string; tone: string; meaning: string }> = {
  missing: { name: "No test", tone: "bad", meaning: "It names no test that exists." },
  unmarked: { name: "Not marked", tone: "warn", meaning: "A test names it, but it has no Relied on line." },
  planned: { name: "Planned", tone: "", meaning: "It owes a test later." },
  ok: { name: "Tested", tone: "ok", meaning: "Its Relied on line names a test that exists." },
  stated: { name: "Stated", tone: "", meaning: "It owes no test." },
};
const RESULT: Record<Proof["result"], { name: string; tone: string }> = {
  proved: { name: "proved", tone: "ok" },
  failed: { name: "fails", tone: "bad" },
  unknown: { name: "not checked", tone: "" },
};

/** All, one status, or Proved: those whose every law Bend 2 proved. */
export type Filter = Status | "proved" | "all";
const FILTERS: Filter[] = ["all", ...STATUSES, "proved"];
const KEY = "invariants.status";

/** The filter picked earlier in this tab, so a reload keeps it. "all" when there is none or storage is off. */
export function remembered(store: Pick<Storage, "getItem"> | undefined): Filter {
  try {
    const v = store?.getItem(KEY);
    return FILTERS.find((f) => f === v) ?? "all";
  } catch {
    return "all";
  }
}

/** Keeps the picked status for this tab. With storage off, the choice lasts until the page reloads. */
export function remember(store: Pick<Storage, "setItem"> | undefined, f: Filter) {
  try {
    store?.setItem(KEY, f);
  } catch {
    // Storage off or full: nothing to keep it in.
  }
}

function session(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

const Pill = ({ name, tone }: { name: string; tone: string }) => <span className={`pill inv-pill ${tone}`}>{name}</span>;

/** A law, its result and its proof file. */
const Law = ({ p }: { p: Proof }) => (
  <>
    <code>{p.law}</code> <Pill {...RESULT[p.result]} />
    <small className="inv-where">{p.file}</small>
  </>
);

/** What a person or agent does next, or null when nothing is owed. */
function next(r: Requirement) {
  const failed = r.proved.find((p) => p.result === "failed");
  if (failed) return `Bend 2 could not prove ${failed.law} in ${failed.file}. Check that file with Bend 2 to see why.`;
  if (r.status === "missing") return `Write a test named for ${r.id}, then add a Relied on line under the requirement naming it. If it owes no test yet, mark it Planned.`;
  if (r.status === "unmarked") return `Add a Relied on line under the requirement naming the test: ${r.tests[0] ?? "the test that names it"}.`;
  return null;
}

/** One requirement in full, as a modal dialog. Escape, Close or a click outside it closes it. */
export function Detail({ r, onClose }: { r: Requirement; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // The dialog takes focus itself, so a reader starts at its name, not on Close.
    if (ref.current && !ref.current.open) (ref.current.showModal(), ref.current.focus());
  }, []);
  const todo = next(r);
  return (
    <dialog ref={ref} tabIndex={-1} className="inv-detail" aria-labelledby="inv-detail-name" onClose={onClose} onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
      <div className="inv-card sk">
        <header>
          <code>{r.id}</code>
          <h2 id="inv-detail-name">{r.name}</h2>
          <button type="button" className="btn small" onClick={() => ref.current?.close()}>
            <span>Close</span>
          </button>
        </header>
        <dl>
          <dt>Status</dt>
          <dd>
            <Pill {...WORDS[r.status]} /> {WORDS[r.status].meaning}
          </dd>
          <dt>Where</dt>
          <dd>
            <code>
              {r.file}:{r.line}
            </code>
          </dd>
          <dt>Tests</dt>
          <dd>{r.tests.length ? <ul>{r.tests.map((t) => <li key={t}>{t}</li>)}</ul> : `No test names ${r.id}.`}</dd>
          <dt>Proof</dt>
          <dd>
            {r.proved.length ? (
              <ul>
                {r.proved.map((p) => (
                  <li key={`${p.file} ${p.law}`}>
                    <Law p={p} />
                  </li>
                ))}
              </ul>
            ) : (
              "No proof."
            )}
          </dd>
        </dl>
        {todo && (
          <p className="inv-next">
            <strong>Next:</strong> {todo}
          </p>
        )}
      </div>
    </dialog>
  );
}

/** Up and Down move between rows, Home and End to the first and last. */
function move(e: KeyboardEvent<HTMLTableSectionElement>) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const rows = [...e.currentTarget.rows];
  const n = rows.indexOf((e.target as HTMLElement).closest("tr")!);
  const to: Record<string, HTMLTableRowElement | undefined> = { ArrowDown: rows[n + 1], ArrowUp: rows[n - 1], Home: rows[0], End: rows.at(-1) };
  if (!(e.key in to)) return;
  e.preventDefault();
  to[e.key]?.focus();
}

export default function InvariantsView({ section: s }: ViewProps<Invariants>) {
  const [filter, setFilter] = useState<Filter>(() => remembered(session()));
  const [opened, setOpened] = useState("");
  const from = useRef<HTMLElement | null>(null);
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  if (!s.requirements.length)
    return (
      <Empty>
        No requirements yet. Write one as <code>Requirement: AREA-1 Name</code> in a comment or a markdown file.
      </Empty>
    );

  const pick = (f: Filter) => {
    setFilter(f);
    remember(session(), f);
  };
  const open = (id: string, row: HTMLElement) => {
    from.current = row;
    setOpened(id);
  };
  const shown = filter === "all" ? s.requirements : filter === "proved" ? s.requirements.filter(proved) : s.requirements.filter((r) => r.status === filter);
  const proofs = s.requirements.some((r) => r.proved.length);
  const detail = s.requirements.find((r) => r.id === opened);
  const chips: [Filter, string, number][] = [
    ["all", "All", s.requirements.length],
    ...STATUSES.map((st): [Filter, string, number] => [st, WORDS[st].name, s.counts[st]]),
    ["proved", "Proved", s.counts.proved],
  ];

  return (
    <div className="inv">
      <div className="glossary-filter inv-filter">
        <fieldset>
          <legend>Show</legend>
          {chips.map(([key, name, n]) => (
            <label key={key} className={`pill${(key === "missing" || key === "unmarked") && n ? ` loud ${WORDS[key].tone}` : ""}`}>
              <input type="radio" name="invariants-status" value={key} checked={filter === key} onChange={() => pick(key)} />
              {name} <b>{n}</b>
            </label>
          ))}
        </fieldset>
      </div>
      <p className="inv-keys">The arrow keys move between requirements; Enter opens one.</p>
      {shown.length ? (
        <table className="inv-table">
          <thead>
            <tr>
              <th scope="col">Requirement</th>
              <th scope="col">Test</th>
              {proofs && <th scope="col">Proof</th>}
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody onKeyDown={move}>
            {shown.map((r, n) => (
              <tr
                key={r.id}
                className={loud(r) ? "loud" : undefined}
                tabIndex={n === 0 ? 0 : -1}
                aria-label={`${r.id} ${r.name}, ${WORDS[r.status].name}`}
                onClick={(e) => open(r.id, e.currentTarget)}
                onKeyDown={(e) => {
                  // Without preventDefault the same Enter would press the dialog's Close as it opens.
                  if (e.key === "Enter") (e.preventDefault(), open(r.id, e.currentTarget));
                }}
              >
                <td>
                  <code>{r.id}</code> {r.name}
                  <small className="inv-where">
                    {r.file}:{r.line}
                  </small>
                </td>
                <td>
                  {r.tests[0] ?? <span className="inv-none">none</span>}
                  {r.tests.length > 1 && <small className="inv-where">and {r.tests.length - 1} more</small>}
                </td>
                {proofs && (
                  <td>
                    {r.proved.map((p) => (
                      <span key={`${p.file} ${p.law}`} className="inv-law">
                        <Law p={p} />
                      </span>
                    ))}
                  </td>
                )}
                <td>
                  <Pill {...WORDS[r.status]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="inv-none">No requirement here.</p>
      )}
      {detail && (
        <Detail
          r={detail}
          onClose={() => {
            setOpened("");
            from.current?.focus();
          }}
        />
      )}
    </div>
  );
}
