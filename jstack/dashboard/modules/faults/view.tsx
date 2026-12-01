"use client";
// One section per cause, causes not yet removed first: how many faults, the change that removed it, then its faults.
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import type { Faults } from "./index";

export default function FaultsView({ section: s }: ViewProps<Faults>) {
  if (!s.ok) return <Missing file={s.file} why={s.why} />;
  const open = s.causes.filter((c) => c.open);
  return (
    <>
      {/* The headline first: how many causes still strike, and that each waits on the chef for a kitchen change. */}
      {s.causes.length > 0 && (
        <p className="lede">
          {open.length ? (
            <>
              <b>
                {open.length} {open.length === 1 ? "cause" : "causes"} not removed
              </b>
              : {open.map((c) => c.cause).join(", ")}. Each waits on you to make the kitchen change that stops it striking again.
            </>
          ) : (
            <>
              <b>Every cause removed</b>: {s.causes.length} {s.causes.length === 1 ? "cause" : "causes"}, each by a kitchen change. Nothing here waits on you.
            </>
          )}
        </p>
      )}
      {s.problems.map((p) => <Missing key={p.file} file={p.file} why={p.why} />)}
      {!s.causes.length && !s.problems.length && <Empty>No faults in {s.file}.</Empty>}
      {s.causes.map((c) => (
        <section key={c.cause} aria-label={c.cause}>
          <h2>{c.cause}</h2>
          <p>
            {c.faults.length} {c.faults.length === 1 ? "fault" : "faults"}.{" "}
            {c.open ? <strong>{c.open === c.faults.length ? "No change has removed it yet." : `${c.open} not removed yet: ${c.faults.filter((f) => !f.change).map((f) => f.id).join(", ")}.`}</strong> : `Removed by ${c.changes.join("; ")}.`}
            {c.open > 0 && c.changes.length > 0 && ` Changed so far: ${c.changes.join("; ")}.`}
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Id</th>
                <th scope="col">Date</th>
                <th scope="col">Source</th>
                <th scope="col">Station</th>
                <th scope="col">Fault</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {c.faults.map((f) => (
                <tr key={f.line}>
                  <td>{f.id}</td>
                  <td>{f.date}</td>
                  <td>{f.source}</td>
                  <td>{f.station}</td>
                  <td>{f.fault}</td>
                  <td>{f.change || <strong>none yet</strong>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
