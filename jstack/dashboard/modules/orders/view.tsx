"use client";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import type { Area, Item, Orders } from "./index";

const NEEDS = { chef: "Waits on you", blocked: "Blocked" } as const;

function Items({ items, area }: { items: Item[]; area?: boolean }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Id</th>
          <th scope="col">{area ? "Plan or issue" : "Title"}</th>
          {area && <th scope="col">Area</th>}
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.file + i.id}>
            <th scope="row">{i.id}</th>
            <td>
              {i.title} {i.kind === "issue" && <small>(issue)</small>}
            </td>
            {area && <td>{i.area}</td>}
            <td>
              {i.needs && <strong>{NEEDS[i.needs]}: </strong>}
              {i.note ?? i.status}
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
      {a.next && <p>Next: {a.next}</p>}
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
