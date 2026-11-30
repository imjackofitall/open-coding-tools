"use client";
// The Orders board, ported from makersketch's Board tab: what waits on the chef or is blocked in one row
// first, then a lane per status with its count, every card with its id, area, title, what it waits on
// and age. Filter by area. Tab moves between the row and the lanes, the arrow keys between cards.
import { type CSSProperties, type KeyboardEvent, useState } from "react";
import type { ViewProps } from "../../core/contract";
import { useClockValue } from "../../core/ui/clock";
import { Empty, Missing } from "../../core/ui/ui";
import { byRank, type Card, type Orders } from "./index";
import "./orders.css";

const NEEDS = { chef: "Waits on you", blocked: "Blocked" } as const;

/** Text with its `backticked` spans as code. Nothing else from markdown; a lone backtick stays as typed. */
export const inline = (text: string) => text.split(/`([^`\n]+)`/).map((t, n) => (n % 2 ? <code key={n}>{t}</code> : t));

/** "today", "yesterday", "5 days ago" from a date as written (2026-11-30). Anything else is shown as written. */
function Updated({ date }: { date: string }) {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00`).getTime() : NaN;
  const days = useClockValue((now) => Math.round((new Date(now).setHours(0, 0, 0, 0) - at) / 86_400_000));
  const said = Number.isNaN(days) ? date : days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return <time dateTime={date}>{said}</time>;
}

/** `short`: the card is drawn in full in the row above, so its lane copy is its head and title only. */
function OrderCard({ c, area, first, short }: { c: Card; area: string; first: boolean; short: boolean }) {
  return (
    <li className={`order sk${c.needs ? ` tint needs ${c.needs}` : ""}${short ? " short" : ""}`} data-card tabIndex={first ? 0 : -1}>
      <p className="order-head">
        <code className="order-id">{c.id}</code>
        <span className="order-area">{area}</span>
        {c.needs && <span className="pill">{NEEDS[c.needs]}</span>}
      </p>
      <p className="order-title">{inline(c.title)}</p>
      {!short && (
        <>
          <p className="order-wait">{inline(c.note ?? c.status)}</p>
          <p className="order-foot">
            {c.kind}
            {c.updated && (
              <>
                , updated <Updated date={c.updated} />
              </>
            )}
          </p>
        </>
      )}
    </li>
  );
}

/** Arrow keys move focus between cards: along a lane, or along a row; Left and Right in a lane go to the
 *  next lane's card at the same height. Home and End go to the group's first and last card. Tab moves
 *  between groups, since each group's first card is the only one in the tab order. */
function move(e: KeyboardEvent<HTMLElement>) {
  const card = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
  if (!card || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const groups = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-group]")].filter((g) => !g.closest("details:not([open])"));
  const at = groups.findIndex((g) => g.contains(card));
  const here = [...groups[at]!.querySelectorAll<HTMLElement>("[data-card]")];
  const n = here.indexOf(card);
  const lane = groups[at]!.dataset.group === "lane";
  const step = (by: number) => here[n + by];
  const across = (by: number) => {
    const g = groups[at + by];
    if (g?.dataset.group !== "lane") return undefined;
    const cards = [...g.querySelectorAll<HTMLElement>("[data-card]")];
    return cards[Math.min(n, cards.length - 1)];
  };
  const to = {
    ArrowDown: () => step(1),
    ArrowUp: () => step(-1),
    ArrowRight: () => (lane ? across(1) : step(1)),
    ArrowLeft: () => (lane ? across(-1) : step(-1)),
    Home: () => here[0],
    End: () => here.at(-1),
  }[e.key];
  if (!to) return;
  e.preventDefault();
  const next = to();
  next?.focus();
  next?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export default function OrdersView({ section: s }: ViewProps<Orders>) {
  const [picked, setPicked] = useState("");
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const live = s.areas.filter((a) => !a.parked);
  const parked = s.areas.filter((a) => a.parked);
  // An area that has gone, or was parked since, no longer filters.
  const area = live.find((a) => a.id === picked);
  const titles = new Map(s.areas.map((a) => [a.id, a.title]));
  const cards = (area ? [area] : live).flatMap((a) => a.items);
  const first = area ? s.first.filter((c) => c.area === area.id) : s.first;
  const lanes = s.lanes.map((l) => ({ ...l, cards: cards.filter((c) => c.lane === l.key).sort(byRank) }));
  const draw = (list: Card[], lane = false) =>
    list.map((c, n) => <OrderCard key={c.file + c.id} c={c} area={titles.get(c.area) ?? c.area} first={n === 0} short={lane && !!c.needs} />);

  return (
    <>
      {s.problems.map((p) => (
        <Missing key={p.file + p.why} file={p.file} why={p.why} />
      ))}
      {!s.areas.length ? (
        <Empty>No areas found.</Empty>
      ) : (
        <>
          <div className="orders-bar" role="group" aria-label="Area">
            {[{ id: "", title: "All areas", n: live.reduce((t, a) => t + a.items.length, 0), next: null as string | null }, ...live.map((a) => ({ ...a, n: a.items.length }))].map((a) => (
              <button key={a.id} type="button" className="orders-area" aria-pressed={(area?.id ?? "") === a.id} data-tip={a.next ? `Next: ${a.next}` : undefined} onClick={() => setPicked(a.id)}>
                {a.title} <span className="count">{a.n}</span>
              </button>
            ))}
          </div>
          {area && (
            <p className="orders-next">
              {[area.prefix, area.status].filter(Boolean).join(", ")}
              {area.next && <>. Next: {inline(area.next)}</>}
            </p>
          )}
          <p className="orders-keys">Tab moves between the lanes; the arrow keys move between cards.</p>
          <div className="orders-board" onKeyDown={move}>
            {first.length > 0 && (
              <section className="orders-first" aria-labelledby="orders-first">
                <h2 id="orders-first">
                  Waiting on you or blocked <span className="count">{first.length}</span>
                </h2>
                <ul className="orders-row" data-group="row">{draw(first)}</ul>
              </section>
            )}
            <div className="orders-lanes" style={{ "--lanes": lanes.length } as CSSProperties}>
              {lanes.map((l) => (
                <section key={l.key} className="orders-lane" aria-labelledby={`lane-${l.key}`}>
                  <h2 id={`lane-${l.key}`}>
                    {l.name} <span className="count">{l.cards.length}</span>
                  </h2>
                  {l.cards.length ? <ul data-group="lane">{draw(l.cards, true)}</ul> : <p className="orders-none">Nothing here.</p>}
                </section>
              ))}
            </div>
            {parked.length > 0 && (
              <details className="orders-parked">
                <summary>Parked: {parked.map((a) => `${a.title} (${a.items.length})`).join(", ")}</summary>
                {parked.map((a) => (
                  <section key={a.id} aria-label={a.title}>
                    <p className="orders-next">
                      <strong>{a.title}</strong> {[a.prefix, a.status].filter(Boolean).join(", ")}
                      {a.next && <>. Next: {inline(a.next)}</>}
                    </p>
                    {a.items.length > 0 && <ul className="orders-row" data-group="row">{draw(a.items)}</ul>}
                  </section>
                ))}
              </details>
            )}
          </div>
        </>
      )}
    </>
  );
}
