import { expect, test } from "vitest";
import { dependencyLayout, NODE_HEIGHT, NODE_WIDTH } from "./dependency-layout";

function orthogonalPoints(path: string) {
  const points: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (const [, command, first, second] of path.matchAll(/([MHV]) (\d+)(?: (\d+))?/g)) {
    if (command === "M" || command === "H") x = Number(first);
    if (command === "M" || command === "V") y = Number(second ?? first);
    points.push([x, y]);
  }
  return points;
}

test("a dependency branch merges once and a shortcut reaches the left intake without covering cards", () => {
  const input = [
    { from: "A", to: "B" }, { from: "A", to: "C" }, { from: "B", to: "D" },
    { from: "C", to: "D" }, { from: "A", to: "D" }, { from: "A", to: "D" },
  ];
  const layout = dependencyLayout(input);
  expect(dependencyLayout([...input].reverse())).toEqual(layout);
  const [a, b, c, d] = layout.nodes;
  expect(layout.nodes.map(node => node.id)).toEqual(["A", "B", "C", "D"]);
  expect(a!.x + NODE_WIDTH).toBeLessThan(b!.x);
  expect(c!.x).toBe(b!.x);
  expect(b!.y + NODE_HEIGHT).toBeLessThan(c!.y);
  expect(b!.x + NODE_WIDTH).toBeLessThan(d!.x);
  expect(layout.edges.map(({ from, to }) => from + to)).toEqual(["AB", "AC", "AD", "BD", "CD"]);
  const points = orthogonalPoints(layout.edges.find(e => e.from === "A" && e.to === "D")!.path);
  expect(points[0]).toEqual([a!.x + NODE_WIDTH, a!.y + NODE_HEIGHT / 2]);
  expect(points.at(-1)).toEqual([d!.x, d!.y + NODE_HEIGHT / 2]);
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1]!;
    const [x2, y2] = points[i]!;
    expect(layout.nodes.some(n =>
      Math.min(x1, x2) < n.x + NODE_WIDTH && Math.max(x1, x2) > n.x &&
      Math.min(y1, y2) < n.y + NODE_HEIGHT && Math.max(y1, y2) > n.y,
    )).toBe(false);
  }
});

test("cycles and dependent cards are flagged without blocking or overlapping an independent group", () => {
  const layout = dependencyLayout([
    { from: "B", to: "A" }, { from: "A", to: "B" }, { from: "B", to: "C" },
    { from: "D", to: "D" }, { from: "E", to: "F" },
  ]);
  const blocked = layout.nodes.filter(node => node.cycle);
  const active = layout.nodes.filter(node => !node.cycle);
  expect(blocked.map(node => node.id)).toEqual(["A", "B", "C", "D"]);
  expect(active.map(node => node.id)).toEqual(["E", "F"]);
  expect(Math.max(...blocked.map(node => node.y + NODE_HEIGHT))).toBeLessThan(Math.min(...active.map(node => node.y)));
  const self = blocked.find(node => node.id === "D")!;
  for (const [x, y] of orthogonalPoints(layout.edges.find(edge => edge.from === "D")!.path)) {
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(layout.width);
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(layout.height);
  }
  expect(orthogonalPoints(layout.edges.find(edge => edge.from === "D")!.path).at(-1))
    .toEqual([self.x, self.y + NODE_HEIGHT / 2]);
});
