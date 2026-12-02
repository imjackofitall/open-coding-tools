---
title: Board
summary: The display's first screen. What waits on you, every card in its lane, and beside them each cook, each lane verdict and what changed today.
---
# board

Agents guide, humans decide. The board is the display's first screen, on makersketch's Board, and where the human
does the thinking: ideas, what done means, and sign-off. Every kitchen's `dash.config.ts` lists it first, or second
after Health, so the display opens on it or one key from it. Every card is one markdown file, `<dir>/<area>/cards/<ID>.md`, in the format `core/cards`
sets out. This module lays the cards out, posts the human's changes and reads the kitchen line beside them; the
card reader, the rules and the writes are `core/cards`'.

Menus are the documents in `<dir>/menus/`. They stay in Ideas until the Description is approved and an implementation
is written, then in Review until you approve it. An approved menu is Ready until work starts, Doing while its cards
are underway, and Done only when every card is Done. Approve the document, not the tile.

## What it shows

- **The top bar**, one row from 1280 px wide: search (`/` puts the keyboard in it, Esc clears it, Enter on a
  work item's ID jumps to it), the Menu and Area filters and **Needs me**, Sort (priority, last changed, for you,
  title, size, id), **Compact** (on at first), **Done** (off at first) and
  **List**, then **New idea**. The browser keeps every choice; the search lasts the tab.
- **Waiting on you**, above the lanes, never a lane: a menu awaiting implementation approval, each card in Review (to mark Done), a claimed
  check to sign off, with a suggestion to answer, an idea with a check (to mark Ready), or an idea an agent
  proposed that you have not given a priority (to refine or approve). One sentence says it all ("Mark 1 card
  Done, sign off 2 checks and answer 1 suggestion"), then one line a card: what it wants of you, its title, its id
  last. The lines wrap into columns, none cut off; past four, "Show all" lists the rest, so the lanes start on the
  first screen. The card itself is drawn only in its own lane, with "n for you" on its head. With none, it says
  so in words (BOARD-1).
- **Five lanes**, each as wide as the next: Ideas, Ready, Doing, Review, and Done while its toggle is on (or a
  search or a jump finds a done card). Ready and Done are the human's gates. In a lane P0 is on top, then P1 to
  P3, then cards with no priority, unless Sort says otherwise (BOARD-5). A long lane scrolls on its own, so it
  never pushes the rest of the board below the fold. No page heading, no key hint and no sheet drawn round the
  board, as makersketch has none: the side list names the page, and the keys are below.
- **A card**: its id, its priority and "n for you" on its head. While the pointer or the keyboard is on it, a tab
  on its top edge holds a More menu (Copy id, Copy path) and its lane, ‹ [Review ▾] ›, whose badge lists the other
  lanes and whose arrows move it one along (a narrow lane drops the arrows); a touch screen always shows them at
  the head's end. A priority the executive chef proposed in the card's words ("Proposed priority: P1") shows
  dashed, its tip saying proposed, until you set one. Its whole title. While an agent works it (Doing or Review),
  a **Live** line made only from records, in words: its cook (the to-do list named for the card), its independent
  check, else what its claims say, then the last step
  its log verbs wrote, a check or suggestion never named by its id (BOARD-6). Its checks as segments, passed,
  claimed or failed; proposed checks are counted in "n for you" instead. Who is on it. With Compact off, the first
  paragraph of its words and its checks.
- **Work in progress**, beside the lanes: active cooks and check issues first. Coordinator activity, earlier results
  and today’s numbers are folded away. A cook on a menu slice links to that slice by its title and names its parent card.
  Each cook shows its state and last change in local time. Checks show the latest verdict and commit for each
  slice, with the name first, not the code. The panel scrolls beside the lanes from 1360 px wide and sits below
  them on narrower screens.
- **The list**, only by the List switch: expand a menu to see its cards, then expand a card to see its slices.
  Cards without a menu still appear by lane.
  Open a menu, card or slice to see its details beside the lanes. A card waiting on dependencies stays inside
  its menu until it can move to Ready. Slices never have their own lane.
- **An open card.** Its id and title stay at the top and its actions at the foot; only what is between scrolls,
  inside the card's frame. Done when comes first: each check, what holds it (a test or law that runs by itself,
  or you look when nothing automatic can), the agent's claim with its evidence, and your verdict. Under them, the
  checks an agent proposes, each with Approve, Edit and Reject. Then your words, other suggestions to accept or
  reject, and the log.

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

Or drag a card to any lane, or use its ‹ [lane ▾] › control. A typed id takes its keys from the display, so a
digit in it never opens another module; an id starting with N is reached from the search. In an open card: edit
your words, add a check, set the priority, change the agent's estimate of its size, or split the card in two. A split divides your words between
this card and a new one in the same area; the new card starts in Ideas, and both logs say so. The checks stay
with this card. Undoing a split from History puts this card's words back and archives the new card, since a card
is never deleted.

History lists what the executive chef changed on the board for you, and each Undo you pressed, newest first, in
words: each card by its title and each suggestion or check by its text (the commit sits in the tooltip). A row
says what changed: a new title with the old one, a check's metric before and after, a split or a merge once.
Undo takes a change back and leaves the rest of the card as it is, so changes undo in any order unless a later
one changed the same thing: then it names that change as its row reads, and that one goes first. An undo reads
"Undid: …" with Put back beside it, yours too, so a mis-click can be taken back; a put back reads "Put back: …",
and the change is in force again, with its Undo. The "n new" on History counts only the executive chef's rows.

The rules are `core/cards`', and a refused move says why: a card goes to Ready only with at least one check, and
to Done only when you have passed every check. On an idea, one **Approve** accepts every check proposed for it
and moves it to Ready, in one write you sign ("Approve: accept the 5 checks and move to Ready"); moving an idea
to Ready on the board approves it the same way. Agents write the checks; "Add your own check" under them is
there for the rare one they missed. You pass or fail a check on the Verify page. Removing a check needs the
owner token, so the board does not offer it.

Checks carry their metric: a command first, and you look only where no command can (CARD-7). A card has at most
one check you look at, kept last, and it says why no command can prove it; your own check or an edited one with
no command asks for that reason, and a second one is refused, naming the rule. Kept last means numbered last
too: a look check that a newer check would follow takes the next number, so a1, a2, a3 read in order. Waiting on
you says how many checks wait on your eyes.

Each press is one write and one commit, however many steps it takes: an approval of five checks, an edit of the
title and the words, a split's two cards (CARD-1). The board draws what a write returned at once, never waiting
for the next read of the cards (BOARD-10).

The open card is in the address (`#board/PS-12`): a link opens it, and Back closes it.

## Sources

Read every 5 s, measure.ts every 60 s, each through an allowlisted command run from the repo root with no shell:

| Part | Source |
|---|---|
| menus | `<dir>/menus/<ID>-<name>.md`, the `board-menus` command; the menu's `cards` field names its stable Card and Slice IDs |
| cards | `<dir>/<area>/cards/*.md`, the `cards` command (shared with verify) |
| cooks | `[paths.shared] todos` (default `work/todos/`), the `agents-todos` command; `<events>/*.json`, each file's name, modified time and `result`, printed by `node -e` (`board-events`) |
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
