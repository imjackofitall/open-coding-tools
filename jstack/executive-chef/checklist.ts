import { readFileSync } from "node:fs";

import { checklistRows, parseChecklist } from "../dashboard/modules/board/checklist-model.ts";

// Requirement: CHECKLIST-1 Render project evidence as text, not document markup.
// Relied on: CHECKLIST-1 CHECKLIST-1 a card title and evidence are shown as text rather than embedded HTML
const words = (value: string) => value.replace(/[&<>\\`*_[\]~]/g, char => `&#${char.charCodeAt(0)};`);

function checklist(data: ReturnType<typeof parseChecklist>, focus?: string): string {
  const rows = checklistRows(data).map(row => ({ ...row, state: row.state === "fixture" ? "fixture verified" : row.state }));
  const items = new Map(rows.map(row => [row.item.id, row]));
  if (focus) {
    const row = rows.find(row => row.item.id === focus);
    if (!row) throw new Error(`Unknown checklist item: ${focus}`);
    const { item, menus, state, reason } = row;
    const links = menus.map(menu => `[${menu.id}](${menu.link})`).join(" · ");
    return [`## ${words(item.title)}`, `**Status:** ${state}`, links && `**Menus:** ${links}`,
      reason && `**Reason:** ${words(reason)}`, item.evidence && `**Evidence:** ${words(item.evidence)}`]
      .filter(Boolean).join("\n\n") + "\n";
  }
  const next = rows.find(row => row.state === "ready") ?? rows.find(row => row.state === "running");
  const text = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const out = [`## ${words(data.title)}`, "", `**Next:** ${next ? words(next.item.title) : "No item is ready. See the blockers below."}`, "",
    `**Owner:** ${words(data.owner)}`, "", "```mermaid", "flowchart LR"];
  for (const { item, node, menus, state, reason } of rows) {
    const label = [...menus.map(menu => menu.id), state].join(" · ");
    out.push(`  ${node}["${text(item.title)}<br/>${text(label)}${reason ? `<br/>${text(reason)}` : ""}"]`);
  }
  for (const { item, node } of rows) for (const need of item.needs ?? []) {
    const prerequisite = items.get(need.id);
    if (prerequisite) out.push(`  ${prerequisite.node} --> ${node}`);
  }
  out.push("```", "", "Arrows show required proof. This is a read-only report, not launch or landing approval.");
  return out.join("\n") + "\n";
}

try {
  const [file, focus, extra] = process.argv.slice(2);
  if (!file || extra !== undefined) throw new Error("Usage: checklist.ts SNAPSHOT.json [ITEM_ID] (use - for stdin)");
  process.stdout.write(checklist(parseChecklist(JSON.parse(readFileSync(file === "-" ? 0 : file, "utf8"))), focus));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
