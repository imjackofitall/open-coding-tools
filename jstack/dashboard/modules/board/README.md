---
title: Board
summary: Cards by lane, work-item hierarchy and dependencies.
---
# board

Overview opens first. Board is key **2**. Each Card is stored at `<dir>/<area>/cards/<ID>.md`.
The board uses the existing card rules from `core/cards`; the display does not decide which checks count.

Menus are the documents in `<dir>/menus/`. They stay in Ideas until the implementation plan is approved. An approved
menu is Ready until work starts, Doing while its cards are underway, and Done only when every card is Done. Review
is for cards whose development is complete and whose checks remain. Approve the document, not the tile.

## What it shows

- **Command bar:** Search (`/`), Kanban, List, the **Dependency map** link, Filters, View, Done, History and New card.
  Done is visible on a first visit. Search can open a completed Card without turning its column back on.
  Display choices are saved per browser.
- **Overview decisions:** A count and link to the decision queue on Overview.
- **Layouts:** Kanban shows lanes. List shows menus, cards and slices in full-width rows. On a phone, Kanban has a column selector.
- **Dependency map:** A separate canvas joins prerequisites to their successors across menus. Completed and archived work stays visible when it is connected to the plan. Focus on one plan to keep its entire connected set. Open a node for the original work item.
- **Card face:** ID, priority, column and actions at the top. The column selector lists every destination and
  says why a move is blocked. The check count and coloured meter stay on one line. Work item types have coloured
  top bars, not type badges. Compact hides the brief.
- **Work details:** Menu, Card and Slice open in a large modal with the same frame. A Menu shows the rendered
  document read from disk. Open its cards and slices in that modal and use Back or Escape to return.
- **Kitchen activity:** Overview keeps cook activity, independent check history and today’s numbers. Verify shows detailed card checks and evidence.
- **An open card.** Its title, lane and compact metadata stay at the top and its actions at the foot. The
  first description paragraph leads into **Done when**, with numbered checks, the outcome, how many checks passed, and a segment
  for each check. Open a row for the command, its reported output, or the reason it needs your eyes, plus any
  claim, evidence or signed verdict. Proposed checks have Approve, Edit and Reject, and you can add your own
  check here. The full description, Card properties, other suggestions and Card history are below.
  The tile counts the automatic checks as they pass, even before landing. **Awaiting landing** means no
  one needs to sign off those checks; the display records their verdicts automatically when the candidate lands.

A cook is done when its pass event exists or every task on its list is done. Quiet for over 10 minutes it is
stuck, and after an hour its session has ended: an ended cook never reads as stuck. A stuck event stops counting
once the cook's list is written after it, as when a fresh cook takes the station over, or once an hour passes
with no change: that cook has retired, so it has ended. A role named without a digit, such as `coordinator`, is
idle instead. A list written by hand with `items` in place of `tasks` reads the same.
A source the board cannot read shows as Missing in its part, naming the file, never as zero or nothing.

## What you do

| Key | What it does |
|---|---|
| `/` | Puts the keyboard in the search. |
| A card's id | Typed anywhere (PS-12 or PS12), jumps to the card and flashes it (BOARD-7). |
| `n` | Adds an idea: a title, then your words (Enter goes from one to the other, Cmd+Enter adds it). |
| Enter | Opens the card. Escape closes it. |
| `[` `]` | Move the card a lane left or right, on the board or in an open card. |
| Arrows, Home, End | Move between cards. |

Or drag a card to any lane, or choose **Move to** in its More menu. A typed id takes its keys from the display, so a
digit in it never opens another module; an id starting with N is reached from the search. In an open card: edit
your words, add a check, set the priority and size under **Card properties**, or split the card in two. A split
divides your words between this card and a new one in the same area. The new card starts in Ideas and both card
histories show the split. The checks stay with this card. Undoing a split from History puts this card's words
back and archives the new card, since a card is never deleted.

History shows the latest three board changes with event badges. **Show all** groups every change by date.
The card ID, title and change are separate; **Details** reveals exact timestamps and a check's before and after
commands without putting the full command in the timeline.
Undo takes a change back and leaves the rest of the card as it is, so changes undo in any order unless a later
one changed the same thing: then it names that change as its row reads, and that one goes first. An undo reads
"Undid: …" with Put back beside it, yours too, so a mis-click can be taken back; a put back reads "Put back: …",
and the change is in force again, with its Undo. The "n new" on History counts only the executive chef's rows.

The rules are `core/cards`', and a refused move says why. Ready needs at least one check. On an idea, **Approve**
accepts every proposed check and moves it to Ready in one signed write; moving an idea to Ready on the board does
the same. Removing a check needs the chef's token, so the board does not offer it.

When a Review card's automatic checks have not started, **Done when** says **Waiting for independent checks**.
Published checks show **Queued**, **Running**, **Passed** or **Failed** only for the exact command on the card.
You can **Pass** a look check or **Fail** it with a note once the automatic checks are signed as passed.
**Ready for executive chef** means every check is signed as passed and no matching command is running or failed.
The executive chef moves the card to Done unless they worked on it, in which case it waits on you.
A passing command report does not replace a signed verdict.

Checks carry their metric: a command first, and you look only where no command can (CARD-7). A card has at most
one check you look at, kept last, and it says why no command can prove it; your own check or an edited one with
no command asks for that reason, and a second one is refused, naming the rule. Kept last means numbered last
too: a look check that a newer check would follow takes the next number, so a1, a2, a3 read in order. Waiting on
you says how many checks wait on your eyes.

Each press is one write and one commit (CARD-1). **Approve idea** leaves the card in Ideas and its proposed checks
alone. Move it to Ready separately after accepting a check. New card also offers Bug and Security, with an issue,
proposed fix and optional screenshot URLs. Writes show at once, before the next read of the cards (BOARD-10).

The open card is in the address (`#board/PS-12`): a link opens it, and Back closes it.

## Sources

Read every 5 s, measure.ts every 60 s. Commands are allowlisted and run from the repo root with no shell:

| Part | Source |
|---|---|
| menus | `<dir>/menus/<ID>-<name>.md`, the `board-menus` command; the menu's `cards` field names its stable Card and Slice IDs |
| cards | `<dir>/<area>/cards/*.md`, the `cards` command (shared with verify) |
| verification | `.scratch/orchestration/verification/status.json`, read-only independent check progress; an absent record is pending |
| cooks | `[paths.shared] todos` (default `work/todos/`), the `agents-todos` command; `<events>/*.json`, each file's name, modified time and `result`, printed by `bun -e` (`board-events`) |
| lane verdicts | `[paths.shared] trail`, the `trail` command; `find <lanes> -mindepth 2 -maxdepth 2 -name verdict.md -exec grep -H --null -m 1 "" {} +` (`board-lanes`). A verdict file that lane rows cite in their evidence is the verdict of the slices those rows name |
| names in words | `find <briefs> -maxdepth 1 -name "*.md" -exec grep -H --null -m 1 "" {} +` (`board-briefs`), every 30 s: each brief's first line |
| today | the trail, `[paths.shared] faults`, and the `board-measure` command |

No events, lanes or briefs folder is no events, no verdict files and no titles, not a failure.

## Wiring

```ts
import { readShared } from "./core/config";
import { board } from "./modules/board";

const first = board({
  dir: ".plans",
  chef: config.chef,
  // Or leave `line` out: the board draws without the panel beside it.
  line: {
    shared: readShared(config.repo.root),
    events: ".scratch/orchestration/events",
    lanes: ".scratch/orchestration/lanes",
    briefs: ".scratch/orchestration/slices",
    // Or null: the hypotheses then say the kitchen names no measure command.
    measure: ["node", "kitchen/executive-chef/measure.ts", "--json"],
  },
});
// config.modules: ["board", ...]; modules: [first.module, ...]; commands: { ...first.commands, ... }
```

`dash init` wires the board first, without the line. Every write from the page acts as `chef`. Agents never write
through the page: they use `jstack card`.
