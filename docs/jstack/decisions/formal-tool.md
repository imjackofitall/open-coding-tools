---
title: "Decision: Bend 2 is the one formal tool"
nav: "Decision: formal tool"
summary: jstack proves the pure decision rules behind its requirements with Bend 2 laws, and uses no other formal tool. TLA+ and Quint lost because their checkers need Java. Why, how Bend installs, who reads a law, and what happened to the statecharts.
order: 11
---

## The decision

Bend 2 is jstack's one formal tool. When a requirement rests on a pure decision rule, like which lane an agent may move a card to, the rule is a Bend 2 law with a proof, and the requirement links it with a `Proved:` line. Nothing else in a kitchen models or checks state. I chose Bend after a spike in makersketch on 29 November 2026. makersketch is an iPad CAD app, the [mstack](/kitchens/) kitchen, and the spike was a short trial of Bend on its real rules.

## Why not TLA+ or Quint

TLA+'s checker, TLC, checks every reachable state of a model, and runs on Java. jstack runs on Node and nothing else, and Java isn't on my Macs. The statechart tasting this site used to have needed mise to install Java and TLC first, so it never ran on a clean Mac. Quint runs on Node, but `quint verify` uses Apalache, which is Java again. Without it Quint only simulates random runs, and that's a test, which kitchens already have. Bend is one binary with no Java and no Node, and a proof covers every case, not a sample.

The spike proved four of makersketch's invariants: ASKPART-1, FIN-3, BOUNDSFOLD-1 and ANGLE-1. With FIN-3's count check reversed, or the bounds fold started at 0, the proof failed at the step that broke. All four check in under half a second.

## What it costs

Bend is young. 2.0 shipped on 17 September 2026, its default checker is unverified, the translation into its kernel is unproved, and its README says the compiler is 99% AI-written and unaudited. A law proves the model, not the code, so the requirement's `Relied on` test runs the law's cases through the real code; a law without that test proves nothing about the app. There's no 64-bit float, so a rule over doubles is proved in whole units or not at all. And a proof follows the code's shape, so a harmless refactor can mean a new proof. If a proof `--verdict` accepted turns out wrong, or keeping proofs in step costs more than they catch, the kitchen drops the law and keeps the test.

## Installing it

I install it once per Mac, because it pipes a script into a shell. A cook never installs anything.

```sh
curl -fsSL https://bend-lang.com/install.sh | sh
```

The script checks the release's SHA-256 and puts `bend` in `~/.bend/bin/`, which goes on `PATH`, with no sudo. `bend version` prints `bend 2.0.40` on my Mac today, and `bend update` runs the script again. Once a day `bend` asks bend-lang.com about a newer version, sending its version, OS and CPU, so every kitchen sets `BEND_NO_TELEMETRY=1`. `bend <file> --verdict` checks a law, then checks it again with Bend's small kernel, which the first run builds into `~/.bend/bendtt/` (about 15 s in the spike). After that a check takes under a second.

## Who reads a law

I read the requirement's words, its name, the SHALL and MUST sentences and the scenarios, and accept it. Once accepted, no cook weakens it or its law to pass. A cook writes the model, the law and the proof in a `.bend` file, and `bend --verdict` accepts it or says which step fails. In the Review tasting, a cook who didn't write the law checks that the model does what the code does and the law says what the requirement says. I never read a proof. A law I can't follow from the words above it is a requirement that needs rewording.

```text
Requirement: CARD-3 Only a human moves a card to ready
A card SHALL move to ready only by a human's hand. An agent's move MUST be refused.
Scenario: WHEN an agent moves a card to ready THEN the move is refused and the card stays.
Relied on: CARD-3 an agent cannot move a card to ready
Proved: formal/laws/card.bend!only_human_moves
```

`invariants.ts` fails the block when the file holds no law by that name, or the last proof run, read from `.scratch/formal/results.json`, failed it. The format is in `jstack/invariants/README.md`.

## The statecharts went with TLC

The TLC models (the plate, the station and pstack's autopilot), `docs/scripts/charts.js` and `npm run charts` are deleted, and `npm run check` no longer runs them. Git history keeps them. Without Java nobody could regenerate the charts, and a picture claiming a check nobody can run breaks the first drawing rule. The rules they showed stay in words: a cook checks its lease before every edit, and nothing reaches main until every tasting passes. When code decides one of them, it gets a Bend law. The display's `states` module went too.
