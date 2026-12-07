"use client";
// The verdict and asks lead. The executive chef’s to-dos sit beside the measures.
import { ArrowDown, ArrowUp, Equal, Hand } from "lucide-react";
import type { ViewProps } from "../../core/contract";
import { Missing } from "../../core/ui/ui";
import type { Health, Metric } from "./index";
import "./health.css";

const ARROW = { better: ArrowDown, worse: ArrowUp, same: Equal };

function Card({ m, prev, verdict }: { m: Metric; prev: string | null; verdict?: string }) {
  const Arrow = m.trend && ARROW[m.trend];
  return (
    <li className={`health-card sk${m.trend ? ` ${m.trend}` : ""}`} data-metric={m.key} data-trend={m.trend ?? ""}>
      <h3>
        {m.label} {verdict && <span className={`health-verdict-chip ${verdict === "refuted" ? "bad" : verdict === "holds" ? "ok" : ""}`}>{verdict}</span>}
      </h3>
      <p className="health-now">
        <b className={m.now.length > 12 ? "long" : undefined}>{m.now}</b>
        {Arrow && (
          <span className="health-trend">
            <Arrow aria-hidden size={20} strokeWidth={2.5} /> {m.trend}
          </span>
        )}
      </p>
      {prev && m.before !== null && (
        <p className="health-before">
          {prev}: {m.before}
        </p>
      )}
      {m.noTrend && <p className="health-detail">{m.noTrend}</p>}
      {m.detail && <p className="health-detail">{m.detail}</p>}
    </li>
  );
}

/** The executive chef's open to-dos, in a panel beside the numbers as the board's kitchen line is beside its lanes. */
function Doing({ d }: { d: Health["doing"] }) {
  return (
    <aside className="health-side sk" aria-labelledby="health-doing">
      <h2 id="health-doing">What the executive chef is doing</h2>
      {d.why ? (
        <p className="health-none">{d.why}</p>
      ) : d.tasks.length ? (
        <ul>
          {d.tasks.map((t) => (
            <li key={`${t.phase}\0${t.content}`} className={t.status}>
              <b>{t.status === "in_progress" ? "Doing" : "Next"}</b> {t.content} <span className="health-phase">{t.phase}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="health-none">Nothing open on its to-do list.</p>
      )}
      <p className="health-detail">From {d.file}.</p>
    </aside>
  );
}

export default function HealthView({ section: s }: ViewProps<Health>) {
  return (
    <div className="health-wrap">
      {s.ok ? <Measured s={s} /> : s.pending ? <p className="health-none">{s.why}</p> : <Missing file={s.file} why={s.why} />}
      <Doing d={s.doing} />
    </div>
  );
}

function Measured({ s }: { s: Extract<Health, { ok: true }> }) {
  return (
    <div className="health">
      <h2 className="health-verdict">{s.verdict}</h2>
      {s.needs.length > 0 && (
        <section className="health-needs" aria-labelledby="health-needs">
          <h2 id="health-needs">
            <Hand aria-hidden size={20} strokeWidth={2} /> Needs executive chef
          </h2>
          <ul>
            {s.needs.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </section>
      )}
      <section aria-labelledby="health-finish">
        <h2 id="health-finish">Start to finish per task</h2>
        {s.finish.length ? (
          <>
            {s.landings && <p className="health-context">{s.landings}</p>}
            <ul className="health-grid lead">
              {s.finish.map((m) => <Card key={m.key} m={m} prev={s.prev} />)}
            </ul>
          </>
        ) : (
          <p className="health-none">Start to finish hasn’t been measured.</p>
        )}
      </section>
      <section aria-labelledby="health-numbers">
        <h2 id="health-numbers">Wave-over-wave measures</h2>
        <p className="health-context">{s.compare}</p>
        <ul className="health-grid">
          {s.metrics.map((m) => (
            <Card key={m.key} m={m} prev={s.prev} />
          ))}
        </ul>
      </section>
      {s.hypotheses.length > 0 && (
        <section aria-labelledby="health-hypotheses">
          <h2 id="health-hypotheses">
            Hypotheses <span className="count">{s.hypotheses.length}</span>
          </h2>
          <ul className="health-grid">
            {s.hypotheses.map((h) => (
              <Card key={h.key} m={h} prev={s.prev} verdict={h.verdict} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
