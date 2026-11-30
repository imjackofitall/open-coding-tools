"use client";
// One table per order, the order with the newest decision first. ISSUES and BLOCKED are drawn strong; a value's
// tabs and line breaks show as written (trail.css).
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import type { Trail } from "./index";
import "./trail.css";

export default function TrailView({ section: s }: ViewProps<Trail>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  return (
    <>
      {s.problems.map((p) => <Missing key={p.file} file={p.file} why={p.why} />)}
      {!s.orders.length && !s.problems.length && <Empty>No decisions in {s.dir}/ yet.</Empty>}
      {s.orders.map((o) => (
        <section key={o.file} aria-label={o.order}>
          <h2>{o.order}</h2>
          {o.rows.length ? (
            <table className="trail-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Phase</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Why</th>
                  <th scope="col">Evidence</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {o.rows.map((r) => (
                  <tr key={r.line}>
                    <td>
                      <time dateTime={r.ts}>{r.ts.replace("T", " ").replace(/:\d\d\+00:00$/, " UTC")}</time>
                    </td>
                    <td>{r.phase}</td>
                    <td>{r.decision}</td>
                    <td>{r.why}</td>
                    <td>{r.evidence}</td>
                    <td>{r.result === "ISSUES" || r.result === "BLOCKED" ? <strong>{r.result}</strong> : r.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No decisions in {o.file} yet.</p>
          )}
        </section>
      ))}
    </>
  );
}
