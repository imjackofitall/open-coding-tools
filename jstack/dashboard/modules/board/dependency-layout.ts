export const NODE_WIDTH = 212;
export const NODE_HEIGHT = 102;

const MARGIN = 28;
const COLUMN_GAP = 96;
const ROW_GAP = 34;
const COMPONENT_GAP = 52;
const EXIT = 22;
const RAIL_GAP = 10;

type Link = { from: string; to: string };
type Node = { id: string; x: number; y: number; cycle: boolean };
type Edge = Link & { path: string };
type Layout = { nodes: Node[]; edges: Edge[]; width: number; height: number };
type Vertex = {
  id: string;
  next: Set<Vertex>;
  previous: Vertex[];
  remaining: number;
  rank: number;
  x: number;
  y: number;
};

const byId = (a: Vertex, b: Vertex) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function ranks(group: readonly Vertex[]) {
  const ready = group.filter((v) => v.remaining === 0);
  let last = -1;
  for (let i = 0; i < ready.length; i++) {
    const v = ready[i]!;
    last = Math.max(last, v.rank);
    for (const next of v.next) {
      next.rank = Math.max(next.rank, v.rank + 1);
      if (--next.remaining === 0) ready.push(next);
    }
  }
  // A cycle and everything waiting on it have no proven topological rank.
  const columns: Vertex[][] = [];
  for (const v of group) {
    if (v.remaining) v.rank = last + 1;
    (columns[v.rank] ??= []).push(v);
  }
  return columns;
}

export function dependencyLayout(input: readonly Link[]): Layout {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const graph = new Map<string, Vertex>();
  const vertex = (id: string) => {
    let v = graph.get(id);
    if (!v) graph.set(id, v = { id, next: new Set(), previous: [], remaining: 0, rank: 0, x: 0, y: 0 });
    return v;
  };
  for (const { from, to } of input) {
    const a = vertex(from);
    const b = vertex(to);
    if (a.next.has(b)) continue;
    a.next.add(b);
    b.previous.push(a);
    b.remaining++;
  }
  if (!graph.size) return { nodes, edges, width: 0, height: 0 };

  const seen = new Set<Vertex>();
  let width = 0;
  let top = MARGIN;
  for (const root of [...graph.values()].sort(byId)) {
    if (seen.has(root)) continue;
    const group: Vertex[] = [];
    const visit = (v: Vertex) => {
      if (!seen.has(v)) {
        seen.add(v);
        group.push(v);
      }
    };
    visit(root);
    for (let i = 0; i < group.length; i++) {
      const v = group[i]!;
      for (const next of v.next) visit(next);
      for (const previous of v.previous) visit(previous);
    }
    group.sort(byId);
    const columns = ranks(group);
    let outside = 0;
    const links: [Vertex, Vertex][] = [];
    for (const from of group) {
      for (const to of [...from.next].sort(byId)) {
        links.push([from, to]);
        if (to.rank !== from.rank + 1) outside++;
      }
    }
    const tallest = columns.reduce((n, c) => Math.max(n, c.length), 0);
    const rowPitch = NODE_HEIGHT + ROW_GAP;
    const bodyTop = top + (outside ? outside * RAIL_GAP + 12 : 0);
    const left = MARGIN + EXIT;
    for (const [rank, column] of columns.entries()) {
      const x = left + rank * (NODE_WIDTH + COLUMN_GAP);
      const start = bodyTop + (tallest - column.length) * rowPitch / 2;
      for (const [i, v] of column.entries()) {
        v.x = x;
        v.y = start + i * rowPitch;
        nodes.push({ id: v.id, x, y: v.y, cycle: v.remaining > 0 });
      }
      width = Math.max(width, x + NODE_WIDTH + EXIT + MARGIN);
    }
    let rail = top;
    for (const [from, to] of links) {
      const x = from.x + NODE_WIDTH;
      const y = from.y + NODE_HEIGHT / 2;
      const end = to.y + NODE_HEIGHT / 2;
      let path: string;
      if (to.rank === from.rank + 1) {
        const middle = (x + to.x) / 2;
        path = `M ${x} ${y} C ${middle} ${y} ${middle} ${end} ${to.x} ${end}`;
      } else {
        // Leave each column in its clear aisle and cross above all cards in this component.
        path = `M ${x} ${y} H ${x + EXIT} V ${rail} H ${to.x - EXIT} V ${end} H ${to.x}`;
        rail += RAIL_GAP;
      }
      edges.push({ from: from.id, to: to.id, path });
    }
    top = bodyTop + tallest * rowPitch - ROW_GAP + COMPONENT_GAP;
  }
  return { nodes, edges, width, height: top - COMPONENT_GAP + MARGIN };
}
