import { type CSSProperties, type MouseEvent, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Card } from "../../core/cards";
import { arrowPath, dependencyLayout } from "./dependency-layout";
import { itemHref } from "./work-items-view";
import type { WorkMenu } from "./work-items";
import "./dependencies.css";

type Open = (id: string, from: HTMLElement) => void;
type Ends = Map<string, { left: number; right: number; y: number }>;
type Links = { incoming: ReadonlyMap<string, ReadonlySet<string>>; outgoing: ReadonlyMap<string, ReadonlySet<string>> };
const emptyMenus: readonly WorkMenu[] = [];

function connections(menus: readonly WorkMenu[]) {
  const declared = new Map<string, string>();
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  const edges: { from: string; to: string }[] = [];
  for (const plan of menus) for (const card of plan.cards) {
    if (!declared.has(card.id)) declared.set(card.id, card.title);
    for (const from of card.dependsOn ?? []) {
      if (!incoming.has(card.id)) incoming.set(card.id, new Set());
      if (!outgoing.has(from)) outgoing.set(from, new Set());
      if (incoming.get(card.id)!.has(from)) continue;
      incoming.get(card.id)!.add(from);
      outgoing.get(from)!.add(card.id);
      edges.push({ from, to: card.id });
    }
  }
  const layout = dependencyLayout(menus.map(menu => ({ id: menu.id, cards: menu.cards.map(card => card.id) })), edges);
  return { declared, incoming, outgoing, edges, layout };
}

/** The menus the map can focus on, in the order of its rows. The board's bar offers them as Plan. */
export const dependencyPlans = (menus: readonly WorkMenu[]) => menus.filter(menu => menu.cards.length);

/** `ids` and everything they depend on or that depends on them, however far. */
function chain(graph: Links, ids: readonly string[]) {
  const keep = new Set(ids);
  for (const links of [graph.incoming, graph.outgoing]) {
    const queue = [...ids];
    for (let id = queue.pop(); id; id = queue.pop()) {
      for (const next of links.get(id) ?? []) if (!keep.has(next)) (keep.add(next), queue.push(next));
    }
  }
  return keep;
}

/** Rows are menus and a card sits one column right of the last card it depends on. Plan (a menu id, or "" for all)
 *  keeps that menu and every card linked to it; with `done` off, finished cards and their arrows leave and the rest
 *  keep their places. Cards are drawn by `face`, so they are the Kanban faces. */
export function BoardDependencies({ menus = emptyMenus, cards, plan, done, unavailable, incomplete, face, onOpen, children }: {
  menus?: readonly WorkMenu[]; cards: ReadonlyMap<string, Card>; plan: string; done: boolean; unavailable?: string; incomplete?: boolean;
  face: (card: Card) => ReactNode; onOpen: Open; children?: ReactNode;
}) {
  const marker = useId();
  const well = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState<Ends>(new Map());
  const [lit, setLit] = useState<string | null>(null);
  const graph = useMemo(() => connections(menus), [menus]);
  const { layout } = graph;
  const focus = useMemo(() => plan ? chain(graph, menus.find(menu => menu.id === plan)?.cards.map(card => card.id) ?? []) : null, [graph, menus, plan]);
  const shown = (id: string) => (!focus || focus.has(id)) && (done || cards.get(id)?.status !== "done");
  // A prerequisite no menu lists is a real card on no menu when its file exists, and missing only when it does not.
  const unlisted = (live: boolean) => layout.missing.map(cell => cell.filter(id => cards.has(id) === live));
  const rows = [...layout.bands.map(band => ({ id: band.id, name: band.id, title: menus.find(menu => menu.id === band.id)?.title, cells: band.cells })),
    { id: "none", name: "On no menu", title: "Cards no menu lists", cells: unlisted(true) },
    { id: "missing", name: "Not found", title: "Listed as a dependency but not found", cells: unlisted(false) }]
    .map(row => ({ ...row, cells: row.cells.map(cell => cell.filter(shown)) }))
    .filter(row => row.cells.some(cell => cell.length));
  const edges = graph.edges.filter(({ from, to }) => shown(from) && shown(to));
  const visible = rows.flatMap(row => row.cells.flat()).join(" ");
  const keep = lit && visible.split(" ").includes(lit) ? chain(graph, [lit]) : null;

  // Arrows join the laid-out cards, whose heights vary, so they are measured from the page as the prototype does.
  useLayoutEffect(() => {
    const el = well.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const next: Ends = new Map();
      for (const node of el.querySelectorAll<HTMLElement>("[data-node]")) {
        const r = (node.firstElementChild ?? node).getBoundingClientRect();
        next.set(node.dataset.node!, { left: r.left - box.left, right: r.right - box.left, y: r.top - box.top + r.height / 2 });
      }
      setEnds(next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [visible]);

  const open = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(id, event.currentTarget);
  };
  const node = (id: string) => {
    const card = cards.get(id);
    const title = graph.declared.get(id);
    const predecessors = [...graph.incoming.get(id) ?? []];
    const successors = [...graph.outgoing.get(id) ?? []];
    return <div key={id} className="board-map-node" data-node={id} data-lit={keep ? keep.has(id) ? "on" : "off" : undefined}>
      <ul>{card ? face(card) : title !== undefined
        ? <li className="board-card sk" tabIndex={0}>
          <div className="board-head"><code className="board-id">{id}</code><span className="board-lane-name board-column">Planned</span></div>
          <a className="board-title" href={itemHref(id)} onClick={(e) => open(e, id)}>{title}</a>
        </li>
        : <li className="board-card sk board-map-missing" tabIndex={0}>
          <div className="board-head"><code className="board-id">{id}</code></div>
          <strong className="board-title">Missing card</strong>
          <small>Listed as a dependency but not found.</small>
        </li>}
      </ul>
      {layout.cycle.has(id) && <p className="board-map-warning">Dependency cycle</p>}
      <span className="board-map-sr">
        {predecessors.length ? `Depends on ${predecessors.join(", ")}. ` : ""}
        {successors.length ? `Unlocks ${successors.join(", ")}.` : ""}
      </span>
    </div>;
  };

  return <section className="board-dependencies" aria-label="Dependency map">
    {unavailable ? <p className="board-none">Dependencies unavailable: {unavailable}</p>
      : !layout.bands.length ? <p className="board-map-empty">{incomplete ? "No menus could be read from the available plans." : "No menu lists a card yet. Cards appear here, in their menu's row, when a menu lists them."}</p>
      : <>
        {incomplete && <p className="board-none">Some plans could not be read. The map may be incomplete.</p>}
        {!rows.length ? <p className="board-map-empty">Every card here is done. Turn Done on to see them.</p>
          : <div className="board-map" ref={well} style={{ "--columns": Math.max(5, layout.columns) } as CSSProperties}
            onFocus={(e) => setLit((e.target as Element).closest<HTMLElement>("[data-node]")?.dataset.node ?? null)}
            onClick={(e) => { if (!(e.target as Element).closest("[data-node]")) setLit(null); }}
            onKeyDown={(e) => { if (e.key === "Escape") setLit(null); }}>
            <svg className="board-map-lines" aria-hidden="true">
              <defs><marker id={marker} viewBox="0 0 8 8" refX="8" refY="4" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
                <path d="M0 0L8 4L0 8Z" fill="currentColor" />
              </marker></defs>
              {edges.map(({ from, to }) => {
                const a = ends.get(from), b = ends.get(to);
                return <path key={`${from}>${to}`} data-lit={keep ? keep.has(from) && keep.has(to) ? "on" : "off" : undefined} markerEnd={`url(#${marker})`}
                  d={a && b ? arrowPath({ x: a.right, y: a.y }, { x: b.left - 2, y: b.y }) : undefined} />;
              })}
            </svg>
            {rows.map(row => <div key={row.id} className="board-map-band" role="group" aria-label={row.title ? `${row.name}: ${row.title}` : row.name}>
              <small className="board-map-band-name" title={row.title}>{row.name}</small>
              {row.cells.map((cell, i) => <div key={i} className="board-map-cell">{cell.map(node)}</div>)}
            </div>)}
          </div>}
      </>}
    {children && <details className="board-map-progress"><summary>Factory progress and evidence</summary>{children}</details>}
  </section>;
}
