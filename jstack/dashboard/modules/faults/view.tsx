"use client";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import { CAUSES, type Faults } from "./index";
import "./faults.css";

export default function FaultsView({ section: s }: ViewProps<Faults>) {
  if (!s.ok) return <Missing file={s.file} why={s.why} />;
  const open = s.causes.filter((c) => c.open).length;
  return (
    <>
      {s.causes.length > 0 && (
        <p className="lede">
          {open ? (
            <strong>{open} {open === 1 ? "cause still needs" : "causes still need"} a kitchen change.</strong>
          ) : (
            <><strong>{s.causes.length} {s.causes.length === 1 ? "cause fixed" : "causes fixed"}.</strong> Nothing here waits on you.</>
          )}
        </p>
      )}
      {s.problems.map((p) => <Missing key={p.file} file={p.file} why={p.why} />)}
      {!s.causes.length && !s.problems.length && <Empty>No faults logged. Nothing here waits on you.</Empty>}
      {s.causes.length > 0 && (
        <table className="faults-table" aria-label="Faults by cause">
          <thead>
            <tr>
              <th scope="col">Fault</th>
              <th scope="col">Station</th>
              <th scope="col">Source</th>
              <th scope="col">Date</th>
              <th scope="col">ID</th>
            </tr>
          </thead>
          {s.causes.map((c) => {
            const meaning = Object.hasOwn(CAUSES, c.cause) ? CAUSES[c.cause] : undefined;
            return (
              <tbody key={c.cause}>
                <tr>
                  <th scope="rowgroup" colSpan={5}>
                    <div className="faults-title">
                      <h2>{meaning ? meaning.charAt(0).toUpperCase() + meaning.slice(1) : c.cause}</h2>
                      {meaning && <code translate="no">{c.cause}</code>}
                    </div>
                    <p>
                      {c.faults.length} {c.faults.length === 1 ? "fault" : "faults"}.{" "}
                      {c.open === c.faults.length ? <strong>No change yet.</strong> : c.open > 0 && (
                        <strong>{c.open} not removed yet: {c.faults.filter((f) => !f.change).map((f) => f.id).join(", ")}.</strong>
                      )}
                      {c.changes.length > 0 && <> {c.open ? "Changed so far:" : "Fixed by:"} {c.changes.join("; ")}.</>}
                    </p>
                  </th>
                </tr>
                {c.faults.map((f) => (
                  <tr key={f.line}>
                    <td>{f.fault}{!f.change && <> · Change: <strong>none yet</strong></>}</td>
                    <td>{f.station.replace(/,\s*/g, ", ")}</td>
                    <td>{f.source}</td>
                    <td>{f.date}</td>
                    <td>{f.id}</td>
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      )}
    </>
  );
}
