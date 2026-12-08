---
title: Stable IDs
summary: An ID is never written alone. Every mention gives the record's short title first, then its ID in brackets, so a reader who has never seen the ID knows what it names.
swipe: IDs
order: 17
type: contract
status: specified
availability: Agents follow it by hand today. No check enforces it yet.
related:
  - ../glossary/README.md
  - ../chiperus/milestones.md
updated: "2026-12-08"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==rule==

Never write an ID on its own. Write the record's short title, then its ID in brackets.

| Don't write | Write |
|---|---|
| MUD001 has no card for the level 2 build or the level 3 build. Both are to be proposed to MUD001. | The menu From approved spec to landed software (MUD001) has no card for the level 2 build or the level 3 build. Propose both cards to that menu. |
| UD-14 depends on UD-13. | Milestone MVP: one card to Done in a clone (UD-14) depends on jstack and Chiperus level 3: gates, review and landing (UD-13). |
| R-JSTK-47 has a test. | The requirement that overlapping launches are refused (R-JSTK-47) has a test. |

After the first mention in a paragraph, the short title alone is enough. The ID alone never is.

## ==Why==

An ID is stable, so it is the right key for a computer: it never changes when a title is reworded, and a link or a log line that holds it still works years later. To a person, an ID means nothing until they look it up. A sentence such as "MUD001 has no card for the level 2 build" asks the reader to remember, or go and find, what MUD001 is. Reports, replies and briefs full of bare IDs can only be read by whoever wrote them.

The short title gives the meaning. The ID gives the exact record. Together a reader can understand the sentence and still find the record.

## Short ==titles==

The short title is the record's own title, as its record holds it. Every record with an ID keeps its title to eight words or fewer. A longer title is shortened the next time the record is edited.

| Kind | ID | Short title comes from | Example |
|---|---|---|---|
| Menu | `MUD001` | The menu's `title` | From approved spec to landed software (MUD001) |
| Card | `UD-14` | The card's `title` | Milestone MVP: one card to Done in a clone (UD-14) |
| Slice | `UD-14-S1` | The slice's `title` | Run the whole path in a disposable clone (UD-14-S1) |
| Requirement | `R-JSTK-47` | The few words that say what it requires, until requirements carry a `title` of their own | Overlapping launches are refused (R-JSTK-47) |
| Commit | `cb21d6a` | The commit's subject | keep Chiperus from inheriting the orchestrator's failures (cb21d6a) |
| Station or branch | `slice/level-2` | The card the station works | the level 2 build station (`slice/level-2`) |

## Where an ID may stand ==alone==

- In machine-read text: front matter fields, JSON, commit trailers, file names and code.
- In a table that has the title in its own column on the same row.
- In a heading or link whose visible text already holds the title.

Everywhere else, including replies, reports, briefs, card words, commit message bodies, specs and guides, the rule holds.

## ==Requirements==

```requirements
story: As a reader who did not write it, I want every ID to come with its short title, so that I understand a sentence without looking anything up.
items:
  - { id: R-ID-1, when: "an agent writes a reply, report, brief, card's words or spec that names a record by its ID", then: "the first mention in each paragraph gives the record's short title, then the ID in brackets", status: planned }
  - { id: R-ID-2, when: "a record with an ID is written or edited with a title longer than eight words", then: "the writer refuses it and names the title to shorten", status: planned }
  - { id: R-ID-3, when: "jstack doc check reads a Markdown file", then: "it lists each menu, card or requirement ID in prose that has no short title beside it, and the check fails", status: planned }
```

## Open ==questions==

1. Whether requirements should gain a `title` field, so the short title is recorded rather than written fresh each time.
2. Whether R-ID-3's check should also read agents' replies, or only files.
