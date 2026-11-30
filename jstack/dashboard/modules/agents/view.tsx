"use client";
// Agent health: the numbers that need the chef first, then every session, longest waiting first.
import type { CSSProperties } from "react";
import type { ViewProps } from "../../core/contract";
import { Kpi, Split } from "../../core/ui/charts";
import { Age, Empty, Missing } from "../../core/ui/ui";
import type { AgentState, Agents } from "./index";

const WORD: Record<AgentState, string> = { "needs-you": "needs you", stuck: "stuck", failed: "failed", working: "working", idle: "idle" };
// The pill's fill, from the Sketchbook palette: rose needs action, apricot waits on the chef.
const FILL: Record<AgentState, string> = { "needs-you": "var(--apricot)", stuck: "var(--rose)", failed: "var(--rose)", working: "var(--mint)", idle: "none" };
const strip: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(11rem, 1fr))", gap: ".75rem", margin: "0 0 1rem" };
const block: CSSProperties = { display: "block", marginTop: ".3rem" };

export default function AgentsView({ section: s }: ViewProps<Agents>) {
  const c = s.counts;
  const stuckAfter = s.stuckAfter < 3600 ? `${Math.round(s.stuckAfter / 60)} min` : `${Math.round(s.stuckAfter / 3600)} h`;
  return (
    <>
      {s.missing.map((m) => <Missing key={m.file} file={m.file} why={m.why} />)}
      {s.pending && !s.rows.length ? (
        <Empty>Reading agents…</Empty>
      ) : !s.rows.length ? (
        !s.missing.length && <Empty>No agents running.</Empty>
      ) : (
        <>
          <div style={strip}>
            <Kpi label="Need you" value={s.needs} trend={s.needsTrend} good="down" hint="Waiting on you, stuck or failed" />
            <Kpi label="Working" value={c.working} unit={`of ${s.rows.length}`} />
            <Kpi label="Utilisation, 24 h" value={s.utilisation ?? "–"} unit={s.utilisation === null ? undefined : "%"} trend={s.utilisationTrend} good="up" hint="Share of live agents working, weighted by time" />
            <Kpi label="Errors, last hour" value={s.errorsLastHour} good="down" hint="Agents that failed in the last hour" />
          </div>
          <Split
            label="Agents by state"
            parts={[
              { label: "needs you", value: c.needsYou, tone: "warn" },
              { label: "stuck", value: c.stuck, tone: "bad" },
              { label: "failed", value: c.failed, tone: "bad" },
              { label: "working", value: c.working, tone: "ok" },
              { label: "idle", value: c.idle, tone: "idle" },
            ]}
          />
          <table>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">State</th>
                <th scope="col">Since</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row" style={{ whiteSpace: "normal" }}>
                    {r.name}
                    <small style={block}>{r.kind}</small>
                    {r.cwd && <small style={block}>{r.cwd}</small>}
                  </th>
                  <td>
                    <span className="pill" style={{ "--fill": FILL[r.state], ...(FILL[r.state] !== "none" && { color: "var(--ink-on-pastel)" }) } as CSSProperties}>
                      {WORD[r.state]}
                    </span>
                    {r.note && <span style={block}>{r.note}</span>}
                  </td>
                  <td>
                    {r.waiting === null ? "unknown" : <Age since={r.waiting} />}
                    {r.lastActivity !== r.waiting && (
                      <small style={block}>active {r.lastActivity === null ? "never" : <Age since={r.lastActivity} />}</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p>
        <small>
          From {s.from}. A working agent with no activity for {stuckAfter} counts as stuck.
        </small>
      </p>
    </>
  );
}
