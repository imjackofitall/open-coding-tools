import type { ReactNode } from "react";
import { Missing } from "../../core/ui/ui";
import { clockTime, COOK_WORD, VERDICT_WORD, type Cook } from "../board/face";
import type { Line, Part } from "../board/line";
import { itemHref } from "../board/work-items-view";

export type KitchenActivityData = Pick<Line, "cooks" | "plates" | "decisions" | "faults" | "hypotheses"> & {
  at: number;
  slices: readonly { id: string; title: string; phase: string; card: string }[];
};

function show<T>(part: Part<T>, body: (value: T) => ReactNode) {
  if (part.ok) return body(part.value);
  return part.pending ? <p>{part.why}</p> : <Missing file={part.file} why={part.why} />;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function KitchenActivity({ activity }: { activity: KitchenActivityData }) {
  const slices = new Map(activity.slices.map(slice => [slice.id, slice]));
  const row = (cook: Cook) => {
    const role = !/\d/.test(cook.name);
    const slice = slices.get(cook.name);
    const title = slice?.title ?? cook.title ?? (role ? capitalise(cook.name) : cook.doing ?? "Work with no brief");
    return <li key={cook.name}>
      <strong>{slice ? <a href={itemHref(slice.id)}>{title}</a> : title}</strong>
      {slice && <span> · {slice.card} · {slice.phase}</span>}
      <div>{capitalise(COOK_WORD[cook.state])}: {cook.note ?? `${cook.doing ?? "Nothing in progress"} (${cook.done} of ${cook.total} done)`}
        {cook.since !== null && ` · last change ${clockTime(cook.since, activity.at)}`}{!role && ` · ${cook.name}`}</div>
    </li>;
  };
  return <section aria-labelledby="overview-kitchen-activity">
    <h3 id="overview-kitchen-activity">Cook activity</h3>
    {show(activity.cooks, cooks => {
      const active = (cook: Cook) => /\d/.test(cook.name) && cook.state !== "done" && cook.state !== "ended";
      const stations = cooks.filter(active);
      const other = cooks.filter(cook => !active(cook));
      return <>
        {stations.length ? <ul>{stations.map(row)}</ul> : <p>No active cook stations.</p>}
        {other.length > 0 && <details><summary>Other cooks and roles ({other.length})</summary><ul>{other.map(row)}</ul></details>}
      </>;
    })}
    <details>
      <summary>Independent check history</summary>
      <p><a href="#verify">Open Verify for card checks and evidence</a>.</p>
      {show(activity.plates, plates => plates.length ? <ul>{plates.map(plate => {
        const slice = slices.get(plate.slice);
        const title = slice?.title ?? plate.title ?? "Work with no brief";
        return <li key={plate.slice}>
          <strong>{slice ? <a href={itemHref(slice.id)}>{title}</a> : title}</strong>
          <div>{capitalise(VERDICT_WORD[plate.verdict])} · {plate.slice}{plate.commit && ` at ${plate.commit}`} · {plate.from}</div>
        </li>;
      })}</ul> : <p>No independent verdicts recorded.</p>)}
    </details>
    <details>
      <summary>Today’s numbers</summary>
      {show(activity.decisions, n => <p><b>{n}</b> decisions today</p>)}
      {show(activity.faults, f => <p><b>{f.changed} of {f.logged}</b> faults today turned into kitchen changes</p>)}
      {show(activity.hypotheses, h => h.measured ? <>
        <p>Hypotheses <b>measured</b>, {h.from} to {h.to}</p>
        <table className="overview-hypotheses">
          <thead><tr><th scope="col">Hypothesis</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
          <tbody>{h.rows.map(r => <tr key={r.label}><td>{r.label}</td><td>{r.before}</td><td>{r.after}</td></tr>)}</tbody>
        </table>
      </> : <p>Hypotheses <b>not measured</b>: only one wave so far</p>)}
    </details>
  </section>;
}
