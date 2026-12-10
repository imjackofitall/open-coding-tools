type Link = { from: string; to: string };
type Band = { id: string; cards: readonly string[] };
export type MapBand = { id: string; cells: string[][] };
export type MapLayout = { bands: MapBand[]; missing: string[][]; cycle: ReadonlySet<string>; columns: number };

/** Rows are menus and a card sits one column right of the last card it depends on, ranked across every menu.
 *  A card listed by several menus sits in the first. A prerequisite no menu lists is `missing`, at the start of its
 *  own row. A cycle has no order, so its cards share one column, and they and everything after them are `cycle`. */
export function dependencyLayout(input: readonly Band[], links: readonly Link[]): MapLayout {
  const next = new Map<string, string[]>();
  const vertex = (id: string) => next.get(id) ?? (next.set(id, []), next.get(id)!);
  for (const band of input) for (const id of band.cards) vertex(id);
  const listed = new Set(next.keys());
  for (const { from, to } of links) (vertex(to), vertex(from).push(to));

  // Tarjan's strongly connected components come out successors first, so walking them backwards is topological.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const component = new Map<string, number>();
  const groups: string[][] = [];
  const stack: string[] = [];
  const visit = (v: string) => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    for (const w of next.get(v)!) {
      if (!index.has(w)) (visit(w), low.set(v, Math.min(low.get(v)!, low.get(w)!)));
      else if (!component.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const group: string[] = [];
    for (let w = ""; w !== v;) (w = stack.pop()!, component.set(w, groups.length), group.push(w));
    groups.push(group);
  };
  for (const v of next.keys()) if (!index.has(v)) visit(v);

  const depth = groups.map(() => 0);
  const looped = groups.map((group) => group.length > 1 || next.get(group[0]!)!.includes(group[0]!));
  for (let c = groups.length - 1; c >= 0; c--) for (const v of groups[c]!) for (const w of next.get(v)!) {
    const to = component.get(w)!;
    if (to === c) continue;
    depth[to] = Math.max(depth[to]!, depth[c]! + 1);
    looped[to] ||= looped[c]!;
  }
  const rank = new Map([...next.keys()].map((id) => [id, depth[component.get(id)!]!]));
  const cycle = new Set([...next.keys()].filter((id) => looped[component.get(id)!]));
  const columns = Math.max(0, ...rank.values()) + 1;

  const placed = new Set<string>();
  const cells = (ids: Iterable<string>) => {
    const row: string[][] = Array.from({ length: columns }, () => []);
    for (const id of ids) if (!placed.has(id)) (placed.add(id), row[rank.get(id)!]!.push(id));
    return row;
  };
  const bands = input.map((band) => ({ id: band.id, cells: cells(band.cards) })).filter((band) => band.cells.some((cell) => cell.length));
  const missing = cells([...next.keys()].filter((id) => !listed.has(id)).sort());
  return { bands, missing, cycle, columns };
}

type Side = { x: number; y: number };

/** The prototype's connector: out of the prerequisite's right edge, a rounded right angle, into the successor's left
 *  edge, so the arrowhead always points straight in. A successor that is not to the right (a cycle) gets a loop. */
export function arrowPath(from: Side, to: Side) {
  const { x: x1, y: y1 } = from;
  const { x: x2, y: y2 } = to;
  if (x2 - x1 < 8) return `M${x1} ${y1}C${x1 + 48} ${y1} ${x2 - 48} ${y2} ${x2} ${y2}`;
  const dy = y2 - y1;
  if (Math.abs(dy) < 1) return `M${x1} ${y1}H${x2}`;
  const mx = x1 + Math.min(14, (x2 - x1) / 2);
  const s = Math.sign(dy);
  const r = Math.min(6, Math.abs(dy) / 2, (mx - x1) / 2);
  return `M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + s * r}V${y2 - s * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}`;
}
