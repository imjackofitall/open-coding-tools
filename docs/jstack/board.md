---
title: The board
nav: The board
summary: The board is where you say what gets built and sign it off. Each piece of work is one card in one of five lanes. Agents propose and report; only you move a card to Ready or Done.
order: 0.3
---

The board is where you say what you want built, and where you sign it off. Each piece of work is one card: a short Markdown file with your words and the checks that say it's done. The headline: agents propose and report, and you decide. Only you move a card to Ready, which makes it an order, and to Done.

It's the first screen of [the kitchen display](/jstack/dashboard/), and every card sits in one of five lanes. In your words: "Ideas → Ready → Doing → Review → Done. No Shaping lane: refining happens on the Idea card itself." A strip above them, Waiting on you, lists each card that needs you, or says in words that nothing does.

## A card's life

{% drawing "drawings/jstack/card-life.svg" %}

1. **Ideas.** The executive chef proposes a card: a title, why and what, its slices, a priority it suggests and the checks it suggests, all in the card's words. For an idea proposed without checks, `card suggest <id> --check` adds them; you accept or reject each, and one you accept becomes an acceptance item. You can add an idea yourself too. On it, in your words, "the chef can refine, edit, adjust and leave notes, or approve it". Once you approve it, its words are yours.
2. **Ready.** You write its acceptance items: the checks that say it's done, each a command to run or something you look at. You set its priority: "each card carries P0 to P3; the board sorts by it", P0 first. Then you move it to Ready. The board refuses a card with no acceptance item. A Ready card is an order for the executive chef, who splits it into slices: [How work moves](/jstack/executive-chef/).
3. **Doing.** An agent takes the card, and it moves to Doing with that agent's name on it. One card holds the whole piece of work, with its slices and their commits inside it: never a card per slice.
4. **Review.** The agent on the card claims each acceptance item, pass or fail, with its evidence: a path, a commit or a link. Then it hands the card back to you. You pass or fail each claim yourself.
5. **Done.** You move it to Done once you've passed every item. The board refuses before that.

The executive chef lands verified slices on the local main; pushing, releasing and marking a card Done are yours.

At any point an agent may suggest a change to a card, and you accept or reject it. Agents add lines to a card's log as they work. When a kitchen starts using cards partway through an order, work already running goes in the lane it's really in: Doing work goes in Doing, never back in Ideas.

Every change to a card is its own commit, `card: <ID> <what>`, with a proof that git's commit gate checks. A change only you may make also carries your owner key's signature, so an agent can't make it look like yours. How the proof and the key work: [the interface, section 4](/jstack/interface/#4-gates-every-kitchen-keeps).

## Where cards live

A card is one file, `.plans/<area>/cards/<ID>.md`, so you can read and edit it like any other file in your repo, and its history is git's. An area groups cards, such as one part of your app.

You change cards on the board: drag a card to another lane, add an idea, edit its words, add a check, set its size, answer a suggestion, and pass or fail a claim on the Verify page. Every write from the page acts as you. Agents never write through the page: they use the card verbs below.

## The card verbs

Agents work the board through `node kitchen/cli/jstack.ts card`, which every kitchen gets from jstack. The verbs read and write through the display's card library, so they need its dependencies: `npm --prefix dashboard install`. A verb the rules refuse says why and changes nothing.

| Verb | Does |
|---|---|
| `list` | every card by area, or with `--ready` only the cards you marked Ready |
| `show` | one card: your words, its acceptance items, claims, suggestions and log |
| `propose` | proposes a new card in Ideas, with the agent's name, its slices and a suggested priority in its words |
| `take` | takes a Ready card and moves it to Doing, with the agent's name on it |
| `claim` | says an acceptance item passes or fails, and points at the proof |
| `suggest` | proposes a change for you to accept or reject; with `--check`, adds suggested checks to an idea card |
| `review` | hands a Doing card back to you, in Review |
| `log` | adds one line to the card's log |

A claim, in full:

```sh
node kitchen/cli/jstack.ts card claim <card> <item> --result pass --evidence <path, commit or link> --note "<one line>"
```

Each verb's `--help` gives its full form.
