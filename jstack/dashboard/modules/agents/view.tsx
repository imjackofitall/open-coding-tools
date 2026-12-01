"use client";
// Agent health: the numbers that need the chef first, then every session, longest waiting first, then
// each agent's to-do list, what it is doing now first.
import type { CSSProperties } from "react";
import type { ViewProps } from "../../core/contract";
import { Kpi, Split } from "../../core/ui/charts";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { type AgentState, type Agents, TODO_WORD, type TodoStatus } from "./index";

const WORD: Record<AgentState, string> = { "needs-you": "needs you", stuck: "stuck", failed: "failed", working: "working", idle: "idle" };
// The pill's fill, from the Sketchbook palette: rose needs action, apricot waits on the chef.
const FILL: Record<AgentState, string> = { "needs-you": "var(--apricot)", stuck: "var(--rose)", failed: "var(--rose)", working: "var(--mint)", idle: "none" };
// Mint marks the task in hand, as it marks a working agent.
const TODO_FILL: Record<TodoStatus, string> = { in_progress: "var(--mint)", pending: "none", completed: "none", abandoned: "none" };
const strip: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(11rem, 1fr))", gap: ".75rem", margin: "0 0 1rem" };
const block: CSSProperties = { display: "block", marginTop: ".3rem" };

export default function AgentsView({ section: s }: ViewProps<Agents>) {
  const c = s.counts;
  const stuckAfter = s.stuckAfter < 3600 ? `${Math.round(s.stuckAfter / 60)} min` : `${Math.round(s.stuckAfter / 3600)} h`;
  const needing = s.rows.filter((r) => r.state === "needs-you" || r.state === "stuck" || r.state === "failed");
  return (
    <>
      {/* The headline first: which agents need the chef and why, or that none does. */}
      {s.rows.length > 0 && (
        <p className="lede">
          {needing.length ? (
            <>
              <b>
                {needing.length} {needing.length === 1 ? "agent needs" : "agents need"} you
              </b>
              : {needing.map((r) => `${r.name} ${WORD[r.state]}${r.note ? ` (${r.note.charAt(0).toLowerCase()}${r.note.slice(1)})` : ""}`).join("; ")}. Answer it, wake it, or end its session.
            </>
          ) : (
            <>
              <b>
                {c.working} of {s.rows.length} working
              </b>
              . Nothing here waits on you.
            </>
          )}
        </p>
      )}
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
      {s.todos.length > 0 && <h2>To-do lists</h2>}
      {s.todos.map((l) => (
        <section key={l.name} aria-labelledby={`todos-${l.name}`}>
          <h3 id={`todos-${l.name}`}>
            {l.name} {l.at !== null && <small>updated <Age since={l.at} /></small>}
          </h3>
          {l.problem ? (
            <Missing file={s.todosFrom.replace("*", l.name)} why={l.problem} />
          ) : !l.tasks.length ? (
            <Empty>Nothing on the list.</Empty>
          ) : (
            <ol>
              {l.tasks.map((t, i) => (
                <li key={i}>
                  <span className="pill" style={{ "--fill": TODO_FILL[t.status], ...(TODO_FILL[t.status] !== "none" && { color: "var(--ink-on-pastel)" }) } as CSSProperties}>
                    {TODO_WORD[t.status]}
                  </span>{" "}
                  {t.content} <small>{t.phase}</small>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
      <p>
        <small>
          From {s.from}. A working agent with no activity for {stuckAfter} counts as stuck. To-do lists from {s.todosFrom}.
        </small>
      </p>
    </>
  );
}
