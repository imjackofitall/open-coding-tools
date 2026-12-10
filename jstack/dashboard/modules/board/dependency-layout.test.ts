import { describe, expect, it } from "vitest";
import { arrowPath, dependencyLayout } from "./dependency-layout";

const columnOf = (cells: string[][], id: string) => cells.findIndex(cell => cell.includes(id));

describe("rows and columns", () => {
  const bands = [{ id: "M1", cards: ["A", "C", "E"] }, { id: "M2", cards: ["B", "D", "C"] }, { id: "M3", cards: [] }];
  const links = [{ from: "A", to: "B" }, { from: "B", to: "C" }, { from: "A", to: "C" }, { from: "C", to: "D" }, { from: "A", to: "D" }];
  const layout = dependencyLayout(bands, links);

  it("puts a card one column right of the last card it depends on, across menus", () => {
    expect(layout.bands.map(band => band.cells)).toEqual([[["A", "E"], [], ["C"], []], [[], ["B"], [], ["D"]]]);
  });

  it("places a card two menus list in the first of them only", () => {
    expect(layout.bands[1]!.cells.flat()).toEqual(["B", "D"]);
  });

  it("lays out the same whatever order the links come in", () => {
    expect(dependencyLayout(bands, [...links].reverse())).toEqual(layout);
  });

  it("leaves out a menu that lists no card", () => {
    expect(layout.bands.map(band => band.id)).toEqual(["M1", "M2"]);
  });
});

describe("a prerequisite no menu lists", () => {
  const layout = dependencyLayout([{ id: "M1", cards: ["A", "B"] }], [{ from: "Z", to: "B" }, { from: "Y", to: "B" }]);

  it("sits at the start of its own row", () => {
    expect(layout.missing).toEqual([["Y", "Z"], []]);
  });

  it("still moves its successor one column right", () => {
    expect(columnOf(layout.bands[0]!.cells, "B")).toBe(1);
  });
});

describe("a cycle", () => {
  const layout = dependencyLayout([{ id: "M1", cards: ["A", "B", "C", "D", "E", "F", "G"] }], [
    { from: "G", to: "A" }, { from: "B", to: "A" }, { from: "A", to: "B" }, { from: "B", to: "C" },
    { from: "D", to: "D" }, { from: "E", to: "F" },
  ]);
  const cells = layout.bands[0]!.cells;

  it("puts the cards in it in one column", () => {
    expect([columnOf(cells, "A"), columnOf(cells, "B")]).toEqual([1, 1]);
  });

  it("marks the cards in it and every card after it", () => {
    expect([...layout.cycle].sort()).toEqual(["A", "B", "C", "D"]);
  });

  it("leaves a chain it does not touch in its usual columns", () => {
    expect([columnOf(cells, "E"), columnOf(cells, "F")]).toEqual([0, 1]);
  });
});

it.each([
  ["a rounded right angle to a successor lower down", { x: 160, y: 200 }, "M100 40H108Q114 40 114 46V194Q114 200 120 200H160"],
  ["a straight line to a successor level with it", { x: 160, y: 40 }, "M100 40H160"],
  ["a curve back to a successor that is not to its right", { x: 60, y: 20 }, "M100 40C148 40 12 20 60 20"],
])("an arrow from the prerequisite's right edge is %s", (_, to, path) => {
  expect(arrowPath({ x: 100, y: 40 }, to)).toBe(path);
});
