/// <reference types="next/image-types/global" />

import Image from "next/image";
import { mascot, provider } from "@open-coding-tools/design/kit/agents.ts";
import chipolata from "@open-coding-tools/design/kit/chipolata.svg";
import type { Card } from "../../core/cards";

const providerMascots = { anthropic: mascot("claude"), openai: mascot("codex") };
const chipAvatar = <Image src={chipolata} alt="Chipolata" width={24} height={24} unoptimized />;

/** The face of whoever holds the card: Chipolata's badge, or the mascot of the model it runs. */
export function Mascot({ card }: { card: Card }) {
  const name = card.agent ?? "";
  if (/^chip(?:olata)?$/i.test(name)) return chipAvatar;
  const family = provider(card.agentModel ?? (/^(claude|codex)$/i.test(name) ? name : ""));
  return family === "other" ? null : <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: providerMascots[family] }} />;
}

/** Who holds the card, by name, after `prefix`, with the mascot of the model it runs. */
export function CardAssignee({ card, prefix = "" }: { card: Card; prefix?: string }) {
  if (!card.agent) return null;
  const name = card.agent;
  const tip = [name, card.agentRuntime, card.agentModel].filter(Boolean).join(" · ");
  return (
    <span className="board-who" data-tip={tip}>
      <Mascot card={card} />
      <span>{prefix}{name}</span>
    </span>
  );
}

/** A slice's cook on the card's face: the model's mascot and the slice it works, as the Board prototypes draw it. */
export function SliceCook({ card, slice }: { card: Card; slice: string }) {
  return <span className="board-who board-slice-cook"><Mascot card={card} /><span translate="no">{slice}</span></span>;
}
