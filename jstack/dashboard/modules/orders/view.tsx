"use client";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import type { Area, Item, Orders } from "./index";
import "./orders.css";

const NEEDS = { chef: "Waits on you", blocked: "Blocked" } as const;

/** Text with its `backticked` spans as code. Nothing else from markdown; a lone backtick stays as typed. */
export const inline = (text: string) => text.split(/`([^`\n]+)`/).map((t, n) => (n % 2 ? <code key={n}>{t}</code> : t));

function Items({ items, area }: { items: Item[]; area?: boolean }) {
  return (
    <table className="orders">
      <thead>
        <tr>
          <th scope="col" className="id">Id</th>
          <th scope="col" className="item">{area ? "Plan or issue" : "Title"}</th>
          {area && <th scope="col" className="area">Area</th>}
          <th scope="col" className="status">Status</th>
        </tr>
      </thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.file + i.id}>
            <th scope="row" className="id">{i.id}</th>
            <td className="item">
              {inline(i.title)} {i.kind === "issue" && <small>(issue)</small>}
            </td>
            {area && <td className="area">{i.area}</td>}
            <td className="status">
              {i.needs && <strong>{NEEDS[i.needs]}: </strong>}
              {inline(i.note ?? i.status)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AreaBlock({ a }: { a: Area }) {
  return (
    <section aria-label={a.title}>
      <h3>
        {a.title} <small>{[a.prefix, a.status].filter(Boolean).join(", ")}</small>
      </h3>
      {a.next && <p>Next: {inline(a.next)}</p>}
      {a.items.length ? <Items items={a.items} /> : <p>No open plans or issues.</p>}
    </section>
  );
}

export default function OrdersView({ section: s }: ViewProps<Orders>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const live = s.areas.filter((a) => !a.parked);
  const parked = s.areas.filter((a) => a.parked);
  return (
    <>
      {s.problems.map((p) => (
        <Missing key={p.file + p.why} file={p.file} why={p.why} />
      ))}
      <h2>Waiting on you or blocked</h2>
      {s.first.length ? <Items items={s.first} area /> : <p>Nothing waits on you and nothing is blocked.</p>}
      {live.map((a) => (
        <AreaBlock key={a.id} a={a} />
      ))}
      {!s.areas.length && <Empty>No areas found.</Empty>}
      {parked.length > 0 && (
        <details>
          <summary>Parked: {parked.map((a) => a.title).join(", ")}</summary>
          {parked.map((a) => (
            <AreaBlock key={a.id} a={a} />
          ))}
        </details>
      )}
    </>
  );
}
