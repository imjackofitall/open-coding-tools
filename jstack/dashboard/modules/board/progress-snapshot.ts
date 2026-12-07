import { STATUSES, type Card, type Status } from "../../core/cards/card";
import type { Board } from "./index";
import { agentLine, asksOf, priorityOf, waitingOnYou } from "./face";
import { deferredMenuCardIds, menuNeedsApproval } from "./menu-lane";

export type ProgressCard = {
  id: string;
  title: string;
  status: Status;
  href: string;
  menus: string[];
  dependsOn: string[];
  detail: string | null;
};

type Problem = { file: string; why: string };
type Attention = { id: string; title: string; href: string; action: string };
export type BoardProgress = {
  at: number;
  problems: Problem[];
  factoryProgress?: Board["factoryProgress"];
} & ({
  status: "loading" | "unavailable";
} | {
  status: "available";
  counts: Record<Status, number>;
  inDevelopment: ProgressCard[];
  next: ProgressCard[];
  blocked: ProgressCard[];
  completed: ProgressCard[];
  needsExecutiveChef: Attention[];
});

const href = (id: string) => `#board/${encodeURIComponent(id)}`;
const urgency = (card: Card) => priorityOf(card)?.p ?? "P4";

export function boardProgress(board: Board): BoardProgress {
  const problems = [...board.menuProblems ?? [], ...(board.verificationProblem ? [board.verificationProblem] : [])];
  if (!board.ok) return { status: board.pending ? "loading" : "unavailable", at: board.at,
    problems: [...problems, { file: board.file, why: board.why }] };

  const menus = board.menus ?? [];
  const cards = new Map(board.cards.map(card => [card.id, card]));
  const declared = new Map<string, { menus: string[]; needs: Set<string> }>();
  for (const menu of menus) for (const item of menu.cards) {
    let record = declared.get(item.id);
    if (!record) declared.set(item.id, record = { menus: [], needs: new Set() });
    record.menus.push(menu.id);
    for (const need of item.dependsOn ?? []) record.needs.add(need);
  }
  const visiting = new Set<string>();
  const checked = new Map<string, string | null>();
  function unresolved(id: string): string | null {
    if (visiting.has(id)) return `Dependency cycle at ${id}`;
    if (checked.has(id)) return checked.get(id)!;
    visiting.add(id);
    let reason: string | null = null;
    for (const need of declared.get(id)?.needs ?? []) {
      const source = cards.get(need);
      reason = !source ? `Missing dependency ${need}` : unresolved(need);
      if (reason) break;
    }
    visiting.delete(id);
    checked.set(id, reason);
    return reason;
  }

  const counts = Object.fromEntries(STATUSES.map(status => [status, 0])) as Record<Status, number>;
  const inDevelopment: ProgressCard[] = [];
  const completed: ProgressCard[] = [];
  const blocked: ProgressCard[] = [];
  const ready: { row: ProgressCard; priority: string }[] = [];
  const deferred = deferredMenuCardIds(menus);
  for (const card of board.cards) {
    if (card.archived || card.status === "idea" && deferred.has(card.id)) continue;
    const membership = declared.get(card.id);
    const dependsOn = [...membership?.needs ?? []];
    const pending = dependsOn.filter(id => cards.get(id)?.status !== "done");
    const reason = unresolved(card.id) ?? (pending.length ? `Waiting for ${pending.join(", ")}` : null);
    const row = { id: card.id, title: card.title, status: card.status, href: href(card.id),
      menus: membership?.menus ?? [], dependsOn, detail: reason ?? agentLine(card) };
    counts[card.status]++;
    if (card.status === "done") completed.push(row);
    if (reason && card.status !== "done") blocked.push(row);
    if (card.status === "doing" || card.status === "review") inDevelopment.push(row);
    if (!reason && card.status === "ready") ready.push({ row, priority: urgency(card) });
  }
  ready.sort((a, b) => a.priority.localeCompare(b.priority));
  const needsExecutiveChef = [
    ...menus.filter(menuNeedsApproval).map(menu => ({ id: menu.id, title: menu.title, href: href(menu.id), action: "Approve implementation plan" })),
    ...waitingOnYou(board.cards.filter(card => card.status !== "idea" || !deferred.has(card.id)), board.verification)
      .map(card => ({ id: card.id, title: card.title, href: href(card.id), action: asksOf(card, board.verification).map(ask => ask.what).join(" · ") })),
  ];
  return { status: "available", at: board.at, counts, inDevelopment,
    factoryProgress: board.factoryProgress,
    next: board.menuProblems?.length ? [] : ready.map(entry => entry.row),
    blocked, completed, needsExecutiveChef, problems: [...problems, ...board.problems] };
}
