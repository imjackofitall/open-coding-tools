"use client";
// The chef's first glance, in this order: what needs them now, the key numbers, the last 14 days,
// agent health, then every other module as a compact tile. Each part links to its module (the shell
// follows the hash). A part with nothing to say is left out, so the page has no empty boxes.
import type { ViewProps } from "../../core/contract";
import { Bars, Kpi, Sparkline, Split } from "../../core/ui/charts";
import { Badge, Missing } from "../../core/ui/ui";
import type { Overview, Row } from "./index";
import "./overview.css";

const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric" });

/** A tile's words: its label small, its value big. */
const Said = ({ r }: { r: Row }) =>
  r.tile ? (
    <span className="value">
      <small>{r.tile.label}</small> {r.tile.value}
    </span>
  ) : (
    <span className="value none">no tile</span>
  );

export default function OverviewView({ section: s }: ViewProps<Overview>) {
  if (!s.needs.length && !s.kpis.length && !s.rest.length) return <Missing file="dash.config.ts" why="lists no module besides overview." />;
  const a = s.activity;
  const commits = !!a && a.commits.length > 0;
  const wip = !!a && a.wip.length > 0;
  const rest = s.rest.length > 0 && (
    <section aria-labelledby="overview-rest">
      <h2 id="overview-rest">Everything else</h2>
      <ul className="tiles">
        {s.rest.map((r) => (
          <li key={r.id}>
            <a href={`#${r.id}`} className={`tile ${r.tile?.tone ?? ""}`}>
              <span className="title">{r.title}</span>
              <Said r={r} />
              <Badge value={r.badge} label={`${r.title}: ${r.badge}`} />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <div className="overview">
      <section className={`needs${s.needs.length ? "" : " calm"}`} aria-labelledby="overview-needs">
        <h2 id="overview-needs">Needs you now</h2>
        {s.needs.length ? (
          <ul>
            {s.needs.map((r) => (
              <li key={r.id}>
                <a href={`#${r.id}`} className={`need sk ${r.rank === 0 ? "bad" : "warn"}`}>
                  <span className="title">{r.title}</span>
                  <Said r={r} />
                  <Badge value={r.badge} label={`${r.title}: ${r.badge}`} />
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p>Nothing needs you. Every module is fine.</p>
        )}
      </section>

      {s.kpis.length > 0 && (
        <ul className="kpis" aria-label="Key numbers">
          {s.kpis.map((k) => (
            <li key={`${k.id}:${k.label}`}>
              <a href={`#${k.id}`} className="box sk">
                <Kpi label={k.label} value={k.value} unit={k.unit} trend={k.trend} good={k.good} hint={k.hint} />
              </a>
            </li>
          ))}
        </ul>
      )}

      {(commits || wip || s.agents) && (
        <div className="graphs">
          {commits && (
            <section className="box sk" aria-labelledby="overview-commits">
              <h2 id="overview-commits">
                <a href={`#${a!.id}`}>Commits a day</a>
              </h2>
              <Bars bars={a!.commits.map((p) => ({ label: day.format(p.t), value: p.v }))} label="Commits a day, last 14 days" />
            </section>
          )}
          <div className="stack">
            {s.agents && (
              <section className="box sk" aria-labelledby="overview-agents">
                <h2 id="overview-agents">
                  <a href={`#${s.agents.id}`}>Agents</a>
                </h2>
                <Split parts={s.agents.parts} label="Agents by state" />
              </section>
            )}
            {wip && (
              <section className="box sk" aria-labelledby="overview-wip">
                <h2 id="overview-wip">Orders in progress, 14 days</h2>
                <Sparkline points={a!.wip} label="Orders in progress" />
              </section>
            )}
            {/* The commits list is tall: the other tiles fill the column beside it. */}
            {commits && rest}
          </div>
        </div>
      )}

      {!commits && rest}
    </div>
  );
}
