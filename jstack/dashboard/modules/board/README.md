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

It is drawn as Play Pen's Board prototypes draw it (`specifications/play-pen/prototypes/kanban.html`, `list.html`
and `dependency-map.html`), and Play Pen shows this Board itself, alone at `/embed/board`.

- **Command bar:** Search (`/`), Filters, View, Done, History and New card, on every layout. View holds Kanban,
  List and Dependency map, then Sort and Compact. On the map, Plan focuses on one menu.
  Done is visible on a first visit. Search can open a completed Card without turning its column back on.
  Display choices are saved per browser.
- **Layouts:** Kanban shows each lane as a well of cards. List shows each menu as a well of rows: the menu, its cards
  and every card's slices, each with its kind's colour down its left edge (orange menu, green card, blue slice). A card
  row has the face's priority badge, what the card is for under its title, its checks, column selector and More, and
  names prerequisites not yet Done; a slice row says what its cook is doing. Cards on no menu sit in a last well. On a
  phone, Kanban has a column selector.
- **Dependency map:** One well with a row per menu. Every card a menu lists sits in that menu's row, as its Kanban
  face, one column to the right of the last card it depends on, ranked across menus; arrows join prerequisites to
  their successors. A dependency no menu lists sits in an On no menu row, or under Not found as a dashed red card when it has no card file; a cycle shares one column
  and is marked. Select a card to highlight what it depends on and what depends on it. Completed and archived work
  stays until Done is off: then finished cards and their arrows leave the map and the rest keep their places. Plan
  keeps one menu and every card linked to it. Open a card for the original work item. Filters, Sort and Compact
  choose cards for the lanes and the list, so the map does not offer them.
- **Card face:** ID, priority and state (such as Idea ▾) share the top line, and More sits at the end of the title.
  The priority is a coloured badge with an icon and a word, as Linear and Jira show it: P0 Urgent in red, P1 High in
  orange, P2 Medium in yellow, P3 Low in grey. While it is only proposed in the card's words, the same badge is
  outlined: its colour on the edge and icon, on the card's paper. A card with no priority shows a faint dashed mark
  where the badge goes. The same badge heads the List row, the map's face and the open card, where no priority reads
  as a faint No priority. On a face and in the open card the badge is a button, as in Linear: it opens Urgent, High,
  Medium, Low and No priority, each with its icon, and the one you choose is set; read only, each says so. At Play
  Pen's pane size the top line holds for every priority; the map's columns are wide enough for it too. The state
  opens a list of every destination and says why
  a move is blocked. Under the title comes what the card is for (the first prose paragraph of its words, as the open
  card leads with it, never a line that only proposes a priority), in two lines, or one in Compact; then its menu,
  the cards it is still blocked by, its checks (the count and a dot per check on one line), and each slice's cook as
  the model's mascot and the slice. A card with no cook on the line names who holds it, by name, and a card no one
  holds says nothing there; a face never shows its area. Work item types have coloured top bars, not type badges.
  A menu's state is a plain label, since its cards decide it. Compact, on until you turn it off, hides the size.
- **Work details:** Menu, Card and Slice open in a large modal with the same frame. A Menu shows the rendered
  document read from disk. Open its cards and slices in that modal and use Back or Escape to return.
- **Kitchen activity:** Overview keeps cook activity, independent check history and today’s numbers. Verify shows detailed card checks and evidence.
- **An open card** is laid out as Jira's and Linear's issue views are (`specifications/play-pen/prototypes/card.html`).
  Its ID, priority badge, state and title stay at the top and its actions at the foot. The description is shown, not
  folded: what the card is for first, then its Problem, Outcome and Scope, each under its own small heading, then the
  rest as written. It never repeats a line that only proposes a priority, which the badge says, or its own list of
  slices. Then **Done when**: each check on one line, its requirement a chip after its words, its state, and how it
  is checked with its evidence in words. **Show evidence and command** opens the full evidence, any reported output
  and the command in place. Proposed checks have Approve, Edit and Reject, and you can add your own check here.
  Then the slices, each naming who works it and what it is doing, other suggestions, and **Show history**, which
  opens every event in place. Beside it, or under the title in a pane under 900 px, **Details**: state, priority,
  who has it, what blocks it and how many checks passed are always there, and Menu, Size, Owner, Area, Created and
  Updated under **Show more**. A field with no value is left out. Nothing is more than one click deep.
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
your words, add a check, set the priority and size under **Details**, or split the card in two. A split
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
