export const CHECKLIST_PATH = ".scratch/oct-implementation-checklist.json";

const states = ["waiting", "running", "blocked", "unknown", "fixture", "verified"] as const;
type Proof = "fixture" | "verified";
type State = typeof states[number];
type Need = { id: string; proof: Proof };
type Item = { id: string; title: string; state: State; needs?: Need[]; evidence?: string; reason?: string };
type Menu = { id: string; link: string; items: string[] };
type Snapshot = { title: string; owner: string; menus: Menu[]; items: Item[] };

const id = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const line = (value: unknown): value is string => typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const proof = (state: unknown): state is Proof => state === "fixture" || state === "verified";

export function parseChecklist(value: unknown): Snapshot {
  if (!record(value) || !line(value.title) || !line(value.owner) || !Array.isArray(value.menus) || !Array.isArray(value.items)) {
    throw new Error("Checklist needs a title, owner decision, menus and items");
  }
  for (const menu of value.menus) {
    if (!record(menu) || !line(menu.id) || !id.test(menu.id) || !line(menu.link) ||
      !/^\.plans\/[\w./-]+\.md$/.test(menu.link) || menu.link.split("/").includes("..") ||
      !Array.isArray(menu.items) || !menu.items.every(value => line(value) && id.test(value))) {
      throw new Error("Each menu needs an ID, a private plans link and stable item IDs");
    }
  }
  for (const item of value.items) {
    if (!record(item) || !line(item.id) || !id.test(item.id) || !line(item.title) || !states.some(state => state === item.state) ||
      (item.state === "blocked" && !line(item.reason)) || (proof(item.state) && !line(item.evidence)) ||
      (item.reason !== undefined && !line(item.reason)) || (item.evidence !== undefined && !line(item.evidence))) {
      throw new Error("Each item needs a stable ID and state; blocked items need a reason and verified items need evidence");
    }
    if (item.needs !== undefined && (!Array.isArray(item.needs) || !item.needs.every(need =>
      record(need) && line(need.id) && id.test(need.id) && proof(need.proof)))) {
      throw new Error(`${item.id}: each dependency needs an item ID and required proof`);
    }
  }
  return value as Snapshot;
}

export function checklistRows(data: Snapshot) {
  const items = new Map(data.items.map((item, i) => [item.id, { item, node: `n${i}`, menus: [] as Menu[] }]));
  if (items.size !== data.items.length || new Set(data.menus.map(menu => menu.id)).size !== data.menus.length) {
    throw new Error("Checklist repeats a stable item or menu ID");
  }
  for (const menu of data.menus) for (const member of new Set(menu.items)) {
    const entry = items.get(member);
    if (!entry) throw new Error(`${menu.id}: missing checklist item ${member}`);
    entry.menus.push(menu);
  }
  const visiting = new Set<string>();
  const ranks = { fixture: 1, verified: 2 };
  const checked = new Map<string, string | undefined>();
  function unresolved(key: string): string | undefined {
    if (checked.has(key)) return checked.get(key);
    if (visiting.has(key)) return `Dependency cycle at ${key}`;
    const entry = items.get(key);
    if (!entry) return `Missing dependency: ${key}`;
    visiting.add(key);
    let reason: string | undefined;
    for (const need of entry.item.needs ?? []) {
      reason = unresolved(need.id);
      if (reason) break;
    }
    visiting.delete(key);
    checked.set(key, reason);
    return reason;
  }
  return [...items.values()].map(entry => {
    const { item } = entry;
    const problem = unresolved(item.id);
    const unmet = item.needs?.find(need => {
      const prerequisite = items.get(need.id)?.item;
      return !prerequisite || unresolved(need.id) !== undefined ||
        !proof(prerequisite.state) || ranks[prerequisite.state] < ranks[need.proof];
    });
    const reason = problem ?? item.reason ?? (unmet && `Needs ${unmet.id} (${unmet.proof === "fixture" ? "fixture" : "installed"} proof)`);
    const state = problem ? "unknown" : item.state === "waiting" && !reason ? "ready" : item.state;
    return { ...entry, state, reason };
  });
}
