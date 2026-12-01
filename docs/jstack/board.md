---
title: The board
nav: The board
summary: The board is where you approve what gets built and sign it off. Each piece of work is one card in one of five lanes. Agents propose cards with their checks and size, and report; only you approve a card into Ready and move it to Done.
order: 2
---

The board is where you say yes to what gets built, and where you sign it off. Agents propose and report. You decide. Only you approve a card into Ready, which makes it an order, and only you move it to Done.

It's the first screen of [the kitchen display](/jstack/dashboard/). In your words: "Ideas → Ready → Doing → Review → Done. No Shaping lane: refining happens on the Idea card itself." A strip across the top, Waiting on you, lists each card that needs you, or says in words that nothing does.

## A card's life

{% drawing "drawings/jstack/card-life.svg" %}

A card starts in Ideas, proposed by the executive chef: a title, why and what, its slices, a priority, a size, and five checks it researched. Each check carries its metric, the command that proves it, or "the chef looks" only when no command can. In your words: "You set the metric, I approve the metric." You approve, reject or edit each check in place, and nobody asks you how a check should be checked. On the card you "can refine, edit, adjust and leave notes, or approve it". You can add an idea yourself too. When the agent replaces its suggested checks, the old open ones close as replaced, so you're never left rejecting them.

Approving the card moves it to Ready, and the card says so. It needs at least one accepted check, and each accepted check becomes one of its acceptance items. From then on its words are yours. Priority runs P0 to P3 and the board sorts by it, P0 first. The executive chef may suggest one. You set it.

An agent takes the Ready card into Doing with its name on it. One card holds the whole piece of work, its slices and their commits inside it, never a card per slice. When the work's done, the agent claims each acceptance item, pass or fail, with evidence: a path, a commit or a link. Then it hands the card back to you in Review. You pass or fail each claim, and move the card to Done once every item has passed. The board refuses before that.

You never size work. The size is the agent's estimate: a range in per cent of your weekly limit, a confidence from 1 to 5, and its reason, logged against what the work really took. As you put it: "I don't want to be consulted over bullshit." And: "You set size, I can change it."

An agent can suggest new words for a card at any point, its body or a slice. Accept them and they replace the old words, and they're yours. Agents log a line on the card as they work. A kitchen that starts using cards partway through an order puts running work in the lane it's really in: Doing stays Doing.

Every change to a card is its own commit, `card: <ID> <what>`, with a proof git's commit gate checks. A change only you may make carries your owner key's signature too, so an agent can't pass it off as yours: [the interface, section 4](/jstack/interface/#4-gates-every-kitchen-keeps).

## Where cards live

A card is one file, `.plans/<area>/cards/<ID>.md`, so you can read and edit it like anything else in your repo, and its history is git's. An area groups cards, such as one part of your app.

You work the board on its page: drag a card, add an idea, edit words, approve, reject or edit a check, change size or priority, answer a suggestion, and pass or fail a claim on the Verify page. Every write from the page acts as you. Agents never write through the page.

## The card verbs

Agents use `jstack card` instead: `list`, `show`, `propose`, `take`, `claim`, `suggest`, `review` and `log`. They read and write through the display's card library, so they need its packages (`npm --prefix dashboard install`). A verb the rules refuse says why and changes nothing. Each verb's `--help` gives its full form.
