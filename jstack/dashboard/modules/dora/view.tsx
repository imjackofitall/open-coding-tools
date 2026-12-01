"use client";
// The four keys first, as numbers with their trend, then deploys a week, then the last deploys with
// what shipped in each and whether it failed.
import type { ViewProps } from "../../core/contract";
import { Bars, Kpi } from "../../core/ui/charts";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { type Dora, duration, NO_CI, WEEKS } from "./index";
import "./dora.css";

const week = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export default function DoraView({ section: s }: ViewProps<Dora>) {
  const k = s.keys;
  if (!k.ok) return k.pending ? <Empty>Reading git…</Empty> : <Missing file={k.command} why={k.why} />;
  const v = k.value;
  const lead = v.leadHours === null ? null : duration(v.leadHours);
  const r = s.restore;
  const restored = r?.ok && r.value.hours !== null ? duration(r.value.hours) : null;
  return (
    <>
      {/* The page's headline first, and that a measure asks nothing of the chef. */}
      <p className="lede">
        <b>{v.deploys.length ? `${v.perWeek} deploys a week` : `No deploys in ${WEEKS} weeks`}</b>. How the kitchen ships, measured from git: nothing here waits on you.
      </p>
      <div className="dora-keys">
        <Kpi label="Deployment frequency" value={v.perWeek} unit="a week" trend={v.weeks} good="up" hint={`Deploys are ${s.what}. Mean over ${WEEKS} weeks.`} />
        <Kpi label="Lead time" value={lead?.value ?? "none shipped"} unit={lead?.unit} good="down" hint="Median time from a commit to the deploy that shipped it." />
        <Kpi
          label="Change failure rate"
          value={v.failureRate === null ? "none decided" : Math.round(v.failureRate * 100)}
          unit={v.failureRate === null ? undefined : "%"}
          good="down"
          hint={`${v.failed} of ${v.decided} decided deploys had a revert or fix within ${s.days} days.`}
        />
        {r?.ok && (
          <Kpi
            label="Time to restore"
            value={restored?.value ?? "nothing restored"}
            unit={restored?.unit}
            good="down"
            hint={r.value.open === null ? `Median of ${r.value.incidents} restores on the main branch's CI.` : `CI on the main branch has failed since ${new Date(r.value.open).toISOString().slice(0, 16)}Z.`}
          />
        )}
        {!r && <Kpi label="Time to restore" value={NO_CI} />}
      </div>
      {r && !r.ok && (r.pending ? <Empty>Reading CI…</Empty> : <Missing file={r.command} why={r.why} />)}

      <h2>Deploys a week</h2>
      <Bars bars={v.weeks.map((w) => ({ label: week(w.t), value: w.v }))} label={`Deploys in each of the last ${WEEKS} weeks`} />

      <h2>Last deploys</h2>
      {v.deploys.length ? (
        <table>
          <thead>
            <tr>
              <th scope="col">Deploy</th>
              <th scope="col">When</th>
              <th scope="col">Changes</th>
              <th scope="col">Lead time</th>
              <th scope="col">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {v.deploys.map((d) => {
              const l = d.leadHours === null ? null : duration(d.leadHours);
              return (
                <tr key={`${d.name}-${d.sha}`}>
                  <td><code>{d.name}</code></td>
                  <td><Age since={d.at} /></td>
                  <td>{d.changes}</td>
                  <td>{l ? `${l.value} ${l.unit}` : "none"}</td>
                  <td>{d.failed === null ? `open for ${s.days} days` : d.failed ? <strong>failed: {d.cause}</strong> : "held"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <Empty>No deploys in {WEEKS} weeks. Deploys are {s.what}.</Empty>
      )}
    </>
  );
}
