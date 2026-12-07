import { Minus, Plus } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Card } from "../../core/cards";
import { dependencyLayout, NODE_HEIGHT, NODE_WIDTH } from "./dependency-layout";
import { LANE_NAMES } from "./face";
import { itemHref } from "./work-items-view";
import type { WorkMenu } from "./work-items";
import "./dependencies.css";

type Open = (id: string, from: HTMLElement) => void;
const emptyMenus: readonly WorkMenu[] = [];

function connections(menus: readonly WorkMenu[]) {
  const declared = new Map<string, { title: string; plans: WorkMenu[] }>();
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  const edges: { from: string; to: string }[] = [];
  for (const plan of menus) for (const card of plan.cards) {
    if (!declared.has(card.id)) declared.set(card.id, { title: card.title, plans: [] });
    declared.get(card.id)!.plans.push(plan);
    for (const from of card.dependsOn ?? []) {
      if (!incoming.has(card.id)) incoming.set(card.id, new Set());
      if (!outgoing.has(from)) outgoing.set(from, new Set());
      if (incoming.get(card.id)!.has(from)) continue;
      incoming.get(card.id)!.add(from);
      outgoing.get(from)!.add(card.id);
      edges.push({ from, to: card.id });
    }
  }
  const connected = [...declared].filter(([id]) => incoming.has(id) || outgoing.has(id));
  const plans = [...new Set(connected.flatMap(([, card]) => card.plans))].sort((a, b) => a.title.localeCompare(b.title));
  return { declared, incoming, outgoing, edges, connected, plans };
}

function focusedEdges(graph: ReturnType<typeof connections>, plan: string) {
  if (!plan) return graph.edges;
  // Keep every connected prerequisite and successor, even outside the selected plan.
  const queue = graph.connected.filter(([, card]) => card.plans.some(p => p.id === plan)).map(([id]) => id);
  const seen = new Set(queue);
  for (const id of queue) for (const neighbours of [graph.incoming.get(id), graph.outgoing.get(id)]) {
    for (const next of neighbours ?? []) if (!seen.has(next)) (seen.add(next), queue.push(next));
  }
  return graph.edges.filter(({ from }) => seen.has(from));
}

function phase(card: Card | undefined, known: boolean) {
  if (!known) return "missing";
  if (card?.status === "done") return "done";
  if (card?.status === "doing" || card?.status === "review") return "active";
  return "planned";
}

export function BoardDependencies({ menus = emptyMenus, cards, unavailable, incomplete, onOpen, children }: {
  menus?: readonly WorkMenu[]; cards: ReadonlyMap<string, Card>; unavailable?: string; incomplete?: boolean;
  onOpen: Open; children?: ReactNode;
}) {
  const [chosenPlan, setPlan] = useState("");
  const [zoom, setZoom] = useState<number>();
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const viewport = useRef<HTMLDivElement>(null);
  const marker = useId();
  const graph = useMemo(() => connections(menus), [menus]);
  const plan = graph.plans.some(p => p.id === chosenPlan) ? chosenPlan : "";
  const layout = useMemo(() => dependencyLayout(focusedEdges(graph, plan)), [graph, plan]);
  const hasMap = !unavailable && layout.nodes.length > 0;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const measure = () => setAvailable({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMap]);

  const fit = available.width && available.height ? Math.min(1, available.width / layout.width, available.height / layout.height) : 1;
  const scale = zoom ?? (available.width < 550 ? 1 : Math.max(.68, fit));
  const know = (id: string) => cards.has(id) || graph.declared.has(id);
  const open = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(id, event.currentTarget);
  };

  return <section className="board-dependencies" aria-labelledby="board-dependencies-title">
    <header className="board-map-heading">
      <div>
        <h2 id="board-dependencies-title">Dependency map</h2>
        <p>Follow completed work through to what it unlocks, across plans.</p>
      </div>
      {hasMap && graph.plans.length > 1 && <label>
        Plan
        <select value={plan} onChange={(e) => {
          setPlan(e.target.value);
          setZoom(undefined);
          viewport.current?.scrollTo(0, 0);
        }}>
          <option value="">All connected plans</option>
          {graph.plans.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      </label>}
    </header>
    {unavailable ? <p className="board-none">Dependencies unavailable: {unavailable}</p>
      : !hasMap ? <p className="board-map-empty">{incomplete ? "No dependencies could be read from the available plans." : "No dependencies recorded yet. Cards appear here when a plan links them to earlier work."}</p>
      : <>
        <div className="board-map-toolbar">
          <div className="board-map-legend" aria-label="Card states">
            <span data-phase="done">Completed</span>
            <span data-phase="active">In progress</span>
            <span data-phase="planned">Planned</span>
          </div>
          <div className="board-map-controls" role="group" aria-label="Map zoom">
            <button className="board-tool" type="button" aria-label="Zoom out" disabled={scale <= .35} onClick={() => setZoom(Math.max(.35, scale - .15))}><Minus aria-hidden size={16} /></button>
            <output aria-label="Zoom">{Math.round(scale * 100)}%</output>
            <button className="board-tool" type="button" aria-label="Zoom in" disabled={scale >= 1.3} onClick={() => setZoom(Math.min(1.3, scale + .15))}><Plus aria-hidden size={16} /></button>
            <button className="board-tool" type="button" onClick={() => { setZoom(fit); viewport.current?.scrollTo(0, 0); }}>Fit</button>
          </div>
        </div>
        {incomplete && <p className="board-none">Some plans could not be read. The map may be incomplete.</p>}
        <div className="board-map-viewport" ref={viewport} role="region" tabIndex={0} aria-label="Connected cards, from prerequisites to successors">
          <div className="board-map-scale" style={{ width: Math.floor(layout.width * scale), height: Math.ceil(layout.height * scale) }}>
            <div className="board-map-plane" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }}>
              <svg className="board-map-wires" width={layout.width} height={layout.height} aria-hidden="true">
                <defs>{["done", "planned", "missing"].map(state => <marker key={state} id={`${marker}-${state}`} className="board-map-tip" data-phase={state}
                  viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0 0 8 4 0 8Z" />
                </marker>)}</defs>
                {layout.edges.map(({ from, to, path }) => {
                  const state = !know(from) ? "missing" : cards.get(from)?.status === "done" ? "done" : "planned";
                  return <path key={`${from}:${to}`} d={path} data-phase={state} markerEnd={`url(#${marker}-${state})`} />;
                })}
              </svg>
              {layout.nodes.map(({ id, x, y, cycle }) => {
                const card = cards.get(id), declared = graph.declared.get(id);
                const title = card?.title ?? declared?.title ?? "Missing card";
                const known = !!(card || declared);
                const predecessors = [...graph.incoming.get(id) ?? []];
                const successors = [...graph.outgoing.get(id) ?? []];
                const missing = predecessors.some(from => !know(from));
                const state = phase(card, known);
                const relation = `${marker}-${id}`;
                const status = card?.status === "idea" ? "Idea" : card && LANE_NAMES[card.status];
                const badge = card?.archived ? `${status} · Archived` : status ?? (known ? "Planned" : "Not found");
                return <article key={id} className="board-map-card" data-phase={state}
                  style={{ left: x, top: y, width: NODE_WIDTH, height: NODE_HEIGHT }}>
                  <div className="board-map-id"><code>{id}</code><span>{badge}</span></div>
                  {known ? <a className="board-map-title" href={itemHref(id)} onClick={(e) => open(e, id)} data-work-link={id}
                    title={title} aria-label={`${id}: ${title}`} aria-describedby={relation}>{title}</a>
                    : <strong className="board-map-title">{title}</strong>}
                  <div className="board-map-foot">
                    {declared?.plans.map(p => <a key={p.id} href={itemHref(p.id)} onClick={(e) => open(e, p.id)}
                      aria-label={`Plan ${p.title} (${p.id})`} title={p.title}>{p.id}</a>)}
                    {cycle || missing ? <span className="board-map-warning">{cycle && missing ? "Cycle · Missing link" : cycle ? "Dependency cycle" : "Missing prerequisite"}</span> : null}
                  </div>
                  <span className="board-map-sr" id={relation}>
                    {predecessors.length ? `Depends on ${predecessors.join(", ")}. ` : ""}
                    {successors.length ? `Unlocks ${successors.join(", ")}.` : ""}
                  </span>
                </article>;
              })}
            </div>
          </div>
        </div>
        <p className="board-map-caption"><span aria-hidden="true">→</span> Arrows point to the work that depends on the previous card.
          {!layout.nodes.some(({ id }) => cards.get(id)?.status === "done") && " No completed work is linked in this view yet."}
        </p>
      </>}
    {children && <details className="board-map-progress"><summary>Factory progress and evidence</summary>{children}</details>}
  </section>;
}
