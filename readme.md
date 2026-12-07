# Open Coding Tools

How I run coding agents like a Michelin kitchen.

This repo holds **jstack**, the abstract kitchen every one of my repos builds its kitchen from, and the documentation
site that explains it. The vocabulary is Lauren Tan's, from [pstack](https://github.com/cursor/plugins): the chef sets
the standard and tastes, an executive chef agent splits the order and checks plates, and cooks work one slice each at
their own station. A kitchen copies jstack, adds its own knives, map and dashboard modules, and sends back what it
sharpens, so every kitchen in the restaurant group gets better together.

## What's Inside

| Area                                   | What it holds                                                                                        |
|----------------------------------------|------------------------------------------------------------------------------------------------------|
| [`specifications/`](specifications/README.md) | The system architecture and component specifications. |
| [`docs/`](docs/)                       | The site: pstack, jstack (the source of truth for the interface), two example kitchens, a glossary. |
| [`packages/design/`](packages/design/) | `@open-coding-tools/design`: the three-scheme look, fonts, Pele diagrams and glossary, as a package. |
| [`jstack/`](jstack/)                   | The parts kitchens copy. Today: the guard hooks every kitchen keeps. More as the interface is built. |
| [`archive/`](archive/)                 | The deprecated planning and review skills (PRD, FD, code review, testing pyramid, and so on).       |

## Repo Structure

```text
open-coding-tools/
  specifications/         component responsibilities, boundaries and system architecture
  docs/
    index.md               start here
    pstack/                Lauren Tan's kitchen: overview, mental models, automatic mode, source notes
    jstack/                the interface: parts, executive chef and cooks, sous chef, diagrams, dashboard
    kitchens/              mstack and psstack, as abstract examples
    glossary/              every term, its kitchen word and synonyms (terms.md is the source)
    models/                TLA+ models; their statecharts are generated and checked
    eleventy.config.js     the site's sections; everything else comes from the design package
  packages/
    design/                @open-coding-tools/design: CSS, self-hosted fonts, scripts, Eleventy plugin
  jstack/
    hooks/                 PreToolUse guard hooks; each one runs the native tool-hooks built from hooks/go/
  archive/                 deprecated skills, each kept as its SKILL.md only
```

## Reading the Docs

```sh
bun run install:frozen  # at the repo root: the frozen Bun install of packages/* and docs
cd docs
bun run serve           # http://localhost:8080
bun run build:native    # builds the site checker that check runs
bun run check           # statecharts match their models, the site builds, links resolve, nothing loads from the internet
```

Every page's Markdown is published beside it for agents, and `/llms.txt` lists every page with its summary. The site
loads nothing from the internet and sends nothing anywhere.

## Why It Exists

AI coding tools generate fast and probabilistically. Volume without trust is a factory; volume with trust is a
kitchen. jstack exists to make trust structural: verification lanes run by cooks who did not cook the plate,
invariants as tests and Bend 2 laws, statecharts generated from checked models, and a sous chef who turns every
repeated mistake into a rule in the kitchen rather than a line in someone's memory. The broader frame, an agent as
`Model + Harness`, comes from Birgitta Böckeler's [*Harness
Engineering*](https://martinfowler.com/articles/harness-engineering.html).

## Interpretable Context

This repo is also influenced by the paper [*Interpretable Context Methodology: Folder Structure as Agentic
Architecture*](https://arxiv.org/abs/2603.16021) by Jake Van Clief and David McDermott.

The point is not to let tools abstract away the work so completely that we stop understanding what is happening. If all
of the reasoning, planning, and project knowledge lives inside one vendor's hidden workflow, the result is lock-in and
lost learning. I want the opposite: plain folders, readable markdown, and context that a human or agent can inspect
without needing a specific platform.

That is why these tools are stored as files instead of magic buttons. The structure is part of the architecture:

| Principle               | What it means here                                                                     |
|-------------------------|----------------------------------------------------------------------------------------|
| Transparent context     | Plans, reviews, prompts, and decisions are visible in the repo.                        |
| Portable workflows      | The artefacts can move between Cursor, Claude, GitHub, or whatever comes next.         |
| Human-readable defaults | Markdown beats hidden state because it can be read, reviewed, versioned, and improved. |
| Learning stays exposed  | The process shows how good work gets planned, reviewed, and verified.                  |
| Tools assist the craft  | Agents should accelerate the work, not replace understanding of the work.              |

## About Me

I'm [Benjamin Doyle](https://www.imjackofitall.com/), a software developer in Australia who likes progressing code,
ideas, and team culture. I keep my skills broad, enjoy working across different stacks, and care a lot about
collaboration, practical tooling, and building things people actually want to use.

For the most up-to-date bio, side projects, and personal links:

[![GitHub](https://img.shields.io/badge/GitHub-imjackofitall%2Fben--doyle-181717?logo=github&logoColor=white)](https://github.com/imjackofitall/ben-doyle)
[![Website](https://img.shields.io/badge/Website-imjackofitall.com-4A90E2?logo=googlechrome&logoColor=white)](https://www.imjackofitall.com/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-benjamin--doyle--aus-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/benjamin-doyle-aus/)

Outside code, I'm into 3D printing, music production, running, hiking, skydiving, and restoring a 1974 VW Kombi
campervan, [DZDaisy](https://www.imjackofitall.com/). That mix of digital tools and hands-on projects is a big part of
how I think about building: useful, practical, and a bit playful.

## Notes

This is a living repo. jstack is opinionated because the value is in having one repeatable default every kitchen
shares. When a kitchen sharpens a knife that a second kitchen needs, it moves into jstack.
