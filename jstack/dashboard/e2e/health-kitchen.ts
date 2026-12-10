import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { serialiseCard } from "../core/cards/card.ts";

const root = process.env.DASH_ROOT;
if (!root) throw new Error("Set DASH_ROOT to the throwaway kitchen directory.");
const day = 24 * 3_600_000;
const now = Date.now();
const ts = (daysAgo: number, hours = 0) => new Date(now - daysAgo * day + hours * 3_600_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const put = (rel: string, lines: string[]) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n") + "\n");
};
put("kitchen.config", ["[paths.shared]", 'trail = ".plans/trail"', 'faults = ".plans/faults.tsv"', 'todos = "work/todos"']);
const menu = [
  "---", "key: MEX001", "title: Share patches as files", "status: Approved",
  "approvals: { description: true, implementation: true }", "---", "",
  "Let musicians share an exported patch.", "", "## Implementation", "", "Write the patch as a SysEx file.",
];
put(".plans/menus/MEX001-export.md", menu);
execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../../cli/jstack.ts"), "doc", "render", path.join(root, ".plans/menus/MEX001-export.md")]);
put(".plans/menus/MEX002-routing.md", menu.map((line) => line
  .replace("MEX001", "MEX002")
  .replace("Share patches as files", "Choose how to route audio")
  .replace("implementation: true", "implementation: false")));
execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../../cli/jstack.ts"), "doc", "render", path.join(root, ".plans/menus/MEX002-routing.md")]);
put("work/todos/coordinator.json", [
  JSON.stringify({
    name: "coordinator",
    phases: [{ name: "Wave 2", tasks: [{ content: "Land the health tab", status: "in_progress" }, { content: "Brief the next wave", status: "pending" }, { content: "Read the trail", status: "completed" }] }],
  }),
]);
// Wave 1 four days ago with two chef corrections, wave 2 two days ago with one.
put(".plans/trail/order.tsv", [
  "ts\tphase\tdecision\twhy\tevidence\tresult\tslice",
  `${ts(4)}\tplan\tone slice, X1\tF1 and F2 corrected the plan\tplans/order.md\tdone\t`,
  `${ts(4, 14)}\tintegrate\tlanded\t\t\tdone\tX1`,
  `${ts(2)}\topen\twave 2\tF3 corrected the brief\tplans/order.md\tdone\t`,
  `${ts(2, 2)}\tlane\tIndependent check\t\t\tISSUES\tX2`,
  `${ts(2, 5)}\tintegrate\tlanded\t\t\tdone\tX2`,
  `${ts(2, 7)}\tintegrate\tlanded\t\t\tdone\tX3`,
  `${ts(2, 8)}\topen\tTry the task again\t\t\tdone\tX3`,
]);
put(".plans/faults.tsv", [
  "id\tdate\tsource\tcause\tstation\tfault\tchange",
  ...["F1", "F2", "F3"].map((id) => `${id}\t2026-11-01\tchef\tguessed-the-chef\tX1\tguessed what the chef meant\t`),
]);
for (const [n, ready, updated] of [[1, ts(4, 2), ts(4, 14)], [2, ts(2, 1), ts(2, 5)], [3, ts(2, 1), ts(2, 7)]] as const) {
  const id = `X-${n}`;
  put(`.plans/studio/cards/${id}.md`, [serialiseCard({
    id, file: "", title: n === 2 ? `Task 2: ${"a long title in the card filter ".repeat(5).trim()}` : `Task ${n}`,
    area: "studio", status: "review", owner: "Ben", agent: "cook-1",
    created: ready, updated, archived: null, priority: null, estimate: null, suggestions: [],
    ...(n === 1 ? {
      kind: "feature",
      // As most real cards do, the words open with the menu link line: the open card must lead with the prose after it.
      body: "[MX001 delivery menu](../../menus/MX001-delivery.md)\n\nSelect a sound without changing its saved program ID.\n\nThe host uses the existing choice order.",
    } : {
      kind: n === 2 ? "security" : "bug",
      // X-2's issue is long enough to be cut short; X-3's is one short paragraph under its heading.
      body: `## Issue\n\n${n === 2 ? "The report explains the expected behaviour. ".repeat(35) : "Saving drops the last note."}\n\n## Proposed fix\n\nRestore the original settings.\n\n![Report screenshot](/favicon.ico)`,
    }),
    log: [{ at: ready, by: "Ben", text: "moved to ready" }],
    acceptance: n === 3 ? [] : [{
      id: "a1", text: "The same check", how: "look", command: null, verified: null,
      claim: { at: updated, by: "cook-1", result: "pass", evidence: ".plans/faults.tsv", note: null },
    }],
  })]);
}
const passed = ".scratch/orchestration/events/X2.json";
put(passed, ['{"result":"pass"}']);
fs.utimesSync(path.join(root, passed), new Date(ts(2, 1)), new Date(ts(2, 1)));
put("src/unattributed.ts", ["export const version = 1;"]);
// measure.ts runs from the kitchen's root and reads its git log.
fs.symlinkSync(path.resolve(import.meta.dirname, "../.."), path.join(root, "jstack"));
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: root });
git("init", "-q");
git("add", "kitchen.config", "work");
git("commit", "-qm", "the throwaway kitchen");
git("add", "src");
git("commit", "-qm", "an unattributed change");
