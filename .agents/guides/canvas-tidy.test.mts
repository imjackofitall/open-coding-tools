import assert from "node:assert/strict";
import test from "node:test";
import { faults, layout } from "./canvas-tidy.mts";

const frame = (id: string, title: string, parent: string | null = null) => ({ id, title, parent, kind: "group" });
const pane = (id: string, title: string, parent: string | null = null) => ({ id, title, parent, kind: "terminal" });
const lead = pane("z", "Spec Lead");
const cooks = (n: number) => [frame("b", "Cooks"), ...Array.from({ length: n }, (_, i) => pane(`b${i}`, `Cook ${i}`, "b"))];
const kitchen = [frame("a", "Test kitchen", "b"), ...Array.from({ length: 8 }, (_, i) => pane(`a${i}`, `Terminal ${i}`, "a"))];
const chef = [frame("c", "Chiperus and her cooks"), pane("c0", "Cook", "c"), pane("c1", "Chiperus", "c")];

for (const [name, nodes] of [
	["empty canvas", []], ["Spec Lead alone", [lead]], ...[1, 2, 3].map((n) => [`${n} cooks`, cooks(n)] as const),
	["eight test panes", kitchen.map((n) => n.id === "a" ? { ...n, parent: null } : n)],
	["all together, including a nested test frame", [lead, ...cooks(3), ...kitchen, ...chef, pane("0", "Loose")]],
] as const) {
	test(`${name}: matches the spacing rule in any input order`, () => {
		const target = layout(nodes);
		assert.deepEqual(target.map((r) => r.id).sort(), nodes.map((n) => n.id).sort());
		assert.deepEqual(faults(target), []);
		for (let i = 0; i < nodes.length; i++) {
			const shifted = [...nodes.slice(i), ...nodes.slice(0, i)].reverse();
			const scattered = shifted.map((r, j) => ({ ...r, x: j * 23, y: -j, width: 12, height: 24 }));
			assert.deepEqual(layout(scattered), target);
		}
	});
}

const geometry = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => [x, y, width, height];

test("the lead is top left and cook geometry does not change with the number of cooks", () => {
	assert.deepEqual(layout([lead]).map(geometry), [[0, 0, 1344, 1008]]);
	for (const count of [1, 2, 3]) {
		const [group, ...members] = layout(cooks(count));
		assert.deepEqual(geometry(group), [0, 0, [720, 1392, 2064][count - 1], 1128]);
		assert.deepEqual(members.map(geometry), [[48, 72, 624, 1008], [720, 72, 624, 1008], [1392, 72, 624, 1008]].slice(0, count));
	}
});

test("test panes keep the same size, including in a partially filled row", () => {
	assert.deepEqual(layout(kitchen).map(geometry), [
		[0, 0, 2064, 1512],
		[48, 72, 624, 432], [720, 72, 624, 432], [1392, 72, 624, 432],
		[48, 552, 624, 432], [720, 552, 624, 432], [1392, 552, 624, 432],
		[48, 1032, 624, 432], [720, 1032, 624, 432],
	]);
});

test("the test frame moves out and Chiperus precedes her cooks regardless of node IDs", () => {
	const rows = layout([pane("0", "Loose"), ...kitchen, ...chef, ...cooks(1), lead]);
	assert.deepEqual(rows.filter((r) => r.parent === null).map((r) => r.id), ["z", "b", "c", "a", "0"]);
	assert.deepEqual(rows.filter((r) => r.parent === "c").map((r) => r.id), ["c1", "c0"]);
});

test("the checker names bad insets and both panes in an overlap", () => {
	const [group, left, right] = layout(cooks(2));
	assert.deepEqual(faults([group, { ...left, y: 71 }, { ...right, x: left.x, y: 71 }]), [
		"Cooks (b) right inset: 720 px, expected 48",
		"Cooks (b) top inset below title: 37 px, expected 38",
		"Cooks (b) bottom inset: 49 px, expected 48",
		"Cook 0 (b0) → Cook 1 (b1) horizontal gap: -624 px, expected 48",
		"Cook 0 (b0) overlaps Cook 1 (b1)",
	]);
});
