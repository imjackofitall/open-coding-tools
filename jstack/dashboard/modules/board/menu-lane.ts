import type { Card, Status } from "../../core/cards";
import type { WorkMenu } from "./work-items";

export function menuLane(menu: WorkMenu, cards: readonly Card[]): Status {
  if (!menu.described || !menu.implementation) return "idea";
  if (!menu.approved) return "review";
  let started = false;
  let done = 0;
  for (const item of menu.cards) {
    const card = cards.find((c) => c.id === item.id);
    if (!card) continue;
    if (card.status === "done") done++;
    if (card.status === "doing" || card.status === "review" || card.status === "done") started = true;
  }
  if (done > 0 && done === menu.cards.length) return "done";
  return started ? "doing" : "ready";
}

/** Only an Idea with one of these IDs is deferred inside an approved menu. */
export function deferredMenuCardIds(menus: readonly WorkMenu[]): Set<string> {
  const ids = new Set<string>();
  for (const menu of menus) if (menu.approved) for (const card of menu.cards) ids.add(card.id);
  return ids;
}
