---
title: Rehearsal
summary: One command runs the whole path, from published cards to Done with real Chipolata cooks, in a throwaway copy of a kitchen, so gaps show up before the chef meets them.
swipe: Rehearsal
type: contract
status: specified
availability: Specified, not built.
order: 65
related:
  - architecture.md
  - api-contract.md
  - ../chiperus/api-contract.md
  - ../chipolata/README.md
  - ../lifecycle/README.md
updated: "2026-12-10"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## Why ==rehearse==

The chef should meet a working path, not find its gaps. Each gap found so far was found live: a check that could not build here, a station that could not be resumed, a Board that could not be read. A rehearsal runs the same path, with the same jstack, Chiperus and Chipolata, in a copy of the kitchen that can be thrown away. A step that fails there becomes a card before the chef sees it.

## What a rehearsal ==does==

`jstack rehearse` takes a kitchen and makes a disposable clone of it and of its plans in a new folder. It gives the clone its own owner key, made for this run and kept in the folder, never the chef's. It binds the clone, signs an outcome, a check list and a grant with that key, and switches the clone's kitchen on.

It then publishes three small cards through Chiperus's `publish_cards`, one each for a Swift, a Rust and a TypeScript project in the clone, and admits them. Chiperus opens a Chipolata cook on each, as it would live. One cook is stopped with SIGKILL after it has written a file and before it commits. The rehearsal signs `station keep` for its station, and Chiperus resumes it. `station keep` is how a stopped cook's uncommitted work is kept, live or in a rehearsal, as [station recovery](architecture.md#station-recovery) sets out: the files become one `wip:` commit on the slice branch and the station is parked, or, when a file is outside the cook's paths, nothing is committed and the station stays dirty.

Every step has a time limit. The run ends when the three cards are Done, or at the first step that fails or runs out of time.

## The ==report==

The rehearsal writes one report in its folder, as JSON and as a short page. The report has:

- each card's way from Ideas to Done, with the time of each move;
- the recovery: the kept commit, and the resumed cook's first check;
- at the first failure, the step, the command or tool it ran, and its own words.

The live kitchen, its plans, its display and the chef's key are never read for writing or changed. A rehearsal that would need any of them stops and says so.

```requirements
story: As the chef, I want the whole path rehearsed, a stopped cook's work kept, before I use it, so that I meet a kitchen that works, not its gaps.
items:
  - { id: R-JSTK-52, when: "a cook is killed with SIGKILL after it writes a file in its owned paths and before it commits, the chef signs station keep for its dirty station, and Chiperus resumes it. In a second case the stopped cook also changed a file outside its allocation", then: "the first station gets one wip commit holding the file, is parked, and the fresh cook starts from that commit with the file present. The second is refused naming the outside path, nothing is committed, and the station stays dirty", status: built, test: "jstack/cli/station-keep.test.ts R-JSTK-52" }
  - { id: R-JSTK-53, when: "jstack rehearse runs on this kitchen", then: "three cards, in Swift, Rust and TypeScript, go from publish_cards to Done with real Chipolata cooks in a disposable clone, one cook is killed with SIGKILL before it commits and is resumed after station keep, and the report says 3 of 3 Done and 1 recovery. The chef reads that report: this is a look check", status: planned }
  - { id: R-JSTK-54, when: "a rehearsal step fails or runs out of time", then: "the run stops there, and the report names the step, the command or tool it ran, and its own words", status: planned }
  - { id: R-JSTK-55, when: "a rehearsal runs, passing or failing", then: "the live kitchen's files, plans, trail, display and Keychain items are unchanged, and the chef's key is never asked for", status: planned }
```
