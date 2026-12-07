---
title: The board
nav: The board
summary: See every card the kitchen is working on, what it was given to prove, and where it stands. Refine anything that's junk; nothing waits on your approval.
order: 2
---

The board is where you see what's being built from your specs, and refine it. Cards come from your specs, not from you: the executive chef writes them, and you never approve one.

It's the first screen of [the kitchen display](/jstack/dashboard/), with five lanes: "Ideas → Ready → Doing → Review → Done. No Shaping lane: refining happens on the Idea card itself." A strip across the top, Waiting on you, lists anything that needs you, or says that nothing does.

## A card's life

{% drawing "drawings/jstack/card-life.svg" %}

When your spec changes and you've approved its outcome and checkout grant, the executive chef writes a card into Ideas for each piece of missing work: why and what, its slices, a priority, a size, and the checks it chose. Each check carries a metric the agent sets: the command that proves it, or "the chef looks" only when no command can. You're never asked how a check should be checked.

You see what was chosen and refine it. Cut a check that's junk, reword one, or leave a note, the same way you'd cut a spec down. Refining isn't an approval, and work never waits for it. When the agent replaces its suggestions, the old ones close as replaced, so there's nothing left for you to reject.

A card moves to Ready by itself once your outcome approval and grant still hold and its checks come from the project's check list. An agent takes it into Doing with its name on it. One card holds the whole piece of work, its slices and commits inside, never a card per slice. The cook claims each check with evidence and the card moves to Review. A claim is the cook's report, not a verdict.

You never size work. The size is the agent's estimate: a range in per cent of your weekly limit, a confidence from 1 to 5, and its reason, logged against what the work took. "I don't want to be consulted over bullshit." Priority runs P0 to P3. The executive chef sets both, and you can change either.

To record a bug or a security issue the spec didn't cover, choose **Bug** or **Security** under **New card**. Add screenshot URLs if they help. Both use the same lanes and checks as other cards.

Every change to a card is its own commit, `card: <ID> <what>`, with a proof git's commit gate checks. A change only you may make also carries your key's signature, so no agent can pass one off as yours: [the interface reference, section 4](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md#4-gates-every-kitchen-keeps), on GitHub.

The executive chef edits the board too: merge, split, archive, reword, set a priority or size, and move cards between lanes. Each change is signed as the executive chef, never as you, and shows in the board's **History**, newest first, with who and when. Each has **Undo**, which puts the cards back as they were. The top bar counts the changes since you last looked.

## What counts as verified

The executive chef designs each check around something the user can observe. A useful check names its input, expected result and any tolerance. Run it from a clean checkout and show it fails on a known wrong result, not just when a fixture is missing. A look check is for a judgement no command can make, not a substitute for a failed or missing command.

After the last slice lands, a reviewing cook runs `jstack card verify <id> --agent <name> --at <commit>` against the exact landed commit. The command records each passing verdict. Failures stay unverified, with the reason in the card's log. Only a look check waits for you, on the Verify page. Once every check has a verified pass, the executive chef moves the card to Done. A successful landing, a cook's claim and a passing verdict are three different things.

## Where cards live

A card is one file, `.plans/<area>/cards/<ID>.md`, so you can read it like anything else, and its history is git's. An area groups cards, such as one part of your app. On the board's page every write acts as you: refine a card's words or checks, or pass or fail a look check on the Verify page. Agents never write through the page.

## The card verbs

Agents and the executive chef work the board with `jstack card` instead, and [the card verbs reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md#the-card-verbs), on GitHub, lists each one. A verb the rules refuse says why and changes nothing.
