"use client";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import { blocked, type Row, type Trail } from "./index";
import "./trail.css";

const zoned = new Intl.DateTimeFormat("en-AU", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" });
/** "1 Nov 2026, 21:00 AEDT"; a ts that does not parse, as written. Joined here, not by format(): runtimes' ICU differ on ", " or " at ". */
const local = (ts: string) => {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return ts;
  const p = Object.fromEntries(zoned.formatToParts(t).map((part) => [part.type, part.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.timeZoneName}`;
};

const areaName = (order: string) => order.replace(/[-_]+/g, " ").replace(/(^|\/)(.)/g, (_, slash: string, first: string) => (slash ? " / " : "") + first.toUpperCase());

function proof({ why, evidence }: Row) {
  let seen: Set<string> | undefined;
  const unique = (text: string) => text.replace(/(?:[ \t]+at[ \t]+)?\b([0-9a-f]{7,40})\b/gi, (match, hash: string) => {
    const hashes = seen ??= new Set<string>();
    const key = hash.toLowerCase();
    if (hashes.has(key)) return "";
    hashes.add(key);
    return match;
  });
  const source = unique(evidence);
  return { why: unique(why), evidence: source };
}

function Decision({ row: { card, decision, slice } }: { row: Row }) {
  const code = card?.id ?? slice;
  const leading = card && decision.match(/^[A-Z][A-Z0-9]*-?[1-9]\d*\b:?[ \t]*/)?.[0];
  const detail = leading && leading.trimEnd().replace(/[-:]/g, "") === code.replace("-", "") ? decision.slice(leading.length) : decision;
  return (
    <>
      <strong>{card?.title ?? decision}</strong>
      {code && <> <small className="trail-id" translate="no">{code}</small></>}
      {card && detail && detail !== card.title && <div className="trail-detail">{detail}</div>}
    </>
  );
}

export default function TrailView({ section: s }: ViewProps<Trail>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const n = s.orders.reduce((k, o) => k + o.rows.length, 0);
  const stuck = blocked(s);
  return (
    <>
      {s.orders.length > 0 && (
        <p className="lede trail-lede">
          <b>
            {n} {n === 1 ? "decision" : "decisions"}
          </b>{" "}
          across {s.orders.length} {s.orders.length === 1 ? "area" : "areas"}, newest first.{" "}
          {s.problems.length
            ? `${s.problems.length} ${s.problems.length === 1 ? "file or row" : "files or rows"} can't be read: fix them below.`
            : stuck.length
              ? `Blocked, waiting on you: ${stuck.map((o) => `${o.rows[0]!.card?.title ?? o.rows[0]!.decision} (${areaName(o.order)}): ${o.rows[0]!.why}`).join("; ")}.`
              : "Nothing here waits on you."}
        </p>
      )}
      {s.problems.map((p) => <Missing key={p.file} file={p.file} why={p.why} />)}
      {!s.orders.length && !s.problems.length && <Empty>No decisions in {s.dir}/ yet.</Empty>}
      {s.orders.map((o) => {
        const name = areaName(o.order);
        return (
          <section className="sk trail-order" key={o.file} aria-label={name}>
            <h2>{name}</h2>
            {o.rows.length ? (
              <table className="trail-table">
                <thead>
                  <tr>
                    <th scope="col" className="trail-decision">Decision</th>
                    <th scope="col">When</th>
                    <th scope="col" className="trail-phase">Phase</th>
                    <th scope="col" className="trail-why">Why</th>
                    <th scope="col">Evidence</th>
                    <th scope="col" className="trail-result">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {o.rows.map((r) => {
                    const { why, evidence } = proof(r);
                    return (
                      <tr key={r.line}>
                        <td><Decision row={r} /></td>
                        <td><time dateTime={r.ts}>{local(r.ts)}</time></td>
                        <td>{r.phase}</td>
                        <td>{why}</td>
                        <td>{evidence}</td>
                        <td>{r.result === "untasted" ? "Not yet checked by a taster" : r.result === "ISSUES" || r.result === "BLOCKED" ? <strong>{r.result}</strong> : r.result}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p>No decisions yet.</p>
            )}
          </section>
        );
      })}
    </>
  );
}
