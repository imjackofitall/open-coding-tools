---
title: Architecture
summary: Detective Chip is Chipolata run in its investigator mode, read-only, at one pinned landing. This page covers how she starts, what she may touch, how jstack checks her report and where her findings go.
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

Detective Chip is [Chipolata](../chipolata/README.md) run in its investigator mode. She shares Chipolata's pane, model connection, grant checks, refusals and session journal. She differs in what she looks after and what her grant allows.

| Mode | Started by | Looks after | Its grant |
|---|---|---|---|
| Cook | jstack, for Chiperus | One slice | Write inside one station |
| Investigator | jstack, for Chiperus or the chef | One investigation | Read one kitchen at one pinned commit, and hand in one report |

An investigation is one of two kinds. A feature investigation covers the cards of one finished menu. A fault review covers the kitchen's open fault rows. A kitchen runs at most one investigation at a time. A menu is investigated at most once for each landing that finished it. A menu reopened and finished again at a later landing can be investigated again. After an investigation ends `refused`, only the chef can start another at the same landing, by hand.

An investigation starts as a request. When `send_detective` or the chef's `jstack detective` asks for one, jstack writes the request at once, as `waiting`. It starts the investigation when the kitchen has room and no other investigation runs. So nobody ever has to repeat a request. Chipwarden counts a waiting request as a cook the kitchen can use.

When it starts, jstack writes the investigation record. It holds the investigation's ID and the request's operation ID, from Chiperus or the chef. It also holds its kind, its menu for a feature investigation, its pinned commit, its origins or fault rows, and its snapshot. The snapshot is named by four things: the plans commit, the code commit, the last event sequence number it includes, and the IDs of the landed hand-ins whose evidence jstack keeps for it. Every restart reads that same record.

jstack admits an allocation for her as it does for a cook, within the kitchen's [cook limit](../chipwarden/architecture.md#sharing-cooks). It starts her in her own station, a read-only worktree checked out at the pinned commit, under a lease. If she stops before a report is accepted, her lease expires as a cook's does. jstack then takes the station back by the [station recovery rules](../jstack/architecture.md#station-recovery), and starts her again from the investigation record under a new allocation. It does this at most twice. After a third stop, the investigation ends `refused`, with the reason. When the chef switches the kitchen off, jstack stops her as it parks a cook. That stop doesn't count towards the two restarts. She starts again from the record when the kitchen is back on.

One investigation accepts one report. Accepting it is one operation, with its own record written before anything else. At level 1 that operation ends by writing the report record beside the investigation record. From level 2 it ends with the plans commit that files the report. An investigation whose report was accepted is never started again, even if she stopped before reading the answer.

## What she may ==touch==

The kitchen's [checkout grant](../chiperus/authority.md#what-the-chef-grants) says whether investigator checks may run. An investigator check is a test she writes, which jstack's protected runner runs, as set out below. In a kitchen whose grant doesn't allow them, every covered finding is refused.

Her model never acts directly. She can read the kitchen's code, specs and Craft rules at the pinned commit, and the snapshot in the investigation record. What she reads goes to her model provider under the same checkout grant as a cook's reads. She runs commands in a confined shell to measure and test. The shell runs under macOS Seatbelt, with no network, and writes only to temporary scratch space. Her only write is her report, which goes through jstack.

From launch, her pane shows each file she reads and each command she runs, with its exit code. It never shows file contents, command output or evidence. Those reach only her model and her session journal. She can't write the kitchen's records, so she sends each journal entry over her hand-in channel, and jstack writes it there, not with Chipolata's other journals. So nothing she reads can appear on screen before anyone knows it is a security finding.

She never edits code or the spec, never talks to a cook or to Chipwarden, and never exercises an exploit or reaches a live target.

```requirements
story: As the chef, I want investigations that can only look, so that checking finished work can never change it.
items:
  - { id: R-DC-1, when: "Detective Chip's model asks to write anything other than its report, or its shell tries to write outside scratch space or reach the network, during an investigation where it also reads files, runs a confined command and hands in a report", then: "the write and the network call are refused and nothing changes, while the reads, the command and the report all succeed", status: planned }
```

## How her report is ==checked==

She hands in one report. Before anything is filed, jstack checks it against the pinned commit:

- every field the [report](api-contract.md#the-report) needs is there, and every finding key is unique in the investigation
- every origin is in the investigation record, as a Done card landed at or before the pinned commit or a fault row the review covers
- every piece of evidence names either a committed file and a non-empty line at the pinned commit, or an event, trail row or fault row that exists in the snapshot
- a covered finding names the check list entry that proves what it cites, as set out below. Until jstack's level 4 brings per-requirement approvals, only a Craft rule can cover a finding.
- that entry fails at the pinned commit and passes once her patch is applied
- an uncovered finding has a proposal
- every finding's `paths` are files in the repository. For a covered finding, they are exactly the files her patch changes
- a finding is marked `upstream` exactly when any of its `paths` is a file `kitchen/jstack.lock` lists as copied from jstack, and then it has no `covers`
- a fault review's findings follow the grouping rules in [reviewing faults](#reviewing-faults)

A real line proves only where she looked, and a test she writes proves only what it measures. So a finding is covered only when a check the kitchen already trusts for that requirement or rule shows it. Her `check` names one entry in the kitchen's [check list](../chiperus/api-contract.md#the-check-list), at the grant's commit. For an approved requirement, it is the entry whose `proves` is that requirement's named test. For a Craft rule, it is an entry whose `rule` is that rule's ID, such as a lint rule or a test written to detect it. jstack never runs a command she writes. Its [protected runner](../jstack/architecture.md#review-and-land) runs that entry twice, each time in a fresh scratch worktree of the pinned commit with no network, and reads the result from its own confined storage.

The first run is on the pinned commit as it is. The entry must fail, and with `proves`, its JUnit report must show that test ran and failed. The second run also applies her patch. The entry must pass, and with `proves`, the report must show the same test ran and passed. A report without that test, a missing report, an exit code that disagrees with the report, or a timeout is a setup failure. A setup failure counts as neither a failure nor a pass, as [Craft](../craft/README.md#prove-the-result) asks. Each run gets `[detective] check_seconds` from `kitchen.config`, or 300 when it is unset.

Both runs read every file the kitchen's `[tests] paths` match from the pinned commit, whatever the patch does. jstack refuses a patch that does not apply cleanly, touches a path outside the repository, or touches a path `[tests] paths` match. So the patch fixes the code, not the check, its fixtures or its configuration. If a check reads a file that `[tests] paths` misses, the kitchen closes that gap by widening the setting.

She may also hand in a test of her own, as `adds`, for supporting evidence. It never makes a finding covered. A finding with no trusted check, such as one against a requirement without a named test, or a Craft rule with no entry that detects it, is filed as a proposal, with her test attached. So is a finding whose entry passes at the pinned commit, since the kitchen's own check doesn't see the fault.

jstack keeps both runs' exit codes, JUnit reports and logs in the kitchen's records as the finding's receipts. The report record lists each receipt's record ID. The chef opens them in the kitchen display, and Chiperus opens them with `get_record`.

A security finding is filed like any other, with the same fields, except that its evidence, check and patch stay in the kitchen's records. In the plans, each of those three is replaced by the ID of the record that holds it. Her pane shows only its category and title.

The patch is never landed. It shows a cook where to start. A finding she can show only by observation is filed uncovered, as a proposal for the chef to judge.

A report that fails any check is refused whole, with the reasons, and files nothing. She can correct it and hand in again.

```requirements
story: As the chef, I want every finding tied to something I can read and work only from a failure jstack has seen, so that I never act on a guess.
items:
  - { id: R-DC-2, when: "a report's evidence names a file or line not at the pinned commit, a record not in the snapshot, or an origin card not landed by it, and when the same report with that evidence corrected is handed in", then: "jstack refuses the first whole and files nothing, and accepts the second", status: planned }
  - { id: R-DC-9, when: "three findings are handed in. In the first, a covered finding's check list entry still fails with her patch, is missing from the runner's report or times out, or her patch touches a path the kitchen's [tests] paths match. In the second, a finding names an entry that proves a different requirement or rule. In the third, a finding's entry fails before her patch and passes after", then: "jstack refuses the first two with the reason and files nothing, and accepts the third with both runs' receipts in the kitchen's records", status: planned }
  - { id: R-DC-16, when: "a finding cites a requirement or Craft rule with no check list entry that proves it, or one whose entry passes at the pinned commit, with a red-then-green test of her own", then: "jstack files it as a proposal with her test attached, never as an Idea", status: planned }
```

## Where findings ==go==

After the check, jstack routes each finding:

- **Covered.** A finding that names an approved requirement it breaks, or a [Craft rule](../craft/README.md#code-style) by its ID, becomes an Idea on that kitchen's board, under the investigation's menu with the finding's key. The Idea names what it breaks and carries the check list entry that proved it, her patch, any test of her own, and the receipt IDs.
- **Not covered.** Every other finding becomes a proposed requirement, below. A finding marked `upstream` is always a proposal, because the kitchen cannot change what jstack ships.

Chiperus turns a covered Idea into a card as it does any Missing requirement. The card's check is the same check list entry that proved the finding, so the Idea can be admitted at once, with no new check to grant. The card's first slice fixes the code, and adds her test too if she handed one in.

Filing is one plans commit, as Chiperus's `publish_cards` is, even for an empty report. The commit holds the report record, the Ideas, the proposals, and for a fault review the causes and changes it gives fault rows. The commit decides whether the report is filed. Under the plans lock, just before the commit, jstack reads the kitchen switch. It checks that her allocation and lease are live, that the checkout grant still allows this write, and that each covered finding's approval is still current. It links new fault rows only to a change still queued at that moment.

- If all of that holds, jstack makes the commit. A committed report stands. A repeat of that hand-in is answered from its report record, even while the kitchen is off.
- If any of it fails, nothing is filed. The hand-in is refused with the reason, such as `kitchen-off`. She, or her restart, hands it in again under a new operation ID.

Accepting the hand-in, filing it and the events all follow jstack's [shared operation rules](../jstack/api-contract.md#every-write). The commit names the investigation, the hand-in's operation ID and the request's operation ID. jstack then appends the events for that commit. The last is the `investigation` event, under the hand-in's operation ID. Its `closes` names the request's operation ID, and that wakes Chiperus. If jstack stops after the commit, it finds the commit on its next start and appends the missing events once. If it stops before the commit, the accepting operation's record shows it open, and her restart hands in again.

```requirements
story: As the chef, I want a finding to become work only when it breaks something I already agreed, so that nothing new gets built without my approval.
items:
  - { id: R-DC-3, when: "one finding names a requirement that isn't approved or a Craft rule that doesn't exist, and another names an approved requirement or an existing Craft rule with a passing proof", then: "jstack refuses the report naming the first, and once she drops or corrects it, files the second as an Idea", status: planned }
  - { id: R-DC-4, when: "jstack stops before the plans commit, after it but before its events, or before sending her the reply, and she hands the report in again", then: "the plans hold one Idea or proposal per finding key, every cause and link the filing wrote to fault rows, and the log holds each of its events once, ending with one final investigation event that closes the request's operation", status: planned }
  - { id: R-DC-5, when: "a report has no findings and no causes", then: "jstack files no Ideas or proposals, writes only the report record in its plans commit, and appends the investigation event as clear", status: planned }
  - { id: R-DC-14, when: "the kitchen is switched off while a report waits to be filed, and on again", then: "a report committed before the switch stands and replays, one not yet committed is refused kitchen-off and files nothing, and her restart files it once", status: planned }
  - { id: R-DC-15, when: "a covered Idea is admitted as a card and its first slice fixes the code", then: "the card was admitted with no new check granted, and the cook's hand-in passes the check list entry that proved the finding", status: planned }
```

## Proposed ==requirements==

jstack writes proposals itself, from an accepted report under her live allocation. Nothing else may write one. A proposal is not work, so it needs no outcome approval. A proposal is one record in the plans. Its ID is `P-` followed by the investigation and finding key. It also holds her story, *when* and *then*, the finding and its evidence, and its state. The kitchen display shows open proposals as waiting on the chef. Chiperus never asks about them.

| State | How it gets there |
|---|---|
| `open` | Filed from a report |
| `adopted` | The chef enters `/adopt P-ID R-ID` in Chiperus's pane, once that requirement is in the spec on main. jstack records the requirement's text digest with the adoption. It refuses an ID the spec on main doesn't have. It refuses a requirement already Met, since that requirement did not stop the fault. It refuses a proposal that isn't open. The adopted requirement then goes through [spec to cards](../chiperus/spec-to-cards.md) like any other. |
| `dismissed` | The chef enters `/dismiss P-ID` |

Choosing the requirement is the chef's judgement. jstack checks only that it exists, isn't Met and keeps the text it was adopted with. Chiperus's pane signs `/adopt` and `/dismiss` with the chef's key, the same way the kitchen switch is signed. jstack refuses either command if it comes from a model or lacks that signature.

```requirements
story: As the chef, I want every proposal to wait for me until I decide, so that nothing she proposes is lost or built without me.
items:
  - { id: R-DC-11, when: "the chef adopts an open proposal with a signed /adopt naming a requirement in the spec on main that isn't Met, and when another adoption names a requirement the spec doesn't have or one already Met, a proposal that isn't open, or isn't signed", then: "the first proposal becomes adopted with the requirement's text digest, and each of the others is refused and keeps its state", status: planned }
```

## Reviewing ==faults==

The fault log stays at the `faults` path in `kitchen.config`'s `[paths.shared]`. jstack resolves it by its [path rule](../jstack/plans.md#where-paths-resolve). For a kitchen without a binding, the log is `.plans/faults.tsv` in the code checkout. For a bound kitchen, it is that path in the kitchen's namespace of its plans checkout. jstack refuses to write fault rows while that path leaves the plans. It also refuses while a bound kitchen's in-repo source is not yet retired by its [cutover](../jstack/plans.md#cutover-from-today-s-board). Because the log is in the plans, a fault review's changes to it share the report's plans commit.

jstack writes every fault row, and a model never does. Each row comes from one durable record, and its ID names that record's event:

| Source | Written for |
|---|---|
| `gate` | Each failed gate run, from its check receipt |
| `review` | Each verdict with issues |
| `hand-in` | Each hand-in jstack refused to finalise, from its refusal record. A hand-in left unresolved is not a fault. |
| `verify` | Each command check that fails in a card's verification after landing, and each look check the chef signs as failed |
| `main` | Each time the kitchen's check fails on main after a landing, starting a red-main hold |
| `chef` | Each `/fault` the chef enters in [Chiperus's pane](../chiperus/display.md#commands) |

A verdict of `inconclusive` that Chiperus treats as issues, after a second one, counts as `review`. jstack can't tell a correction from conversation. So a correction the chef gives in ordinary chat is recorded only when the chef enters `/fault`. This table is the one list of fault sources. jstack's [fault rows route](../jstack/later-levels.md#level-4-the-plans-writer) and the overview link here.

A repair follows a row that already exists, so it adds none. `/fault` takes the text, and may also take `--card ID` and `--cause NAME`. Chiperus's pane signs it with the chef's key under its own operation ID. So a repeat after a lost reply writes no second row. jstack writes the row from its record before it appends the event. Recovery writes any row whose record has no row yet. So replaying the log writes no second row and loses none.

| Column | Holds |
|---|---|
| `id` | `F-`, the event's operation ID and its step, which stay the same across log resets |
| `date` | The event's time, as a date |
| `source` | `gate`, `review`, `hand-in`, `verify`, `main` or `chef` |
| `cause` | One of the fixed causes in the kitchen display's [faults module](../../jstack/dashboard/modules/faults/index.ts), such as `built-before-research` or `check-missed-it`. Empty until the chef or a fault review gives one. |
| `card` | The card it happened on, from the record it came from. For the chef, the card given, or none. |
| `fault` | What happened, in one line |
| `group` | The group the row belongs to, named by the change filed for it, empty until a review groups it |
| `change` | The Idea or proposal that will remove its cause, empty until one is filed |
| `state` | `open`, `queued` once a change is filed, `fixed` once that change is done, or `accepted` once the chef dismisses its proposal |

A fault review covers every `open` row at launch. Only a filed fault review changes an open row's cause or change, and only one investigation runs at a time. So the rows a review covers can't change during the review.

She may give a cause to each row without one, from the fixed list. A row she can't place keeps an empty cause and stays open for a later review. A cause label alone doesn't make a group. A prevention is a single change that would have stopped every row in a group. A group is rows that share a cause and one prevention. Each row in a group has its own evidence. A group needs rows on two or more different real card IDs. Two of the chef's rows with no card also form a group when they share a cause and one prevention. So a correction the chef gives twice is filed. For each new group she files one finding. Each `causes` entry names the row's group, which is either a new finding's key or the change of a group already queued. The finding names the `cause`, the rows as its origins, its `rung`, and why each higher rung doesn't fit. From the highest, the rungs are architecture or data structures, then a lint rule or a test, then a hook or a script, then a line in a skill.

A group with a queued change gets no second change. She adds a new row to it only by naming that group in `causes`, with evidence that the same prevention applies. jstack never links a row by its cause label alone. At filing, jstack checks the structure. Every grouped row is open, each group has one active change, new groups have rows on two real cards or two chef rows, and every named group exists. Whether rows truly share a prevention is her judgement. So is whether the rung is the highest that fits. The chef sees both with the `higher` reasons, and can dismiss the change. `kitchen_records {what: "faults"}` gives every row with its state, group and change.

### When a change is ==done==

This is the one definition of a fixed fault. jstack's fault rows route follows it.

- **An Idea's change** is done when the Idea, which Chiperus works as a card under the same ID, is Done after its post-landing checks.
- **An adopted proposal's change** is done when two things hold. A card that serves the adopted requirement is Done. Chiperus's compare then finds that requirement Met, with the text digest it was adopted with, at a code revision holding that card's landing.

After a card that serves an adopted requirement is Done, Chiperus compares that requirement's spec without anyone asking. Only then are the change's rows `fixed`. A row with the same cause recorded after that is open and counts afresh.

If the change's Idea is merged into another card, or split, jstack moves its group to the one card that keeps the Idea's `covers` and its check list entry. If no card keeps them, the change is abandoned. Restoring an archived Idea, or undoing an edit, does not relink rows that were reopened. A change is abandoned when its Idea is archived, when a merge or split drops its check, when its adopted proposal's card is archived, or when its adopted requirement is withdrawn or changes text. jstack then clears the change from its rows and opens them again, so the next review sees them.

When jstack first writes this format, it migrates the old log in one Plans writer call, with a marker. An old row with no change, whose card and source it can read, is carried into the new log as `open`, so unresolved faults still reach a review. Every old row, carried or not, is kept unchanged in `faults-history.tsv` beside the log, as read-only history. The marker records how many rows were carried and how many weren't, and why. A rerun finds the marker and writes nothing new. The faults module reads the new columns, shows an empty cause as unsorted, shows `accepted` rows as accepted, and counts only `fixed` rows as removed. It shows the history file read-only. The kitchen display's faults page and the board line both read the log this way. A row's ID names its event. That event replaces the trail row that today's check asks for.

```requirements
story: As the chef, I want every fault caught recorded without anyone remembering to, so that the review sees the whole picture.
items:
  - { id: R-DC-6, when: "a gate fails, a review finds issues, a hand-in is refused, a card's verification or look check fails and main goes red, and jstack stops between writing each record and its row, then starts again", then: "the fault log holds exactly one row for each, with its source and card from its record, written without anyone asking", status: planned }
  - { id: R-DC-7, when: "a fault review covers rows on two cards that share a cause and one prevention, rows on two cards that share only the cause label, and a row on one card", then: "it files one change for the first group, with its rung and why no higher rung fits, marks those rows queued in that group, and files nothing for the others. A report that names a group that doesn't exist, groups rows on one card, or links a row to a queued group without naming it is refused", status: planned }
  - { id: R-DC-10, when: "the chef enters /fault with text, a card and a cause, and the reply is lost and the command repeated", then: "jstack writes one row with source chef, that card and that cause, and one fault event", status: planned }
  - { id: R-DC-12, when: "a queued change's card is filed but not yet Done, and then is Done after its post-landing checks", then: "its rows stay queued and are not counted as removed, then become fixed and are counted", status: planned }
  - { id: R-DC-13, when: "jstack writes its first fault row in a kitchen whose log already holds rows in the old format", then: "every old row is kept unchanged in faults-history.tsv, each unresolved row with a readable card and source is carried into the new log as open, the marker counts both, a rerun writes nothing, and both the faults page and the board line read the new log from the plans root", status: planned }
```

## When she ==runs==

When Chiperus publishes a menu, it can mark the menu `investigate`. Once every card of a marked menu is Done, after its post-landing checks, Chiperus asks for a feature investigation of that menu. jstack pins the newest landing among the menu's cards, which holds all of them. These specs call it the menu's finishing landing. jstack refuses a menu already investigated at that landing, unless that investigation ended `refused` and the chef asks again by hand.

Chiperus asks for a fault review when the kitchen's `[detective]` settings in `kitchen.config` say one is due. A review is due after `review_after` fault rows are recorded since the last fault review launched, or after `review_every` days, whichever comes first. The days count from when the last review ended, whether it was reported, clear or refused. With no review yet, they count from the first row. Chiperus checks on every wake, including the 30-minute one. A kitchen without those settings has no scheduled review. jstack pins main's latest landing. In a kitchen with no landing yet, the request waits for the first landing.

On each wake, Chiperus works out from the records what is due, and asks once for each. jstack holds each request as `waiting` until the kitchen has room and no investigation runs, then starts it. An investigation that ends `refused` still counts, either for its menu's landing or as the last fault review. Chiperus tells the chef in its report. Only the chef starts it again, by hand, as a new investigation.

```requirements
story: As the chef, I want investigations to happen when they should without my asking, so that finished work always gets a second look.
items:
  - { id: R-DC-8, when: "every card of a menu marked investigate is Done and the kitchen's fault review falls due by time alone, while the machine's cooks are all busy and another investigation runs, and jstack restarts", then: "Chiperus asks once for each, both wait, each starts once room frees and the other has ended, at the right pinned commit, and the menu is not asked for again at that landing", status: planned }
```
