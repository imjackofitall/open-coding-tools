import type { CHECK_WORD } from "./face";

type State = keyof typeof CHECK_WORD;
export type Segment = { id: string; state: State; tip: string };

/** Keep the exact count when a long strip has to be drawn as a single bar. */
export function Progress({ count, label, summary, segments, tone, title }: {
  count: number; label: string; summary: string; segments: readonly Segment[]; tone?: string; title?: string;
}) {
  const total = segments.length;
  const density = total > 12 ? "dense" : total > 8 ? "medium" : undefined;
  const grouped = density ? { failed: 0, look: 0, running: 0, passed: 0, waiting: 0 } : null;
  if (grouped) for (const { state } of segments) grouped[state === "queued" ? "waiting" : state]++;
  return <span className="board-progress" data-density={density}>
    <b aria-hidden="true">{count}/{total}</b>
    <span className="board-verify-state" data-state={tone} title={title}>{label}</span>
    <span className="board-meter" role="img" aria-label={summary}>
      {density !== "dense" && <span className="board-segs">
        {segments.map(({ id, state, tip }) => <i key={id} data-state={state} data-tip={tip} />)}
      </span>}
      {grouped && <span className="board-segs aggregate">
        {Object.entries(grouped).map(([state, num]) => num > 0 && <i key={state} data-state={state} style={{ flexGrow: num }} />)}
      </span>}
    </span>
  </span>;
}
