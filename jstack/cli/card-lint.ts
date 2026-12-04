import type { Card } from "../dashboard/core/cards/card.ts";

type Finding = { code: string; message: string };

/** An agent's unarchived proposal is a brief for a decision, not a place to leave notes for later. */
export function lintCard(card: Card, requiredChecks: number): Finding[] {
  if (card.status !== "idea" || card.archived || !card.agent) return [];
  const findings: Finding[] = [];
  const flag = (code: string, message: string) => findings.push({ code, message });
  const words = card.suggestions.findLast((s) => s.kind === "words" && s.state === "open")?.text ?? card.body;
  const hasSection = (name: string, startsWith = /\S/) => {
    const line = new RegExp(`^## ${name}[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*([^\\n]+)`, "im").exec(words)?.[1]?.trim();
    return !!line && !line.startsWith("#") && startsWith.test(line);
  };
  if (!words.split(/^## Slices\s*$/im, 1)[0]?.replace(/^Proposed priority:.*$/im, "").trim())
    flag("card-brief", "Write the problem, the outcome and its scope before the slices.");
  if (!hasSection("Slices", /^(?:[-*+]|\d+\.)\s+\S/))
    flag("card-slices", "Name at least one deliverable in ## Slices. Use --slice for each.");
  if (!card.priority && !/^Proposed priority:[ \t]+P[0-3]\b/m.test(words))
    flag("card-priority", "Propose P0–P3 in the card's words. Leave the actual priority for the chef.");
  if (!card.estimate || (card.estimate.by === card.agent && (!card.estimate.confidence || !card.estimate.why?.trim())))
    flag("card-estimate", "Give the estimate, confidence and comparison with --estimate, --confidence and --why.");
  if (card.kind === "bug" || card.kind === "security") {
    if (!hasSection("Issue")) flag("card-issue", "Describe the observed issue under ## Issue, with the environment or evidence.");
    if (!hasSection("Proposed fix")) flag("card-proposed-fix", "Say what to change or what must be reproduced first under ## Proposed fix.");
  }

  let count = 0, looks = 0;
  const seen = new Set<string>();
  const check = ({ id, text, how, command, why }: { id: string; text: string; how?: "command" | "look" | null; command?: string | null; why?: string }) => {
    const key = text.trim().toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) {
      flag("card-check-duplicate", `${id} repeats another check. Give it a distinct observable outcome.`);
      return;
    }
    seen.add(key);
    const cmd = command?.trim();
    if (how === "command" && cmd && !/^(?:true|:|exit 0)$/.test(cmd)) count++;
    else if (how === "look" && why?.trim()) {
      if (++looks === 1) count++;
      else flag("card-check-look", `${id} is a second look check. Use a command for all but one.`);
    } else flag("card-check-metric", `${id} needs a command that can fail on the wrong behaviour, or a reason it can only be checked by eye.`);
  };
  for (const item of card.acceptance) check(item);
  for (const item of card.suggestions) if (item.kind === "check" && item.state === "open") check(item);
  if (count < requiredChecks)
    flag("card-checks", `${count}/${requiredChecks} checks have a metric. Put the researched checks in the card with --check and --command (or one --look), not only in the description.`);
  return findings;
}
