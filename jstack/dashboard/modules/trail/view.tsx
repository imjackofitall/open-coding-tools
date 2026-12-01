"use client";
// One table per order, the order with the newest decision first. ISSUES and BLOCKED are drawn strong; a slice is a
// pill before its decision; a value's tabs and line breaks show as written (trail.css). Times are the reader's local
// time, with its zone: the display serves only 127.0.0.1, so the server renders in the reader's zone too.
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import { blocked, type Trail } from "./index";
import "./trail.css";

const zoned = new Intl.DateTimeFormat("en-AU", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
/** "1 Nov 2026, 21:00 AEDT"; a ts that does not parse, as written. */
const local = (ts: string) => {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? ts : zoned.format(t);
};

export default function TrailView({ section: s }: ViewProps<Trail>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const n = s.orders.reduce((k, o) => k + o.rows.length, 0);
  const stuck = blocked(s);
  return (
    <>
      {/* The page's headline first: how many decisions, and whether any of it waits on the chef. */}
      {s.orders.length > 0 && (
        <p className="lede">
          <b>
            {n} {n === 1 ? "decision" : "decisions"}
          </b>{" "}
          in {s.orders.length} {s.orders.length === 1 ? "order" : "orders"}, newest first.{" "}
          {s.problems.length
            ? `${s.problems.length} ${s.problems.length === 1 ? "file or row" : "files or rows"} can't be read: fix them below.`
            : stuck.length
              ? `Blocked, waiting on you: ${stuck.map((o) => `${o.rows[0]!.decision} (${o.order}): ${o.rows[0]!.why}`).join("; ")}.`
              : "A record of what the kitchen decided: nothing here waits on you."}
        </p>
      )}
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
                      <time dateTime={r.ts}>{local(r.ts)}</time>
                    </td>
                    <td>{r.phase}</td>
                    <td>
                      {r.slice && (
                        <>
                          <span className="pill">{r.slice}</span>{" "}
                        </>
                      )}
                      {r.decision}
                    </td>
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
