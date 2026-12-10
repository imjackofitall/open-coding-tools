// Packs the Nodeterm kitchen near 16:9: Spec Lead, Cooks, Chiperus's frame, other frames, then loose nodes.
// All gaps are 48 px except the 38 px inset below each frame's 34 px title allowance. This keeps
// the frame on Nodeterm's 24 px snap grid without giving panes in the same frame different heights.
// --check measures this rule. --watch waits for the same node set for 10 seconds and logs each mutation.
// Nested frames move to the top level and empty frames are removed. No other node is created, deleted or renamed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HEIGHT = 1008, LEAD = 1344, COOK = 624, PANE = 432, GAP = 48, RATIO = 16 / 9;
const TITLE = 34, GRID = 24;
// Pane heights and gaps divide by GRID. Put the frame overhead's grid remainder below the title.
const TOP_INSET = GAP - (TITLE + 2 * GAP) % GRID;
const SHIM = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");

type Node = { id: string; kind: string; title: string; parent: string | null };
type Size = { width: number; height: number };
type Rect = Size & { x: number; y: number };
type Row = Node & Rect & { collapsed?: boolean };
type Block = Size & { node: Node; members: Node[]; cell: Size; columns: number };
const byId = (a: Node, b: Node) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const right = (r: Rect) => r.x + r.width;
const bottom = (r: Rect) => r.y + r.height;
const matchesSize = (a: Size, b: Size) => a.width === b.width && a.height === b.height;
const matchesRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && matchesSize(a, b);
const span = (n: number, size: number) => n * size + (n - 1) * GAP;

function children<T extends Node>(nodes: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const n of nodes) {
		if (n.parent === null) continue;
		const siblings = groups.get(n.parent);
		if (siblings) siblings.push(n);
		else groups.set(n.parent, [n]);
	}
	return groups;
}

/** How far a width by height is from 16:9, the same either way round. */
const off = (width: number, height: number) => Math.abs(Math.log(width / height / RATIO));

/** Target geometry from identity alone, independent of the canvas's current positions and sizes. */
export function layout(input: readonly Node[]): Row[] {
	const nodes = [...input].sort(byId);
	const groups = children(nodes.filter((n) => n.kind !== "group"));
	const frames = nodes.filter((n) => n.kind === "group" && groups.has(n.id));
	const rank = (n: Node) => n.title === "Cooks" ? 0 : n.title === "Chiperus and her cooks" ? 1 : 2;
	frames.sort((a, b) => rank(a) - rank(b));
	const loose = nodes.filter((n) => n.kind !== "group" && n.parent === null);
	const lead = loose.find((n) => n.kind === "terminal" && n.title === "Spec Lead");
	const ordered = [...(lead ? [lead] : []), ...frames, ...loose.filter((n) => n !== lead)];
	const blocks = ordered.map((node): Block => {
		const members = groups.get(node.id) ?? [];
		if (node.title === "Chiperus and her cooks") {
			members.sort((a, b) => Number(b.title.startsWith("Chiperus")) - Number(a.title.startsWith("Chiperus")));
		}
		const cell = { width: node === lead ? LEAD : COOK, height: node.kind !== "group" || rank(node) < 2 ? HEIGHT : PANE };
		if (!members.length) return { node, members, cell, columns: 0, ...cell };
		let columns = 1, score = Infinity;
		let width = 0, height = 0;
		for (let c = 1; c <= members.length; c++) {
			const w = span(c, cell.width) + 2 * GAP;
			const h = span(Math.ceil(members.length / c), cell.height) + GAP + TOP_INSET + TITLE;
			const error = off(w, h);
			if (error < score) [columns, width, height, score] = [c, w, h, error];
		}
		return { node, members, cell, columns, width, height };
	});
	const target: Row[] = [];
	let y = 0;
	for (const line of wrap(blocks)) {
		let x = 0, tallest = 0;
		for (const i of line) {
			const { node, members, cell, columns, width, height } = blocks[i];
			target.push({ id: node.id, kind: node.kind, title: node.title, parent: null, x, y, width, height });
			members.forEach((n, j) => target.push({
				id: n.id, kind: n.kind, title: n.title, parent: node.id, ...cell,
				x: x + GAP + (j % columns) * (cell.width + GAP),
				y: y + TITLE + TOP_INSET + Math.floor(j / columns) * (cell.height + GAP),
			}));
			x += width + GAP;
			tallest = Math.max(tallest, height);
		}
		y += tallest + GAP;
	}
	return target;
}

/** The blocks, in order, broken into lines at the width whose whole layout comes closest to 16:9. */
function wrap(blocks: readonly Size[]): number[][] {
	let best: number[][] = [], score = Infinity;
	for (let k = 1; k <= blocks.length; k++) {
		const limit = blocks.slice(0, k).reduce((sum, b) => sum + b.width + GAP, -GAP);
		const lines: number[][] = [];
		let used = 0;
		blocks.forEach((b, i) => {
			if (lines.length && used + GAP + b.width <= limit) lines.at(-1)!.push(i), (used += GAP + b.width);
			else lines.push([i]), (used = b.width);
		});
		const width = Math.max(...lines.map((l) => l.reduce((sum, i) => sum + blocks[i].width + GAP, -GAP)));
		const height = lines.reduce((sum, l) => sum + Math.max(...l.map((i) => blocks[i].height)) + GAP, -GAP);
		if (off(width, height) < score) (best = lines), (score = off(width, height));
	}
	return best;
}

/** Measure live rectangles, not their distance from the expected packing. */
export function faults(input: readonly Row[]): string[] {
	const rows = [...input].sort(byId);
	const byParent = children(rows);
	const at = new Map(rows.map((r) => [r.id, r]));
	const out: string[] = [];
	const name = (r: Row) => `${r.title} (${r.id})`;
	const gap = (what: string, px: number, expected = GAP) => {
		if (px !== expected) out.push(`${what}: ${px} px, expected ${expected}`);
	};
	const adjacent = (siblings: Row[]) => {
		const sorted = [...siblings].sort((a, b) => a.y - b.y || a.x - b.x);
		let tallest: Row | undefined, left: Row | undefined;
		for (const r of sorted) {
			if (left?.y === r.y) gap(`${name(left)} → ${name(r)} horizontal gap`, r.x - right(left));
			else {
				if (tallest) gap(`${name(tallest)} → ${name(r)} row gap`, r.y - bottom(tallest));
				tallest = r;
			}
			if (tallest && bottom(r) > bottom(tallest)) tallest = r;
			left = r;
		}
	};
	adjacent(rows.filter((r) => r.parent === null));
	for (const [id, members] of byParent) {
		const frame = at.get(id);
		if (!frame) {
			out.push(`Missing frame ${id} for ${members.map(name).join(", ")}`);
			continue;
		}
		const label = name(frame);
		gap(`${label} left inset`, Math.min(...members.map((r) => r.x)) - frame.x);
		gap(`${label} right inset`, right(frame) - Math.max(...members.map(right)));
		gap(`${label} top inset below title`, Math.min(...members.map((r) => r.y)) - frame.y - TITLE, TOP_INSET);
		gap(`${label} bottom inset`, bottom(frame) - Math.max(...members.map(bottom)));
		adjacent(members);
	}
	const inside = (node: Row, frame: Row) => {
		for (let id = node.parent; id !== null; id = at.get(id)?.parent ?? null) if (id === frame.id) return true;
		return false;
	};
	for (const [i, a] of rows.entries()) {
		for (let j = i + 1; j < rows.length; j++) {
			const b = rows[j];
			if (a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a) &&
				!inside(a, b) && !inside(b, a)) out.push(`${name(a)} overlaps ${name(b)}`);
		}
	}
	return out;
}

function tidy(listed: Row[], list: () => Row[], call: (...args: string[]) => void, requireGrid: () => void) {
	const held = new Set(listed.map((r) => r.parent));
	const empty = listed.filter((r) => r.kind === "group" && !held.has(r.id));
	for (const r of empty) call("ungroup", "--group", r.id);
	const rows = empty.length ? list() : listed;
	const target = layout(rows);
	if (target.length !== rows.length) throw new Error("A canvas node has no frame in the current node set");
	let at = new Map(rows.map((r) => [r.id, r]));
	const exact = (r: Row) => {
		const old = at.get(r.id);
		return old && old.parent === r.parent && matchesRect(old, r);
	};
	if (target.every(exact)) return;
	const groups = children(target);
	for (const r of target) {
		const old = at.get(r.id)!;
		if (old.collapsed && !matchesSize(r, old)) throw new Error(`Expand ${r.title} (${r.id}) before tidying`);
	}
	if (target.some((r) => (groups.has(r.id) || r.parent !== null) && !exact(r))) {
		requireGrid();
	}
	const nested = target.filter((r) => r.kind === "group" && at.get(r.id)!.parent !== null);
	if (nested.length) {
		call("move", "--nodes", nested.map((r) => r.id).join(","));
		at = new Map(list().map((r) => [r.id, r]));
	}
	const sizes = new Map<string, string[]>();
	const resized = new Set<string>();
	for (const r of target) {
		if (r.kind === "group" || matchesSize(at.get(r.id)!, r)) continue;
		const size = `${r.width},${r.height}`;
		const ids = sizes.get(size);
		if (ids) ids.push(r.id);
		else sizes.set(size, [r.id]);
		resized.add(r.id);
	}
	for (const [size, ids] of sizes) {
		const [w, h] = size.split(",");
		call("resize", "--nodes", ids.join(","), "--width", w, "--height", h);
	}
	const place = (r: Row, x: number, y: number) => call("place", "--nodes", r.id, "--x", String(x), "--y", String(y));
	for (const r of target) {
		if (r.parent !== null) continue;
		const old = at.get(r.id)!;
		const members = groups.get(r.id);
		if (!members || matchesSize(old, r) && members.every((m) => {
			const prev = at.get(m.id)!;
			return !resized.has(m.id) && prev.x - old.x === m.x - r.x && prev.y - old.y === m.y - r.y;
		})) {
			if (old.x !== r.x || old.y !== r.y) place(r, r.x, r.y);
			continue;
		}
		// Refit leaves every child's absolute position intact. Fit on-grid, then translate the
		// whole frame only if its final origin is off-grid.
		const dx = r.x % GRID, dy = r.y % GRID;
		let refitted = false;
		for (const m of members) {
			const prev = at.get(m.id)!;
			if (prev.x !== m.x - dx || prev.y !== m.y - dy) {
				place(m, m.x - dx, m.y - dy);
				refitted = true;
			}
			if (resized.has(m.id)) refitted = true;
		}
		if (!refitted) {
			const cols = members.filter((m) => m.y === members[0].y).length;
			call("arrange", "--nodes", members.map((m) => m.id).join(","), "--layout", "grid", "--cols", String(cols), "--gap", String(GAP));
		}
		if (dx || dy) place(r, r.x, r.y);
	}
	at = new Map(list().map((r) => [r.id, r]));
	const wrong = target.filter((r) => !exact(r));
	if (wrong.length || at.size !== target.length) {
		throw new Error(`Canvas changed during tidy or Nodeterm did not apply the target: ${wrong.map((r) => r.id).join(", ")}`);
	}
}

function main() {
	// The shim's endpoint returns the same geometry as typed JSON, without parsing its display text.
	const script = fs.readFileSync(SHIM, "utf8").replaceAll("Accept: text/plain", "Accept: application/json");
	const read = <T,>(...args: string[]): T => {
		const reply = JSON.parse(execFileSync("/bin/sh", ["-s", ...args], { input: script, encoding: "utf8" })) as { ok: boolean; result: T };
		if (!reply.ok) throw new Error(`Nodeterm refused ${args.join(" ")}`);
		return reply.result;
	};
	const list = () => read<Row[]>("list", "--geometry", "on");
	const apply = (rows: Row[]) => tidy(rows, list, (...args) => {
		console.log(args.join(" "));
		execFileSync("/bin/sh", [SHIM, ...args], { stdio: ["ignore", "pipe", "inherit"] });
	}, () => {
		const { settings } = read<{ settings: { key: string; value: boolean | number }[] }>("settings");
		if (settings.find((s) => s.key === "snapToGrid")?.value !== true ||
			settings.find((s) => s.key === "gridSize")?.value !== GRID) {
			throw new Error(`Canvas tidy needs Nodeterm snap-to-grid enabled at ${GRID} px to fit frames predictably`);
		}
	});
	if (process.argv.includes("--check")) {
		const problems = faults(list());
		if (problems.length) {
			console.error(problems.join("\n"));
			process.exitCode = 1;
		} else console.log(`Canvas gaps are ${GAP} px, with ${TOP_INSET} px below frame titles; no overlaps.`);
		return;
	}
	if (!process.argv.includes("--watch")) {
		apply(list());
		return;
	}
	let seen = "", since = 0, handled = false;
	const tick = () => {
		try {
			const rows = list();
			const signature = JSON.stringify(rows.sort(byId).map(({ id, kind, title, parent }) => [id, kind, title, parent]));
			const now = performance.now();
			if (signature !== seen) {
				seen = signature;
				since = now;
				handled = false;
			}
			if (!handled && now - since >= 10_000) {
				handled = true;
				apply(rows);
			}
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
		}
	};
	tick();
	setInterval(tick, 1000);
}

if (import.meta.main) main();
