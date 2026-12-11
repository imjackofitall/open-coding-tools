---
title: Specifications
summary: What each part of Open Coding Tools does, and how to change its specification.
swipe: Specifications
type: overview
order: 0
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

Start with the [architecture](architecture/README.md), which shows how the parts work together.

Every thing has one name. The [glossary](glossary/README.md) lists them.

## The ==parts==

| Part | What it does |
|---|---|
| [Architecture](architecture/README.md) | Shows how the parts work together. |
| [Lifecycle](lifecycle/README.md) | How work moves from an approved spec to an outcome its users love, and which Chip owns each step. |
| [Play Pen](play-pen/README.md) | The macOS app for directing coding agents across projects. |
| [Chipwarden](chipwarden/README.md) | Keeps every kitchen on plan and shares the machine's cooks between kitchens. |
| [Chiperus](chiperus/README.md) | Plans one project's work and hands each slice to a cook. |
| [Chipolata](chipolata/README.md) | A cook. Runs one coding session on one slice. |
| [Detective Chip](detective-chip/README.md) | Investigates finished work and files what it finds as Ideas. |
| [jstack](jstack/README.md) | Keeps the kitchen's rules and records: cards, station leases, checks and landing. |
| [Prep](prep/README.md) | Sets up a repository as a kitchen. |
| [Kitchen display](dashboard/README.md) | Shows kitchen state and runs kitchen commands in a browser. |
| [Craft](craft/README.md) | How changes are chosen, built, checked and documented. |
| [Skills](skills/README.md) | Reusable instruction bundles loaded on demand by coding sessions, rendered live from each `SKILL.md`. |
| [Sketchbook](sketchbook/README.md) | The shared design system and drawings. |
| [Documentation site](documentation/README.md) | The published guides. |

## ==Change== a specification

Each part has a folder. Its `README.md` says what the part owns and links to every other page in the folder. Add a page to the folder when one contract needs more room than the README gives it.

Keep drawings and prototypes in the folder of the page that uses them. Link with relative Markdown links, such as `[station leases](jstack/architecture.md#station-leases)`. Link to existing commands, tests and guides instead of copying them.

Use a `prototype` block for an HTML design at its real window sizes. Use a `terminal` block for a terminal pane. Give it a title and named `sizes`, each with `cols`, `rows` and `src`, the screen file beside the page. A screen file holds terminal text, colours, attributes and links. A pane with Chip also records her state and the bounds of her slot.

Draw a proposed pane with the design kit. Capture a shipped pane from the real product in a private terminal. Once the chef approves a design, change its approved screen files only with the chef's approval. Each approved requirement names its lock test. The test runs the real product with the prototype's fixture at every named size and compares the cells and any recorded Chip state and slot. Keep the requirement `planned` until the product passes that lock.

## Front ==matter==

Every page starts with these fields:

| Field | What it holds |
|---|---|
| `title`, `summary` | The page heading and the line under it. |
| `swipe` | The word in the title that gets the highlighter. |
| `type` | `overview`, `contract`, `guide` or `screens`. |
| `status` | `shipped`, `partial`, `specified` or `proposed`. |
| `availability` | One sentence on what exists today. |
| `order` | Where the page sits among the pages beside it. Lower numbers come first. |
| `related` | Relative links to the pages it relies on. |
| `updated`, `author` | The date of the last edit, and the agent who made it. |

## ==Build== the site

```sh
bun jstack/cli/jstack.ts doc check specifications
bun specifications/render.ts
```

The first command checks every page. The second writes `index.html`, and stops if a link points at a page or heading that does not exist.
