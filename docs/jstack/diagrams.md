---
title: Drawing a page
nav: Drawing a page
summary: Every picture in these docs and in a kitchen's plans comes from one library. Write the data in a fenced block and the library draws it in the Sketchbook style, laid out for you. A new kind of picture is added to the library, never drawn by hand in a page.
order: 8
dog: sitting
---

Pages are Markdown. A picture is a fenced block whose name says what kind it is. The design package's component library draws it at build time, in whichever colour scheme the reader picks. `jstack doc show <file.md>` renders a plan or review the same way and puts it on your canvas. `jstack doc check` refuses a page that draws with raw `<svg>`, so every picture stays in the library. The build refuses a legend under a diagram, such as "Each band is a lane", so each diagram's labels have to say what each part means.

| Block | Draws | Use it for |
|---|---|---|
| `mermaid` with `sequenceDiagram` | A UML sequence diagram | Who asks whom, in order, and what comes back |
| `mermaid` with `C4Container` | A container view (C4 model) | What a system holds, what sits outside it, and who calls what |
| `mermaid` with `flowchart` | A flowchart | Steps and choices |
| `layers` | Defence in depth (Swiss cheese model) | Which layer stops each way in |
| `sequence` | A UML sequence diagram whose participants are the cast's people and things | Who asks whom, when each party should be told apart at a glance |
| `agent` | An agent's badge: its provider's mascot, its model, its effort | Who wrote or reviewed something |
| `doc-meta` | A document's header: status, date, author, and every field under Details | The top of a plan or review |
| `{% raw %}{% drawing "file.svg" %}{% endraw %}` | A drawing kept as its own file | Characters and scenes no data can describe |

Pele draws the `mermaid` blocks, so any diagram it knows works: state, swimlane, timeline, kanban, architecture and more.

## A sequence

```text
sequenceDiagram
  accTitle: A sealed chef's tries
  accDescr: The chef asks the sealed launcher to write a script and is told no such tool exists. It starts a card, and jstack builds the brief from the card. If the chef was started another way, it leaves a script in .scratch.
  participant C as Chef
  participant L as Sealed launcher
  participant J as jstack
  C->>L: write a script
  L-->>C: no such tool
  C->>J: start a card
  J->>J: brief built from the card
  alt chef started another way
    C->>J: leaves a script in .scratch
  end
```

```mermaid
sequenceDiagram
  accTitle: A sealed chef's tries
  accDescr: The chef asks the sealed launcher to write a script and is told no such tool exists. It starts a card, and jstack builds the brief from the card. If the chef was started another way, it leaves a script in .scratch.
  participant C as Chef
  participant L as Sealed launcher
  participant J as jstack
  C->>L: write a script
  L-->>C: no such tool
  C->>J: start a card
  J->>J: brief built from the card
  alt chef started another way
    C->>J: leaves a script in .scratch
  end
```

## A container view

```text
C4Container
  title What the sealed chef can reach
  accTitle: What the sealed chef can reach
  accDescr: Ben starts the executive chef, which runs in a sealed session and calls jstack.
  Person(ben, "Ben", "decides what and why")
  System_Boundary(session, "Sealed session") {
    Container(chef, "Executive chef", "omp", "reads anything, acts through one tool")
  }
  System(jstack, "jstack", "cards, stations, landing")
  Rel(ben, chef, "starts")
  Rel(chef, jstack, "calls")
```

```mermaid
C4Container
  title What the sealed chef can reach
  accTitle: What the sealed chef can reach
  accDescr: Ben starts the executive chef, which runs in a sealed session and calls jstack.
  Person(ben, "Ben", "decides what and why")
  System_Boundary(session, "Sealed session") {
    Container(chef, "Executive chef", "omp", "reads anything, acts through one tool")
  }
  System(jstack, "jstack", "cards, stations, landing")
  Rel(ben, chef, "starts")
  Rel(chef, jstack, "calls")
```

## Layers

Each try names the layer that stops it, counting from 1. Set `caught: true` when the layer notices rather than blocks. The library places every label clear of every line.

```text
title: Two layers, each stopping a different way in
layers: [Sealed launcher, Scratch audit]
tries:
  - { label: chef writes a script, stop: 1, note: no tool to do it }
  - { label: chef asks an agent to write it, stop: 1, note: briefs come from the card }
  - { label: chef started another way, stop: 2, caught: true, note: "caught: a fault, red on the health tab" }
```

```layers
title: Two layers, each stopping a different way in
layers: [Sealed launcher, Scratch audit]
tries:
  - { label: chef writes a script, stop: 1, note: no tool to do it }
  - { label: chef asks an agent to write it, stop: 1, note: briefs come from the card }
  - { label: chef started another way, stop: 2, caught: true, note: "caught: a fault, red on the health tab" }
```

## An agent

The mascot says who makes the model: Claude's creature for Anthropic, Codex's robot for OpenAI, a plain face for anyone else. So the name leaves out the brand word: `claude-opus-5-5` reads Opus 5.5 and `gpt-5.6-sol` reads 5.6 Sol. Effort is `minimal`, `low`, `medium`, `high`, `xhigh` or `max`.

```text
{ by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }
```

```agent
{ by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }
```

```agent
{ by: Independent reviewer, model: openai-codex/gpt-5.6-sol, effort: xhigh }
```

## A document's header

A plan or review keeps these fields in its front matter, and `jstack doc` puts the header at its top: one quiet line, and Details opening the full list. `author` and `reviewer` take an agent. Set `enforced: false` while a rule is only a plan.

```text
status: Plan
enforced: false
for: Ben
author: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }
revised: 2026-12-02
reviewer: { by: Independent reviewer, model: openai-codex/gpt-5.6-sol, effort: xhigh }
```

```doc-meta
status: Plan
enforced: false
for: Ben
author: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }
revised: 2026-12-02
reviewer: { by: Independent reviewer, model: openai-codex/gpt-5.6-sol, effort: xhigh }
```

## A heading's swipe

Sketchbook colours a heading with its highlighter: a lemon swipe behind the one word the heading turns on. Write `==word==` in a heading, and `swipe: <word>` in the front matter for the title. One word, two at most, never a phrase. `jstack doc check` refuses a heading without one in any document with an `author`.

A heading about something drawn in a colour takes that colour: `==mint:word==`, from rose, apricot, lemon, mint, sky and lilac. A layers drawing fills its layers mint, sky, lilac and apricot in order, so "Layer 2" takes sky. Colour is never the only sign: the heading's words still say what it is.

```text
### Layer 1: the sealed ==mint:launcher==
```

## A table's verdict

A table of things that are fine gets a green header row, and a table of things that aren't gets a red one. Wrap the table in `<div class="tone-good">` or `<div class="tone-bad">`, with a blank line inside each end so the table stays Markdown. The header's own words still say which it is.

```text
<div class="tone-bad">

| Not fine to propose | Do this instead |
|---|---|
| A one-off for a single card | Do it by hand and note it in the card's log |

</div>
```

## A sequence with characters

Where a plain `mermaid` sequence draws every participant as the same box, a `sequence` block draws each as a look from the cast: `executive-chef`, `chef` and `cook` for people; `session`, `audit`, `screen`, `board` and `mac` for things. Steps sit in bands, each filled in the colour of the layer that handles it, and are numbered. An arrow's colour says what happened to it: `refused: true` draws it red, ending in a cross; `reply: true` draws it grey and dotted; a request that goes through stays ink. Every label sits beside the lifeline it leaves from, so no line runs under any text.

```text
title: The chef writes a script
cast:
  - { id: C, name: Executive chef, look: executive-chef }
  - { id: S, name: Sealed session, look: session }
bands:
  - title: "The sealed launcher stops it"
    layer: 1
    steps:
      - { from: C, to: S, say: write x.ts, refused: true }
      - { from: S, to: C, say: no such tool, reply: true }
```

```sequence
title: The chef writes a script
cast:
  - { id: C, name: Executive chef, look: executive-chef }
  - { id: S, name: Sealed session, look: session }
bands:
  - title: "The sealed launcher stops it"
    layer: 1
    steps:
      - { from: C, to: S, say: write x.ts, refused: true }
      - { from: S, to: C, say: no such tool, reply: true }
```

## A drawing

Pictures of people, places and things live as their own files in `docs/drawings/`, each with a `<title>` and a `<desc>`. A page shows one with the `drawing` shortcode. The executive chef's loop, from [How work moves](/jstack/executive-chef/):

{% drawing "drawings/jstack/chef-loop.svg" %}

## Writing a page

Every page follows the same rules, whether it's on this site or on your canvas through `jstack doc`.

<div class="tone-good">

| A page does this | Example |
|---|---|
| Says what's true today, and marks what's true only after a change | "Today the chef runs `jstack integrate`. After this, passing work will land automatically." |
| Names what does each thing | "The launcher removes bash." Never "once sealed". |
| Explains each technical word it uses | "Your Mac refuses the save, like a locked USB stick." |
| Draws each part as what it is | A sequence with the cast's characters, not five identical boxes |
| Uses colour only where it means something | A red arrow for a refused request |
| Takes every picture from the component library | A `layers` or `sequence` block |
| Puts paired facts in a table | Each thing left out, next to why |

</div>

<div class="tone-bad">

| A page never has | Instead |
|---|---|
| A developer appendix | Put each fact in the section it belongs to |
| Links to cards | Name what the work does |
| Links to old reviews | Say what changed in the header's history |
| A legend under a diagram | Label the diagram's parts |
| Words like "plainly" or "simply" | Cut them |

</div>

## Adding a kind

A new kind of picture goes into the library first: a function in `packages/design/kit/` that draws it from data, an entry in the `components` table in `packages/design/eleventy/index.js`, a test that its labels stay clear of its lines, and a section on this page. Then any page can use it.
