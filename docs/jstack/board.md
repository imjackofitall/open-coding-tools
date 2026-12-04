---
title: The board
nav: The board
summary: Approve ideas, decide when cards are ready and sign off the work. Executive chef changes appear in History with Undo.
order: 2
---

The board is where you say yes to what gets built, and where you sign it off. Agents propose and report. You decide.

It's the first screen of [the kitchen display](/jstack/dashboard/), and the lanes are as I set them: "Ideas → Ready → Doing → Review → Done. No Shaping lane: refining happens on the Idea card itself." A strip across the top, Waiting on you, lists each card that needs you, or says that nothing does.

## A card's life

{% drawing "drawings/jstack/card-life.svg" %}

The executive chef proposes a card into Ideas: why and what, its slices, a priority, a size, and five checks it researched. Each check carries a metric the agent sets: the command that proves it, or "the chef looks" only when no command can. You're never asked how a check should be checked. As I told the agents: "You set the metric, I approve the metric." You approve, reject or edit each check in place, and you "can refine, edit, adjust and leave notes, or approve it". When the agent replaces its suggestions, the old ones close as replaced, so you're never left rejecting them.

**Approve idea** records the decision without moving the card or accepting checks. **Move to Ready** is separate and requires at least one accepted check. Executive chef changes appear in History with Undo. Priority runs P0 to P3; the executive chef can suggest it, and you set it.

Choose **Bug** or **Security** under **New card** to record an issue and proposed fix. Add screenshot URLs if they help. Both types use the same lanes and checks as other cards.

An agent takes the card into Doing with its name on it. One card holds the whole piece of work, its slices and commits inside, never a card per slice. The cook claims each acceptance item with evidence and hands the card back in Review. A claim is the cook's report, not a verdict.

You never size work. The size is the agent's estimate: a range in per cent of your weekly limit, a confidence from 1 to 5, and its reason, logged against what the work really took. "I don't want to be consulted over bullshit." And, to the agents: "You set size, I can change it."

An agent can suggest new words for a card's body or a slice at any point. Accept them and they replace the old words, and they're yours.

Every change to a card is its own commit, `card: <ID> <what>`, with a proof git's commit gate checks. A change only you may make also carries your owner key's signature, so no agent can pass one off as yours: [the interface reference, section 4](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md#4-gates-every-kitchen-keeps), on GitHub.

The executive chef can edit the board for you too: merge, split, archive, reword, set a priority or size, decide a suggestion, and move cards between lanes. As you put it: "I hate that only the chef can edit the board, how about exec chefs can, I just get a history of things they have done?" Each of those changes is signed as the executive chef, never as you, and shows in the board's **History**, newest first, with who and when. Each has **Undo**, which puts the cards back as they were. The top bar counts the changes since you last looked.

## What counts as verified

The executive chef designs each check around something the user can observe. A useful check names its input, expected result and any tolerance. Run it from a clean checkout and show it fails on a known wrong result, not just when a fixture is missing. A look check is for a judgement no command can make, not a substitute for a failed or missing command.

After the last slice lands, an independent verifier runs `jstack card verify <id> --agent <name> --at <commit>` against the exact landed commit covered by independent review or a taster's pass. The command records each passing verdict. Failures stay unverified, with the reason in the card's log. Only a look check waits for your verdict on Verify. Once every item has a verified pass, the executive chef can move the card to Done. A successful landing, a cook's claim and a passing verdict are three different things.

## Where cards live

A card is one file, `.plans/<area>/cards/<ID>.md`, so you can read and edit it like anything else, and its history is git's. An area groups cards, such as one part of your app. You work the board on its page, where every write acts as you: drag a card to another lane, add an idea yourself, or pass or fail a claim on the Verify page. Agents never write through the page.

## The card verbs

Agents and the executive chef work the board with `jstack card` instead, and [the card verbs reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md#the-card-verbs), on GitHub, lists each one. A verb the rules refuse says why and changes nothing.
