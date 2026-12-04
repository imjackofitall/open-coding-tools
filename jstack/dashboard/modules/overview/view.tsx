"use client";
// The chef's first glance, in this order: what needs them now, the key numbers, the last 14 days,
// agent health, then every other module as a compact tile. Each part links to its module (the shell
// follows the hash). A part with nothing to say is left out, so the page has no empty boxes.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ViewProps } from "../../core/contract";
import { Bars, Kpi, Split } from "../../core/ui/charts";
import { Badge, Missing } from "../../core/ui/ui";
import type { Overview, Row } from "./index";
import { CardFace, DecisionQueue } from "../board/card-face";
import { overviewDecision } from "../board/decision-route";
import { DEFAULT_PREFS, LEGACY_PREFS_KEY, PREFS_KEY, readPrefs } from "../board/face";
import { indexWork, itemHref, MenuTile } from "../board/work-items-view";
import "./overview.css";

const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric" });
const HealthView = lazy(() => import("../health/view"));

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
  const [healthOpen, setHealthOpen] = useState(false);
  const [compact, setCompact] = useState(DEFAULT_PREFS.compact);
  const queue = useRef<HTMLElement>(null);
  const initial = useRef(overviewDecision.current?.restore ? overviewDecision.current.id : undefined);
  useEffect(() => {
    try { setCompact(readPrefs(localStorage.getItem(PREFS_KEY) ?? localStorage.getItem(LEGACY_PREFS_KEY)).compact); } catch {}
    if (!initial.current || !queue.current) return;
    queue.current.querySelector<HTMLElement>(`[data-id="${CSS.escape(initial.current)}"] .board-title, [data-work-link="${CSS.escape(initial.current)}"]`)?.focus();
    delete overviewDecision.current;
  }, []);
  const openDecision = (id: string) => {
    overviewDecision.current = { id, restore: false };
    location.hash = itemHref(id);
  };
  if (!s.needs.length && !s.kpis.length && !s.rest.length) return <Missing file="dash.config.ts" why="lists no module besides overview." />;
  const a = s.activity;
  const commits = !!a && a.commits.length > 0;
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
      <section ref={queue} className="needs overview-panel" aria-labelledby="overview-needs">
        <h2 id="overview-needs">Needs you now</h2>
        {(s.decisions?.length || s.menus?.length) ? <DecisionQueue initialId={initial.current} items={[
          ...indexWork(s.menus ?? [], []).items.map((menu) => ({ id: menu.id, menu, decision: undefined })),
          ...(s.decisions ?? []).map((decision) => ({ id: decision.id, menu: undefined, decision })),
        ]}>{({ menu, decision }) => decision ? <CardFace c={decision.card} tab compact={compact} decision={decision.label}
          runs={decision.run ? { [decision.id]: decision.run } : undefined}
          onOpen={openDecision} /> : menu && <MenuTile item={menu} current={false} tab decision="Approve implementation plan" onOpen={openDecision} />}</DecisionQueue> : !s.needs.length && <p className="board-none">Nothing needs you.</p>}
        {s.needs.some((r) => r.id !== "board" || r.rank === 0) && <ul className="overview-alerts">
          {s.needs.filter((r) => r.id !== "board" || r.rank === 0).map((r) =>
            <li key={r.id}><strong>{r.id === "health" ? r.title : <a href={`#${r.id}`}>{r.title}</a>}</strong>{" "}<Said r={r} /></li>
          )}
        </ul>}
      </section>
      <section className="overview-panel" aria-labelledby="overview-health">
        <h2 id="overview-health">Health</h2>
        {s.health && <details onToggle={(event) => setHealthOpen(event.currentTarget.open)}>
          <summary>{s.health.ok ? s.health.verdict : "Wave measures"}</summary>
          {healthOpen && <Suspense><HealthView section={s.health} write={async () => ({ ok: false, why: "Health is read only." })} /></Suspense>}
        </details>}

      {s.kpis.length > 0 && (
        <ul className="kpis" aria-label="Key numbers">
          {s.kpis.filter((k) => k.id !== "health").slice(0, 3).map((k) => (
            <li key={`${k.id}:${k.label}`}>
              <a href={`#${k.id}`} className="box sk">
                <Kpi label={k.label} value={k.value} unit={k.unit} trend={k.trend} good={k.good} hint={k.hint} />
              </a>
            </li>
          ))}
        </ul>
      )}
      <details className="overview-details"><summary>Kitchen activity and modules</summary>

      {(commits || s.agents) && (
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
            {/* The commits list is tall: the other tiles fill the column beside it. */}
            {commits && rest}
          </div>
        </div>
      )}

      {!commits && rest}
      </details>
      </section>
    </div>
  );
}
