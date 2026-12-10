---
title: Play Pen
summary: The macOS app for directing coding agents across projects, from each kitchen's plan to the cook doing the work.
swipe: Play Pen
type: overview
status: partial
availability: Native process supervision exists.
order: 20
related:
  - screens.md
  - ../chipwarden/README.md
  - ../chiperus/README.md
  - ../chipolata/README.md
  - ../detective-chip/README.md
  - ../jstack/README.md
  - ../prep/README.md
  - ../dashboard/README.md
updated: "2026-12-10"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==app==

Play Pen is the chef's macOS app for directing coding agents across projects. It opens on Chipwarden's Overview, which shows whether each kitchen's executive chef is working to its plan. From there you open any kitchen, its board, or the cook working a slice, without looking up an ID or switching to a terminal.

## Its part of the ==lifecycle==

You take part in [the lifecycle](../lifecycle/README.md) in three places. You approve outcomes and decide proposed requirements in Chiperus's pane, which Play Pen shows as Kitchen Chat. You sign look checks on the kitchen display's Verify page, which Play Pen does not show yet. jstack keeps every record, and Play Pen holds no approval of its own.

```sequence
title: Your part of the cycle, through Play Pen
desc: Chiperus asks for your approval in Kitchen Chat, and you sign the outcome and grant to jstack. While the kitchen works, the Board shows jstack's lanes and Chiperus reports in Chat. Chiperus asks you to sign the MLP. Its look check waits on the kitchen display's Verify page, where you sign it to jstack. Chiperus tells you the outcome is met. Detective Chip's proposed requirements then come to you to decide.
cast:
  - { id: C, name: Chef, look: chef }
  - { id: P, name: Play Pen, look: screen }
  - { id: V, name: Verify page, look: board }
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: J, name: jstack, look: audit }
bands:
  - title: "1. The chef approves the outcome"
    layer: 1
    steps:
      - { from: E, to: P, say: Approval request in Kitchen Chat }
      - { from: C, to: J, say: Signed outcome and grant }
  - title: "2 to 6. The kitchen works without you"
    layer: 2
    steps:
      - { from: J, to: P, say: Lanes and cards for the Board, reply: true }
      - { from: E, to: P, say: Reports in Kitchen Chat }
  - title: "7. The chef signs the MLP"
    layer: 3
    steps:
      - { from: E, to: P, say: Sign-off question in Kitchen Chat }
      - { from: J, to: V, say: The MLP look check waits, reply: true }
      - { from: C, to: J, say: "Signed look check: keep it" }
      - { from: E, to: C, say: Outcome met, reply: true }
  - title: "8. Detective Chip starts the next turn"
    layer: 4
    steps:
      - { from: J, to: C, say: Proposed requirements, reply: true }
```

## Where things ==live==

| In the sidebar | What it shows |
|---|---|
| **Chipwarden** · Overview and Chat | Every kitchen's plan, its executive chef's state and its cooks. Chat is a terminal to [Chipwarden](../chipwarden/README.md). |
| **A kitchen** · Overview and Chat | That kitchen's plan, its [Chiperus](../chiperus/README.md) state and cooks. Chat is a terminal to Chiperus. |
| **A kitchen** · Board | The kitchen's menus, cards and slices as Kanban, a list, or a dependency map. |
| **A kitchen** · Cooks | Each [Chipolata](../chipolata/README.md) cook by its slice. A cook's Overview shows its brief, activity, changes and station; its Chat is a terminal to that cook. |

You switch a kitchen on or off from its card on the Overview. [Play Pen screens](screens.md) has a working prototype of every screen.

## Panes and ==agents==

Each Chat is a live [Ghostty](https://ghostty.org) surface, drawn by Ghostty itself, so Chip and every colour look as they do in Ghostty. Each pane's agent runs in a session on Play Pen's own tmux server, which keeps the pane's record (its kind, title, folder, command, model and effort). Quitting Play Pen leaves every agent running, and opening it again shows them all.

An agent shows its status by setting its terminal title to a status glyph and the step in plain words, such as `⠹ Editing examples/edited.txt`. The sidebar and the pane bar show that title. A title without a status glyph is not a status. When a cook exits, its final result stays visible. An exit without a reported result reads **Stopped**. A kitchen's dot is green only while its Chiperus runs.

Agents drive Play Pen through MCP, on `http://127.0.0.1:7357/mcp`:

| Tool | What it does |
|---|---|
| `list_panes` | Each open pane: its kitchen's Chiperus or the cook's slice, and its status. |
| `open_pane` | Shows a pane, or the Board as `:board`. Given a command and a folder, it starts a cook's pane that isn't open yet. |
| `read_screen` | The pane's screen as text. |
| `screenshot` | The pane exactly as Ghostty draws it, Chip included, or the Board as WebKit draws it, or the whole window. It needs no screen recording permission. |
| `send_text` | Types into the pane, and presses Enter if asked. |
| `send_keys` | Sends keys such as Enter or Ctrl+C. |

```requirements
story: As the chef, I want Play Pen to open fast and switch panes instantly, so that looking at any agent costs nothing.
items:
  - { id: R-PPUI-1, when: "Play Pen opens", then: "the window shows its sidebar first, and the first pane's terminal follows on the next frame; launch steps are measured with PLAY_PEN_TRACE", status: stated }
  - { id: R-PPUI-2, when: "you switch panes", then: "the pane shows at once: every pane keeps its Ghostty surface, and hidden panes stop drawing", status: stated }
  - { id: R-PPUI-3, when: "an agent sets its title to a status glyph and a step", then: "the sidebar and pane bar show that glyph and step; an empty title reads as Ready, and any other title changes nothing", status: built, test: readsEachGlyph }
  - { id: R-PPUI-4, when: "Play Pen reads its tmux server", then: "the kitchen's Chat comes first, then cooks in the order they opened; an exited cook keeps its reported outcome and reads as Stopped only if it reported none", status: built, test: readsPanesBackChatFirstThenCooksInOpeningOrder }
  - { id: R-PPUI-5, when: "an agent calls open_pane for a pane that isn't open", then: "Play Pen starts it only when given a command, and refuses otherwise", status: built, test: opensANewCookOnlyWithACommand }
  - { id: R-PPUI-6, when: "Chipolata runs a task", then: "it sets its terminal title to its status strip's first segment, glyph and step, so Play Pen's sidebar matches the pane", status: built, test: the_title_is_the_strip_s_status_and_is_written_only_when_it_changes }
  - { id: R-PPUI-7, when: "a pane runs an agent other than Chipolata", then: "its row shows that agent's own face, such as omp's icon, and never Chip; a program with no face shows an empty ring", status: built, test: namesTheAgentFromItsProgramSoOnlyChipolataShowsChip }
  - { id: R-PPUI-8, when: "Play Pen starts a pane", then: "the pane's environment holds PLAY_PEN_MCP, Play Pen's MCP address, and Chiperus passes it to jstack beside her NODETERM_ variables and nothing else of hers", status: built, test: jstack_gets_the_pane_hosts_session_and_nothing_else_of_hers }
  - { id: R-PPUI-9, when: "Chiperus, running in Play Pen, opens a cook", then: "jstack asks Play Pen's open_pane for the cook's pane: the launch allocation as its id, so a resumed slice never reuses its earlier cook's exited session, the card's title, the station as its folder, jstack's launcher as its command and the cook's model, with no effort because jstack has none, and show false so the pane you are looking at stays shown; with no PLAY_PEN_MCP it opens the pane through Nodeterm's shim as before, and a refused or unreachable Play Pen fails the launch, which the line check undoes", status: built, test: TestLaunchPaneAsksPlayPenForTheCookPane }
  - { id: R-PPUI-10, when: "any pane's status is needs you", then: "the title bar's bell shows how many, and none shows no count", status: planned }
  - { id: R-PPUI-11, when: "you open a kitchen's Board from its sidebar row", then: "Play Pen shows the kitchen display's own Board, holding the chef's owner key, so search, filters, views, Done, History, New card, moving a card and opening one all work as they do on the display; Play Pen starts the display on first open when it is not running and never copies the Board, and opening Play Pen costs nothing more", status: built, test: opensTheDisplaysOwnBoardHoldingTheOwnerKey }
  - { id: R-PPUI-12, when: "the Board looks different from screens.md's Board prototypes", then: "the kitchen display's Board is changed to match them, so the display and Play Pen show one Board", status: built, test: "R-PPUI-12 opens as the Board prototypes draw it: five lanes, the layouts under View, no Overview link, compact faces" }
  - { id: R-PPUI-13, when: "you open a card on the Board", then: "it leads with what the card is for, in its own words: the first paragraph of its description, never a link, heading or list of slices, and the whole description is there to read without opening anything else", status: built, test: "R-PPUI-13 an opened card leads with its first prose paragraph, not its menu link" }
  - { id: R-PPUI-14, when: "a card has a priority", then: "every view of it, the Kanban face, the List row, the map and the opened card, shows the priority as a coloured badge, as Linear and Jira do: P0 red, P1 orange, P2 yellow and P3 grey, each with its word, Urgent, High, Medium or Low; a priority only proposed in the card's words shows the same badge, outlined, until the chef sets it; with no priority, the opened card still shows the badge as a faint No priority, and the face a faint dashed mark, as Linear does; clicking the badge on the face or the opened card opens a menu of Urgent, High, Medium, Low and No priority that sets it", status: built, test: "R-PPUI-14 the badge opens the priorities, on a face and in the open card, and only the owner may choose" }
  - { id: R-PPUI-15, when: "a card face is drawn on the Kanban or the List", then: "under the title comes what the card is for, the first prose paragraph of its description, never a line that only proposes a priority, in at most two lines, or one in Compact, before its menu, blockers and checks", status: built, test: "R-PPUI-15 a face skips a line that only proposes a priority" }
  - { id: R-PPUI-16, when: "you open a card on the Board", then: "it is laid out as Jira's and Linear's issue views are: the title with its ID, state and priority badge; then the description, shown, not folded; context fields to the right, or below in a narrow pane: state, priority, who has it, blockers and Done when are always visible, any field with no value is hidden, and the rest sit under one 'Show more'; checks' evidence and commands, and history, are a second level opened in place by a clearly named control; never more than two levels", status: built, test: "R-PPUI-16 an opened card at Play Pen's pane size shows its description, checks and context fields, with evidence and history one named click away" }
  - { id: R-PPUI-17, when: "Chiperus writes or rewords a card", then: "its title states the task in plain words, short enough to scan on the board, and its description opens with one or two plain sentences of what the card changes and why, before any detail; jstack's card rules refuse a title or opening that is a label, a level or code name alone, a priority proposal or a link", status: planned }
  - { id: R-PPUI-18, when: "you click Settings in the title bar", then: "a small Settings window shows the cook spending stop in US dollars, US$25 unless set, as API-equivalent usage and not a charge with a ChatGPT sign-in; a changed positive amount is written to Chipolata's settings file, keeping every other key in it, and anything else is refused in the window", status: built, test: theStopRoundTripsAndKeepsTheFilesOtherKeys }
```


Sources for the card layout: Jira splits a work item into description fields and context fields, shows important fields always and the rest under "Show more", and hides empty ones ([Atlassian](https://support.atlassian.com/jira-software-cloud/docs/update-a-work-items-details/)). Linear asks for short titles that state the task in plain words and short, optional descriptions ([Linear Method](https://linear.app/method/write-issues-not-user-stories)). Progressive disclosure shows the few most important things first, with a clearly named way to the rest, and rarely more than two levels ([NN/G](https://www.nngroup.com/articles/progressive-disclosure/)).

## ==Settings==

The Settings button in the title bar opens a small window with one field: the cook spending stop. A Chipolata cook stops once its reported usage, priced at Standard API rates, reaches that amount. It is an estimate, not a charge or a hard cap. Play Pen keeps it as `cookSpendStopUsd` in Chipolata's own settings file, `~/Library/Application Support/Chipolata/settings.json`, and Chipolata reads it as each cook starts ([contract](../chipolata/api-contract.md)).

## What it ==does not== do

Play Pen shows the existing roles and records. It is not a second scheduler, approval store, board, verifier or release tool. [jstack](../jstack/README.md) keeps the records, and the [kitchen display](../dashboard/README.md) remains a separate way to see them.
