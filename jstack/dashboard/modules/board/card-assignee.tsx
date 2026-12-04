/// <reference types="next/image-types/global" />

import Image from "next/image";
import { mascot, provider } from "@open-coding-tools/design/kit/agents.ts";
import chipolata from "@open-coding-tools/design/kit/chipolata.svg";
import type { Card } from "../../core/cards";

const providerMascots = { anthropic: mascot("claude"), openai: mascot("codex") };
const chipAvatar = <Image src={chipolata} alt="Chipolata" width={24} height={24} unoptimized />;

export function CardAssignee({ card, prefix = "" }: { card: Card; prefix?: string }) {
  if (!card.agent) return null;
  const name = card.agent;
  const recorded = card.agentModel;
  const family = provider(recorded ?? (/^(claude|codex)$/i.test(name) ? name : ""));
  const role = /^(?:chef|exec(?:utive)?[- ]chef)$/i.test(name) ? "Chef" : "Cook";
  const chip = /^chip(?:olata)?$/i.test(name);
  const tip = [name, card.agentRuntime, recorded].filter(Boolean).join(" · ");
  const icon = family === "other" ? null : providerMascots[family];
  return (
    <span className="board-who" data-tip={tip}>
      {chip ? chipAvatar : icon && <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }} />}
      <span>{prefix ? `${prefix}${name}` : role}</span>
    </span>
  );
}
