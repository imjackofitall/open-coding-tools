---
title: "Decision: Bend 2 is the one formal tool"
nav: "Decision: formal tool"
summary: jstack proves the pure decision rules behind its requirements with Bend 2 laws, and uses no other formal tool. TLA+ and Quint lost because their checkers need Java. This page says why, how Bend installs on a clean Mac, who reads a law, and what happened to the statecharts.
order: 11
---

## The decision

Bend 2 is jstack's one formal tool. When a requirement rests on a pure decision rule, such as which board lane an agent may move a card to, the rule is a Bend 2 law with a proof, and the requirement links it with a `Proved:` line. Nothing else in a kitchen models or checks state. The chef chose Bend, as a spike in makersketch had on 29 November 2026. makersketch is an iPad CAD app whose repo is the [mstack](/kitchens/) kitchen; the spike was a short trial of Bend on that app's real rules.

## Why TLA+ and Quint lost

| Tool | What it checks | Why not |
|---|---|---|
| TLA+ with TLC | every reachable state of a model | TLC runs on Java. jstack's code runs on Node and nothing else, and Java isn't on the chef's Macs. The statechart lane this site used to have needed mise to install Java and TLC before it could run, so it never ran on a clean Mac. |
| Quint | the same models, in a typed syntax, from npm | Quint runs on Node, but `quint verify` uses Apalache, which also runs on Java. Without it Quint only simulates: random runs that sample states. That's a test, and kitchens already have tests. |
| Bend 2 | a law, for every input | One binary with no Java and no Node. A proof covers every case, not a sample. |

makersketch's spike proved four of the app's invariants, the rules its requirements name by ID (ASKPART-1, FIN-3, BOUNDSFOLD-1, ANGLE-1). With FIN-3's count check reversed, or the bounds fold started at 0, the proof failed at the step that broke. All four check in under half a second.

## What it costs

- Bend is young. 2.0 shipped on 17 September 2026. Its default checker is unverified, the translation into its kernel is unproved, and its README says the compiler is 99% AI-written and unaudited.
- A law proves the model, not the code. The requirement's `Relied on` test runs the law's cases through the real code, so the model and the code can't drift unseen. A law with no such test proves nothing about the app.
- Bend has no 64-bit float. A rule over doubles is proved in whole units, or not at all.
- A proof follows the code's shape. A harmless refactor of the code can mean a new model and a new proof.

If a proof that `--verdict` accepted turns out wrong, or keeping proofs in step costs more than they catch, the kitchen drops the law and keeps the test, which runs the real code.

## How it installs

The chef installs it once per Mac, because it pipes a script into a shell. A cook never installs anything.

```sh
curl -fsSL https://bend-lang.com/install.sh | sh
```

The script downloads the release for the Mac's CPU, checks its SHA-256, and puts `bend` in `~/.bend/bin/`. It needs no sudo and installs nothing else. Add `~/.bend/bin` to `PATH`. `bend version` prints `bend 2.0.40` on the chef's Mac today, and `bend update` runs the script again.

Once a day, `bend` asks bend-lang.com whether a newer version exists, sending its version, OS and CPU type. jstack's budget allows no call home the chef hasn't asked for, so every kitchen sets `BEND_NO_TELEMETRY=1`.

`bend <file> --verdict` checks a law file, then checks it again with Bend's small kernel. The first run builds that kernel (about 15 s in makersketch's spike) and keeps it in `~/.bend/bendtt/`; after that a check takes under a second.

## Who reads a law

| Who | Reads | Does |
|---|---|---|
| The chef | the requirement's words: its name, the SHALL and MUST sentences, the scenarios | accepts the requirement. Once accepted, no cook weakens it or its law to pass. |
| A cook | the code and the requirement | writes the model, the law and the proof in a `.bend` file |
| `bend --verdict` | the proof | accepts it or says which step fails |
| The Review lane | the model against the code, and the law against the words | a cook who didn't write the law checks that the model does what the code does, and that the law says what the requirement says |

The chef never reads a proof. A law the chef can't follow in the words above it is a requirement that needs rewording.

## The format

A requirement block names its law with `Proved: <file>!<law>`:

```text
Requirement: CARD-3 Only a human moves a card to ready
A card SHALL move to ready only by a human's hand. An agent's move MUST be refused.
Scenario: WHEN an agent moves a card to ready THEN the move is refused and the card stays.
Relied on: CARD-3 an agent cannot move a card to ready
Proved: formal/laws/card.bend!only_human_moves
```

`invariants.ts` fails the block when the file holds no law by that name, or when the last proof run failed it. It reads each law's last result from `.scratch/formal/results.json`. The format and the statuses are in `jstack/invariants/README.md`.

## The statecharts went with TLC

The TLC lane is dropped, not moved. The site's TLC models (the plate, the station and pstack's autopilot), `docs/scripts/charts.js` and `npm run charts` are deleted, and `npm run check` no longer runs them. Git history keeps them. Without Java the charts couldn't be regenerated, and a picture that claims a check nobody can run breaks this site's first diagram rule.

The rules those charts showed are kept in words where they apply: a cook checks its lease before every edit (`worker.md`, rule 7), and nothing reaches main until every lane has passed ([the loop](/jstack/executive-chef/)). When code decides one of them, it gets a Bend law like any other rule. The display's `states` module, which was to draw statecharts from the kitchen's models, is dropped too.
