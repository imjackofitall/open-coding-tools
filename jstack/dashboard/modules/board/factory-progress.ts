import { CHECKLIST_PATH, checklistRows, parseChecklist } from "../../../executive-chef/checklist-model";
import type { Read } from "../../core/contract";

export const factorySource = { kind: "text", path: CHECKLIST_PATH, maxBytes: 64 * 1024 } as const;

type FactoryProgress = {
  title: string;
  owner: string;
  items: { id: string; title: string; state: string; reason?: string; evidence?: string; menus: string[] }[];
};
export type FactoryProgressSource = Read<FactoryProgress>;

export function factoryProgress(read?: Read<string>): FactoryProgressSource | undefined {
  if (!read || !read.ok && read.why === "missing") return;
  if (!read.ok) return read;
  try {
    const data = parseChecklist(JSON.parse(read.value));
    const items = checklistRows(data).map(({ item, menus, state, reason }) => ({
      id: item.id, title: item.title, state, evidence: item.evidence, reason, menus: menus.map(menu => menu.id),
    }));
    return { ok: true, file: read.file, value: { title: data.title, owner: data.owner, items } };
  } catch (e) {
    return { ok: false, file: read.file, why: e instanceof Error ? e.message : String(e) };
  }
}
