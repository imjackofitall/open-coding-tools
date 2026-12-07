---
title: Architecture
summary: Detective Chip is Chipolata run in its investigator mode, read-only, at one pinned landing. How she starts, what she may touch, how jstack checks her report, and where her findings go.
swipe: Architecture
type: contract
status: specified
availability: Specified, not built. The build levels on the overview say what is built first.
order: 56
related:
  - README.md
  - api-contract.md
  - display.md
  - ../chiperus/architecture.md
  - ../chiperus/spec-to-cards.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## One ==investigation== at a time

Detective Chip is [Chipolata](../chipolata/README.md) started in its investigator mode. She shares Chipolata's pane, model connection, grant checks, refusals and session journal, and differs in what she looks after and what her grant allows.

| Mode | Started by | Looks after | Its grant |
|---|---|---|---|
| Cook | jstack, for Chiperus | One slice | Write inside one station |
| Investigator | jstack, for Chiperus or the chef | One investigation | Read one kitchen at one pinned commit; hand in one report |

Each investigation is either a feature investigation, over the cards of one finished menu, or a fault review, over the kitchen's open fault rows. A kitchen runs at most one investigation at a time. A menu is investigated at most once for each landing that finished it, so a menu reopened and finished again at a later landing can be investigated again.

On the first launch jstack writes the investigation record: its ID, the operation ID of the request that asked for it, kind, pinned commit, origins or fault rows, and a snapshot of the cards, approvals, trail, event log, landed hand-ins and fault log as they stood. Every restart reads that same record.

jstack admits an allocation for her as it does for a cook, within the kitchen's [cook limit](../chipwarden/architecture.md#sharing-cooks), and starts her in her own station: a read-only worktree checked out at the pinned commit, under a lease. If she stops before a report is accepted, her lease expires as a cook's does, jstack takes the station back by the [station recovery rules](../jstack/architecture.md#station-recovery), and starts her again from the investigation record under a new allocation, at most twice. After a third stop the investigation ends `refused`, with the reason. One investigation accepts one report. jstack records acceptance as the report record: at level 1 beside the investigation record, and from level 2 inside the plans commit that files it. An investigation with a report record is never started again, even if she stopped before reading the answer.

## What she may ==touch==

Her model never acts directly. She can read the kitchen's code, specs and Craft rules at the pinned commit, and the snapshot in the investigation record. She runs commands in a confined shell to measure and test: macOS Seatbelt, no network, writes only to temporary scratch space. Her only write is her report, through jstack.

She never edits code or the spec, never talks to a cook or to Chipwarden, and never exercises an exploit or reaches a live target.

```requirements
story: As the chef, I want investigations that can only look, so that checking finished work can never change it.
items:
  - { id: R-DC-1, when: "Detective Chip's model asks to write anything other than its report, or its shell tries to write outside scratch space or reach the network", then: "it is refused and nothing changes", status: planned }
```

## How her report is ==checked==

She hands in one report. jstack checks it against the pinned commit before anything is filed:

- every field the [report](api-contract.md#the-report) needs is there, and every finding key is unique in the investigation
- every origin is in the investigation record: a Done card landed at or before the pinned commit, or a fault row the review covers
- every piece of evidence names either a committed file and a non-empty line at the pinned commit, or an event, trail row or fault row that exists in the snapshot
- a covered finding names a requirement approved in the snapshot, or a Craft rule that exists at the pinned commit
- a covered finding's check fails at the pinned commit and passes once her patch is applied, below
- an uncovered finding has a proposal
- every finding's `paths` are files in the repository; for a covered finding they are exactly the files her patch changes
- a finding is marked `upstream` exactly when any of its `paths` is a file `kitchen/jstack.lock` lists as copied from jstack, and then it has no `covers`
- a fault review has exactly one finding for each cause with open rows on two or more cards and no queued change, each finding names that `cause`, and its origins are exactly that cause's open rows; a finding for a cause that already has a queued change refuses the report
- a fault review gives a cause from the fixed list for every covered row without one

A real line proves only where she looked, and a failing command alone can fail for any reason. So for a covered finding jstack runs her check twice, each time in a fresh scratch worktree of the pinned commit with her test's `adds` applied, as that worktree's root, under the same Seatbelt profile as her shell: no network, writes only inside that worktree. The report path must be relative and inside the scratch worktree; jstack refuses any other. Before each run jstack deletes only a regular file at that path, and reads only the report that run wrote. First as it is, where the command must exit non-zero and the JUnit report show her named test ran and failed; then with her patch also applied, where the command must exit 0 and the report show the same test ran and passed, as a check list entry with `proves` does. A report without that test, a missing or stale report, an exit that disagrees with the report, or a timeout is a setup failure and counts as neither, as [Craft](../craft/README.md#prove-the-result) asks. Each run gets `[detective] check_seconds` from `kitchen.config`, 300 when unset. jstack refuses a diff that does not apply cleanly or touches a path outside the repository, and a patch that touches a path `adds` touches, `run` names, or the kitchen's `[tests] paths` match, so the patch fixes the code, not the test or what it reads. jstack keeps both runs' exit codes, JUnit reports and logs as the finding's receipts in the kitchen's records, linked from the Idea, after the scratch worktrees and her station are gone. The patch is never landed; it shows a cook where to start. A test she writes can still measure the wrong thing. That is why a covered finding is only an Idea: whether work answers the named requirement or rule is judged when Chiperus writes the card, by the card's checks from the check list and the reviewing cook. A finding she can show only by observation is filed uncovered, as a proposal for the chef to judge.

A report that fails any check is refused whole, with the reasons, and files nothing. She can correct it and hand in again.

```requirements
story: As the chef, I want every finding tied to something I can read and work only from a failure jstack has seen, so that I never act on a guess.
items:
  - { id: R-DC-2, when: "a report has evidence that names a file or line not at the pinned commit, a record not in the snapshot, or an origin card not landed by it", then: "jstack refuses the whole report and files nothing", status: planned }
  - { id: R-DC-9, when: "a covered finding's named test passes at the pinned commit, still fails with her patch applied, does not appear in the JUnit report, times out, or her patch touches a path her test's adds touches or its run names", then: "jstack refuses the whole report with that reason and files nothing", status: planned }
```

## Where findings ==go==

After the check, jstack routes each finding:

- **Covered.** A finding that names an approved requirement it breaks, or a [Craft rule](../craft/README.md#code-style) by its ID, becomes an Idea on that kitchen's board, under the investigation's menu with the finding's key. The Idea names what it breaks and carries her check and patch. Chiperus turns it into a card as it does any Missing requirement, with a check from the kitchen's [check list](../chiperus/api-contract.md#the-check-list) that proves the requirement or rule. Until the list has one, the Idea stays an Idea, and Chiperus's report says it waits on a check.
- **Not covered.** Every other finding becomes a proposed requirement, below. A finding marked `upstream` is always a proposal, because the kitchen cannot change what jstack ships.

All of a report's writes go into one plans commit, as Chiperus's `publish_cards` does, even for an empty report: its report record, its Ideas, its proposals, and for a fault review the causes and changes it gives fault rows. Just before the commit, jstack checks again, under the plans lock, that her allocation and lease are live and that each covered finding's approval is still current. Anything else refuses the hand-in, with the reason. The commit names the investigation, the hand-in's operation ID and the request's operation ID. jstack then appends the events for that commit, ending with the `investigation` event under the request's operation ID, so Chiperus wakes. If jstack stops after the commit, it finds the commit on its next start and appends the missing events once.

```requirements
story: As the chef, I want a finding to become work only when it breaks something I already agreed, so that nothing new gets built without my approval.
items:
  - { id: R-DC-3, when: "a finding names a requirement that isn't approved, or a Craft rule that doesn't exist", then: "jstack refuses the report and files no Idea for it", status: planned }
  - { id: R-DC-4, when: "the same report is handed in again, or jstack stops after the plans commit and before its events", then: "the plans hold one Idea or proposal per finding key, every cause and link the filing wrote to fault rows, and the log holds each of its events once, ending with one final investigation event under the request's operation ID", status: planned }
  - { id: R-DC-5, when: "a report has no findings, no causes, no links and no sample", then: "jstack files no Ideas or proposals, writes only the report record in its plans commit, and appends the investigation event as clear", status: planned }
```

## Proposed ==requirements==

jstack writes proposals itself, from an accepted report under her live allocation. A proposal is not work, so it needs no outcome approval, and nothing else may write one. A proposal is one record in the plans: its ID, `P-` with the investigation and finding key, her story, *when* and *then*, the finding and its evidence, and its state. The kitchen display shows open proposals as waiting on the chef. Chiperus never asks about them.

| State | How it gets there |
|---|---|
| `open` | Filed from a report |
| `adopted` | The chef enters `/adopt P-ID R-ID` in Chiperus's pane, once that requirement is in the spec on main. jstack refuses an ID the spec on main doesn't have, a requirement already Met, since it did not stop the fault, and a proposal that isn't open. The requirement then goes through [spec to cards](../chiperus/spec-to-cards.md) like any other. |
| `dismissed` | The chef enters `/dismiss P-ID` |

Chiperus's pane signs `/adopt` and `/dismiss` with the chef's key, as the kitchen switch is signed, and jstack refuses either from a model or without that signature.

```requirements
story: As the chef, I want every proposal to wait for me until I decide, so that nothing she proposes is lost or built without me.
items:
  - { id: R-DC-11, when: "the chef adopts a proposal with a requirement ID the spec on main doesn't have or one already Met, adopts or dismisses a proposal that isn't open, or the request isn't signed with the chef's key", then: "jstack refuses it and the proposal keeps its state", status: planned }
```

## Reviewing ==faults==

The fault log stays at the `faults` path in `kitchen.config`'s `[paths.shared]`, resolved by jstack's [path rule](../jstack/plans.md#where-paths-resolve): `.plans/faults.tsv` in the code checkout for a kitchen without a binding, or in the kitchen's namespace of its plans checkout for a bound one. jstack refuses to write fault rows while that path leaves the plans, or while a bound kitchen's in-repo source has not been retired by its [cutover](../jstack/plans.md#cutover-from-today-s-board). Keeping the log in the plans means a fault review's changes to it share the report's plans commit. A fault row is written by jstack, never by a model: one for each failed gate, review with issues and refused hand-in, from its event in the kitchen's log, and one for each `/fault` the chef enters in [Chiperus's pane](../chiperus/display.md#commands). A repair follows a gate or review that already has its row, so it adds none. Each row's ID names the event it came from, so replaying the log writes no second row.

| Column | Holds |
|---|---|
| `id` | `F-`, the event's operation ID and its step, which stay the same across log resets |
| `date` | The event's time, as a date |
| `source` | `gate`, `review`, `hand-in` or `chef` |
| `cause` | One of the fixed causes in the kitchen display's [faults module](../../jstack/dashboard/modules/faults/index.ts), such as `built-before-research` or `check-missed-it`. Empty until the chef or a fault review gives one. |
| `card` | The card it happened on, or empty for a chef's row with none |
| `fault` | What happened, in one line |
| `change` | The Idea or proposal that will remove its cause, empty until one is filed |
| `state` | `open`, `queued` once a change is filed, `fixed` once that change is done, or `accepted` once the chef dismisses its proposal |

A fault review covers every `open` row at launch. Detective Chip gives a cause to each row without one, groups the rows by cause, and for each cause with two or more rows on different cards files one change, at the highest rung that fits: architecture, then a lint rule or test, then a hook or script, then a line in a skill. A chef's row with no card counts as its own card. When the change is filed, jstack writes its ID into each of those rows and marks them `queued`. A cause that already has a queued change gets no second one: she leaves it out of her findings, and when the report is filed jstack links that cause's new rows to the queued change. `kitchen_records {what: "faults"}` gives every row with its state and change, so she can see which causes are queued.

A change is done when its Idea, which Chiperus works as a card under the same ID, is Done after its post-landing checks, or for an adopted proposal when Chiperus's compare finds that requirement Met. Only then are its rows `fixed`. A row with the same cause recorded after that is open and counts afresh. If its Idea is merged into another card, jstack moves its rows to the surviving card. If the change is abandoned, because its Idea is archived or its adopted requirement is withdrawn or changes text, jstack clears the change from its rows and opens them again, so the next review sees them. A row gets its cause only once: from the chef's `/fault` when it is written, or from a filed fault review.

When jstack first writes this format, it moves the rows already there, unchanged, to `faults-history.tsv` beside the log, as read-only history. The faults module reads the new columns, shows an empty cause as unsorted and counts only `fixed` rows as removed. A row's ID names its event, which replaces the trail row today's check asks for.

```requirements
story: As the chef, I want every fault caught recorded without anyone remembering to, so that the review sees the whole picture.
items:
  - { id: R-DC-6, when: "a gate fails, a review finds issues or a hand-in is refused, and the log is then replayed", then: "the fault log holds exactly one row for that event, with its source, written without any agent asking", status: planned }
  - { id: R-DC-7, when: "a fault review covers rows of one cause on two different cards, and rows of another cause on one card", then: "it files one change for the first cause, marks both rows queued, and files nothing for the second; a report that leaves out the first cause, files two changes for it, or files one for the second is refused", status: planned }
  - { id: R-DC-10, when: "the chef enters /fault with text", then: "jstack writes one row with source chef, the cause the chef picked or none, and a fault event", status: planned }
  - { id: R-DC-12, when: "a queued change's card is filed but not yet Done", then: "its rows stay queued and the faults module does not count them as removed", status: planned }
```

## When she ==runs==

When Chiperus publishes a menu it can mark it `investigate`. Once every card of a marked menu is Done, after its post-landing checks, Chiperus asks for a feature investigation of that menu. jstack pins the landing that finished its last card, and refuses a menu already investigated at that landing, unless that investigation ended `refused` and the chef asks again by hand.

Chiperus asks for a fault review when the kitchen's `[detective]` settings in `kitchen.config` say so: `review_after` fault rows recorded since the last fault review launched, or `review_every` days since the last one ended, reported, clear or refused, or since the first row if there was none, whichever comes first. It checks on every wake, including the 30-minute one, so a review due by time alone is asked for within 30 minutes and starts when the kitchen has room. A kitchen without those settings has no scheduled review. jstack pins main's latest landing; a kitchen with no landing yet has its review wait until its first one.

Chiperus works out what is due from the records on each wake, so nothing due is lost: a marked, finished menu with no investigation at its finishing landing, or a fault review past its count or time. Whatever falls due while another investigation runs is asked for on the wake after that investigation's final event. An investigation that ends `refused` still counts, for its menu's landing or as the last fault review. Chiperus tells the chef in its report, and only the chef starts it again, by hand, as a new investigation.

```requirements
story: As the chef, I want investigations to happen when they should without my asking, so that finished work always gets a second look.
items:
  - { id: R-DC-8, when: "every card of a menu marked investigate is Done, or the kitchen's fault review falls due by count or by time alone", then: "Chiperus asks jstack for the investigation once, a second ask while one runs is refused and asked again after it ends, and a menu already investigated at that landing is not asked for again", status: planned }
```
