import { BadgeCheck } from "lucide-react";
import { lazy } from "react";
import { type Card, cardsCommand, type Item, readDeck } from "../../core/cards";
import { verificationSource, type VerificationRun } from "../../core/cards/verification";
import { defineModule } from "../../core/contract";
import { factoryProgress, factorySource } from "../board/factory-progress";

type Check = Pick<Item, "id" | "text" | "how" | "command" | "why" | "claim" | "verified"> & {
  automatic?: { state: VerificationRun["checks"][string]["state"]; detail?: string };
};

export type CardVerification = Pick<Card, "id" | "title" | "area" | "status"> & {
  state: "verified" | "failed" | "running" | "queued" | "unverified";
  passed: number;
  checks: Check[];
  run?: Pick<VerificationRun, "commit" | "landed">;
};

type Problem = { file: string; why: string };
type Managed = { state: string; reason?: string; evidence?: string };
export type Verify =
  | { ok: false; pending: boolean; file: string; why: string }
  | { ok: true; cards: CardVerification[]; problems: Problem[]; managed?: { review?: Managed; endToEnd?: Managed } };

export function cardVerifications(cards: readonly Card[], runs?: Record<string, VerificationRun>): CardVerification[] {
  const results: CardVerification[] = [];
  for (const c of [...cards].sort((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id))) {
    if (c.archived) continue;
    const run = runs?.[c.id]?.card === c.id ? runs[c.id] : undefined;
    if (c.status !== "done" && c.status !== "review" && !run && !c.acceptance.some(i => i.claim || i.verified)) continue;
    let passed = 0, failed = false, running = false, queued = false, matched = false;
    const checks = c.acceptance.map(i => {
      const candidate = run?.checks[i.id];
      const automatic = i.how === "command" && candidate?.command === i.command ? candidate : undefined;
      matched ||= !!automatic;
      if (i.verified?.result === "pass") passed++;
      else if (i.verified?.result === "fail" || automatic?.state === "failed") failed = true;
      else if (automatic?.state === "running") running = true;
      else if (automatic?.state === "queued") queued = true;
      return { ...i, automatic };
    });
    const state = checks.length && passed === checks.length ? "verified"
      : failed ? "failed" : running ? "running" : queued ? "queued" : "unverified";
    results.push({ id: c.id, title: c.title, area: c.area, status: c.status, checks, passed, state,
      run: matched && run ? { commit: run.commit, landed: run.landed } : undefined });
  }
  return results;
}

export default function verify({ dir = ".plans" }: { dir?: string } = {}) {
  const commands = { cards: cardsCommand(dir) };
  const module = defineModule({
    id: "verify",
    title: "Verify",
    icon: BadgeCheck,
    summary: "What the verification crew proved, what is still unverified, and the evidence behind each result.",
    sources: { cards: { kind: "command" as const, name: "cards" }, verification: verificationSource, factory: factorySource },
    tick: 5_000,
    derive: typeof window === "undefined" ? (s): Verify => {
      const deck = readDeck(s.cards, dir);
      if (!deck.ok) return deck;
      const snapshot = factoryProgress(s.factory);
      const problems = [...deck.problems];
      if (!s.verification.ok && s.verification.why !== "missing") problems.push(s.verification);
      if (snapshot && !snapshot.ok) problems.push(snapshot);
      return { ok: true, cards: cardVerifications(deck.cards, s.verification.ok ? s.verification.value : undefined), problems,
        managed: snapshot?.ok ? { review: snapshot.value.items.find(i => i.id === "review"), endToEnd: snapshot.value.items.find(i => i.id === "proof") } : undefined };
    } : () => { throw new Error("verify: a derive ran in the browser"); },
    tile: s => {
      if (!s.ok) return { label: "Verification", value: s.pending ? "…" : "unavailable", tone: s.pending ? "run" : "bad" };
      if (s.problems.length) return { label: "Verification records unavailable", value: s.problems.length, tone: "bad" };
      const completed = s.cards.filter(card => card.status === "done");
      const passed = completed.filter(card => card.state === "verified").length;
      return { label: "Completed cards verified", value: `${passed} of ${completed.length}`, tone: passed === completed.length ? "ok" : "run" };
    },
    text: s => s.ok ? [
      ...s.problems.map(p => ["missing", p.file, p.why]),
      ...s.cards.map(card => [card.state, card.id, card.title, `${card.passed} of ${card.checks.length}`, card.run?.commit ?? ""]),
    ] : [[s.pending ? "reading" : "missing", s.file, s.why]],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
