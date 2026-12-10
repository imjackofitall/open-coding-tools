---
title: Display
summary: What Chipolata and Chiperus must show in their terminal panes.
swipe: Display
type: contract
status: partial
availability: The native pane ships today. The chef approved the figures; Planned rules do not ship yet.
order: 52
related:
  - README.md
  - api-contract.md
  - ../../docs/chipolata/terminal-design.md
updated: "2026-12-09"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

Start with the parts of the pane. The figures then show how messages, tool activity and status changes use those parts.

## Read the ==pane==

Hover over a part of the pane or focus its row to see what it means.

<div class="annotated" id="read-chip-pane">

<div class="annotated-card">

```terminal
title: A new session ready to take a task
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/launch-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/launch-narrow.ansi }
```

</div>
<div>

| Part | What it shows |
|---|---|
| **Workspace** | The pane name and the folder it works in. |
| **Sign-in** | **Sign-in saved** means a profile is available. **Signed in** means the provider confirmed the connection. |
| **Chat** | Messages and work, or the welcome before the first message. Only the chat scrolls. |
| **Composer** | Your draft. Opening a pane sends nothing. A managed cook has no composer. |
| **Status strip** | The current step and access role. **Ready** means no turn is running. Model and usage stay blank until reported. |
| **Chip** | Ghostty shows her at the right of the strip. Nodeterm leaves that slot empty. |

</div>
</div>

<script>
addEventListener('DOMContentLoaded', () => {
  const pane = document.querySelector('#read-chip-pane');
  const figure = pane.querySelector('figure');
  const notes = [...pane.querySelectorAll('tbody tr')];
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  overlay.classList.add('annot');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.append(overlay);
  let active = -1;
  let maskedGrid;
  const dimmed = new Set();
  const clear = () => {
    if (active < 0) return;
    notes[active].classList.remove('annot-on');
    maskedGrid.style.maskImage = '';
    for (const el of dimmed) el.classList.remove('annot-dim');
    dimmed.clear();
    overlay.replaceChildren();
    active = -1;
  };
  const regions = () => {
    const grid = figure.querySelector('.terminal-size:has(:checked) + .terminal-stage pre');
    const frame = grid.getBoundingClientRect();
    const ch = frame.width / Number(grid.style.getPropertyValue('--cols'));
    const lh = frame.height / Number(grid.style.getPropertyValue('--rows'));
    const chip = grid.querySelector('.terminal-chip').getBoundingClientRect();
    const footer = chip.top;
    const signIn = frame.right - 24 * ch;
    return { grid, frame, boxes: [
      { left: frame.left, right: signIn, top: frame.top, bottom: frame.top + 2 * lh },
      { left: signIn, right: frame.right, top: frame.top, bottom: frame.top + lh },
      { left: frame.left, right: frame.right, top: frame.top + 2 * lh, bottom: footer - 3 * lh },
      { left: frame.left, right: frame.right, top: footer - 2 * lh, bottom: footer - lh },
      { left: frame.left, right: frame.right - 21 * ch, top: footer, bottom: frame.bottom },
      chip,
    ] };
  };
  const show = (i, { grid, frame, boxes } = regions()) => {
    if (i === active) return;
    clear();
    const { left, right, top, bottom } = boxes[i];
    active = i;
    const x = left + scrollX, y = top + scrollY, w = right - left, h = bottom - top;
    const note = notes[i].getBoundingClientRect();
    const start = note.left + scrollX, end = note.top + scrollY + note.height / 2;
    const gutter = Math.min(start, x) - 12;
    overlay.setAttribute('width', document.documentElement.scrollWidth);
    overlay.setAttribute('height', document.documentElement.scrollHeight);
    const solid = 'style="fill:currentColor;stroke:none"';
    const cutout = `<mask id="read-chip-pane-spot" maskUnits="objectBoundingBox" maskContentUnits="objectBoundingBox" x="0" y="0" width="1" height="1" mask-type="alpha"><rect width="1" height="1" ${solid} opacity=".5"/><rect x="${(left - frame.left) / frame.width}" y="${(top - frame.top) / frame.height}" width="${w / frame.width}" height="${h / frame.height}" ${solid}/></mask>`;
    overlay.innerHTML = `<defs>${cutout}</defs><rect x="${x - 2}" y="${y - 2}" width="${w + 4}" height="${h + 4}" rx="5"/><path d="M${start} ${end}H${gutter}V${y + h / 2}H${x - 2}"/><circle cx="${start}" cy="${end}" r="3"/>`;
    maskedGrid = grid;
    grid.style.maskImage = 'url(#read-chip-pane-spot)';
    const row = notes[i];
    row.classList.add('annot-on');
    const path = new Set();
    for (const target of [row, grid]) {
      for (let el = target; el !== document.body; el = el.parentElement) path.add(el);
    }
    for (const el of path) {
      for (const sibling of el.parentElement.children) {
        if (path.has(sibling) || sibling === overlay) continue;
        sibling.classList.add('annot-dim');
        dimmed.add(sibling);
      }
    }
  };
  notes.forEach((row, i) => {
    row.tabIndex = 0;
    row.addEventListener('mouseenter', () => show(i));
    row.addEventListener('focus', () => show(i));
    row.addEventListener('mouseleave', clear);
    row.addEventListener('blur', clear);
  });
  figure.addEventListener('pointermove', e => {
    const view = regions();
    const i = view.boxes.findIndex(r => e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom);
    if (i < 0) clear();
    else show(i, view);
  });
  figure.addEventListener('pointerleave', clear);
  figure.addEventListener('change', clear);
  addEventListener('hashchange', clear);
  addEventListener('resize', clear);
});
</script>

```requirements
title: Launch and layout rules
items:
  - { id: R-DISP-14, when: "a new Ghostty session is ready to take a task", then: "draw sitting Chip at the top left. Put sign-in and help beside her on Wide and below her on Narrow. Show Ready and omit the name of the built-in rules", status: planned, test: launch_matches_tmux_capture }
  - { id: R-DISP-36, when: "the pane draws a header", then: "the top two rows share one background colour, including empty cells", status: planned, test: terminal_figures_are_consistent }
  - { id: R-DISP-4, when: "the pane paints the chat", then: "the default chat background is darker than the header and stays the same on blank rows and after text styling resets", test: blank_chat_rows_are_darker_than_the_header }
  - { id: R-DISP-2, when: "the chat scrolls, the pane resizes or a turn ends", then: "the header stays at the top and the composer stays directly above the strip. Ghostty keeps Chip's slot at the strip's right edge", test: pane_anchors_survive_scroll_resize_and_turn_end }
```

## Her ==replies==

```terminal
title: Chiperus proposes clearer refusal wording
sizes:
  - { name: Wide, cols: 100, rows: 27, src: prototypes/opening-wide.ansi }
  - { name: Narrow, cols: 56, rows: 27, src: prototypes/opening-narrow.ansi }
```

Your message sits on the right in blue. Chiperus replies on the left in a labelled grey bubble; file activity stays outside it. Chipolata's replies remain plain text. This is an example, not a journal entry.

At 60 columns and up, the reply uses at most 72% of the pane width. Below 60 it uses the full chat width. Both bubbles have one cell of side padding. The streaming example uses the full allowed width. The finished reply fits to its longest row when the pane has at least 60 columns.

<details>
<summary>One journal exchange, streaming and finished</summary>

```terminal
title: While the greeting arrives
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/reply-streaming-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/reply-streaming-narrow.ansi }
```

```terminal
title: After the greeting finishes
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/replies-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/replies-narrow.ansi }
```

</details>

<details>
<summary>Markdown edge cases and contrast</summary>

```terminal
title: Every Markdown form in a reply
sizes:
  - { name: Wide, cols: 100, rows: 39, src: prototypes/markdown-wide.ansi }
  - { name: Narrow, cols: 56, rows: 44, src: prototypes/markdown-narrow.ansi }
```

| Part | What you see |
|---|---|
| Words | Both speakers' bubbles wrap at word boundaries. Only a word longer than the available width breaks. Break a bare URL after a slash. |
| Text | Headings are bold without `#`. Bold and italics keep their weight and slant. Inline code is pink and stays together when it fits. |
| Lists and quotes | List continuations line up with the text, not the marker. A quote has a thin grey line on the left and uses softer grey text. |
| Links | The label is blue and underlined. An OSC 8 link lets the terminal open it. |
| Code panel | Inset one cell on the same dark background as the chat. The language label uses softer grey text at the right of the first code row. It gets its own top row only if it does not fit beside the code. Code uses SynthWave ’84. A long line wraps between tokens with `↪` on the continuation. |
| Table panel | Inset one cell on the same dark background as the chat, with thin grey rules and a bold header. A rule sits directly under the header, with `┼` at each column rule. There are no blank padding rows. Size columns to their content. Narrow the widest columns first when the table does not fit. Text wraps inside its own column. |
| Spacing | One blank row between reply blocks and between bubbles. |

Against the bubble's lighter grey, the main text measures 10.48:1, softer grey text 6.95:1, blue links 6.94:1 and inline code 4.87:1. Against the darker panel background, panel text measures at least 12.17:1 and syntax colours at least 8.29:1. Text on the blue bubble measures 8.30:1. The thin grey used for rules and rails is never used for text.

</details>

<details>
<summary>A plain Chipolata reply</summary>

```terminal
title: A reply from Chipolata
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/chipolata-reply-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/chipolata-reply-narrow.ansi }
```

</details>

```requirements
story: As the chef, I want to read Chiperus’s reply separately from my message and her tool activity.
items:
  - { id: R-DISP-41, when: "Chiperus reads and proposes a change before replying", then: "the request, file activity, diff and finished bubble match the opening exchange at both widths", status: planned, test: opening_exchange_matches_approved_prototype }
  - { id: R-DISP-7, when: "Chiperus replies", then: "the reply is a left-aligned bubble in a lighter grey than the chat with her name in bold above it, at most 72% of the pane width at 60 columns and up, with one cell of padding on each side", status: planned, test: her_replies_matches_approved_prototype }
  - { id: R-DISP-8, when: "text in either bubble is longer than a row", then: "the row breaks between words unless a word is longer than the available width, and bare URLs break after slashes", test: every_markdown_form_matches_approved_prototype }
  - { id: R-DISP-9, when: "a reply contains Markdown", then: "headings, emphasis, inline code, lists, quotes and links follow the Her replies table without breaking the bubble fill", test: every_markdown_form_matches_approved_prototype }
  - { id: R-DISP-10, when: "a reply contains fenced code or a table", then: "it is a panel inside the bubble with the colours, wrapping and rules in the Her replies table", test: every_markdown_form_matches_approved_prototype }
  - { id: R-DISP-11, when: "the greeting is still streaming", then: "the partial reply uses the full allowed width shown in the streaming figure", status: planned, test: streaming_bubble_matches_approved_prototype }
  - { id: R-DISP-12, when: "the pane is narrower than 60 columns", then: "a reply uses the full chat width", status: planned, test: her_replies_matches_approved_prototype }
  - { id: R-DISP-30, when: "Chipolata replies in a proposals pane", then: "the plain reply and status strip match the Chipolata figure", status: planned, test: chipolata_reply_matches_tmux_capture }
  - { id: R-DISP-38, when: "prose wraps in the chat", then: "wrapping breaks at spaces unless a token is longer than the available line", status: planned, test: all_terminal_figures_match_approved_designs }
  - { id: R-DISP-13, when: "a turn shows progress, tool activity, a diff, a grant, a checklist, a notice or a refusal", then: "each stays outside the reply bubble, in the part of the pane shown in its figure", status: planned, test: all_terminal_figures_match_approved_designs }
```

## Know when to ==act==

**Refusal:** Chipolata cannot finish because **Choose a time** is still open. The light red card puts the reason and next step together, above the checklist that explains the block.

```terminal
title: Finishing is blocked by an open checklist item
sizes:
  - { name: Wide, cols: 100, rows: 27, src: prototypes/refusal-card-wide.ansi }
  - { name: Narrow, cols: 56, rows: 28, src: prototypes/refusal-card-narrow.ansi }
```

A question asks you to choose. A sign-in notice asks you to connect ChatGPT. A refusal blocks the action until its condition changes.

<details>
<summary>Question and sign-in variants</summary>

```terminal
title: A question that asks for a decision
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/questions-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/questions-narrow.ansi }
```

```terminal
title: Waiting for sign-in
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/needs-you-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/needs-you-narrow.ansi }
```

</details>

<details>
<summary>Checklist states before a refusal</summary>

```terminal
title: Working with one checklist item still open
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/working-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/working-narrow.ansi }
```

```terminal
title: The full checklist behind the status summary
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/checklist-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/checklist-narrow.ansi }
```

</details>

<details>
<summary>Refusal contrast</summary>

The card text measures 7.93:1 against the light red fill. The raised edge measures 3.52:1 against the card and 3.30:1 against the chat.

</details>

```requirements
story: As the chef, I want to know why the pane is waiting and what I can do next.
items:
  - { id: R-DISP-35, when: "an action is refused", then: "the title, reason and recovery instruction sit together in one light red card with a contrasting raised edge", status: planned, test: refusal_card_matches_approved_prototype }
  - { id: R-DISP-21, when: "Chiperus asks the chef to decide", then: "the strip names the decision beside the amber question mark and the question card lists the choices", status: planned, test: questions_matches_tmux_capture }
  - { id: R-DISP-27, when: "Chipolata needs sign-in", then: "the strip says Sign in to ChatGPT beside the amber question mark, and the notice shows how to connect", status: planned, test: needs_you_matches_tmux_capture }
  - { id: R-DISP-24, when: "a task has a checklist", then: "the summary and full list match the checklist figure", status: planned, test: checklist_matches_tmux_capture }
```

## See what Chiperus ==used==

**Read**, **Searched**, **Listed** and **Loaded** name their targets. A search shows the query and the folder. **Planned**, **Recorded** and **Ran** are rows of the same kind: a trail entry says what was planned or recorded and why, and a command shows how it exited. Every action is one badged row in one block, with no blank lines between and no closing full stop.

```terminal
title: Finding the refusal guide and recording its path
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/chef-tools-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/chef-tools-narrow.ansi }
```

**Created** and **Edited** mean a scoped cook wrote to its station. **Proposed** means the changes were not written to the workspace. Chiperus may record decisions in the kitchen but does not edit workspace files.

<details>
<summary>Saved edits and an unsaved proposal</summary>

```terminal
title: Files created and edited with scoped access
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/edits-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/edits-narrow.ansi }
```

```terminal
title: A proposed change in review
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/proposals-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/proposals-narrow.ansi }
```

</details>

<details>
<summary>Cook file activity, grants and checks</summary>

```terminal
title: File activity in a cook's pane
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/activity-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/activity-narrow.ansi }
```

```terminal
title: Checks and grants
sizes:
  - { name: Wide, cols: 100, rows: 30, src: prototypes/checks-wide.ansi }
  - { name: Narrow, cols: 56, rows: 30, src: prototypes/checks-narrow.ansi }
```

A grant shows what a cook can change. A check shows the command, the result and the relevant output.

</details>

```requirements
story: As the chef, I want to tell what was read, saved, proposed and checked without opening a separate log.
items:
  - { id: R-DISP-18, when: "the pane renders recorded file activity", then: "Read, Searched, Listed and Loaded show the stored target beside the corresponding badge, as in the file activity figure", status: planned, test: activity_matches_tmux_capture }
  - { id: R-DISP-19, when: "Chipolata creates or edits a file with scoped access", then: "the badges, counts and diffs match the edits figure", status: planned, test: edits_matches_tmux_capture }
  - { id: R-DISP-20, when: "Chipolata shows a guard, check, grant or command output", then: "each block matches the checks and grants figure", status: planned, test: checks_matches_tmux_capture }
  - { id: R-DISP-31, when: "Chipolata proposes a change for review", then: "the badge, counts and review match the proposal figure", status: planned, test: proposals_matches_tmux_capture }
  - { id: R-DISP-32, when: "Chiperus successfully reads a file or searches a folder", then: "the journal records the file path or the search query and folder", status: planned, test: chef_journal_records_tool_targets }
  - { id: R-DISP-33, when: "a tool call is displayed", then: "the row names its target without trailing sentence punctuation and uses the same badge and layout as other rows of its kind", status: planned, test: chef_tools_matches_tmux_capture }
  - { id: R-DISP-34, when: "Chiperus's pane renders recorded tool activity", then: "it shows each recorded action and target as in the Chiperus tool example, the trail entry and any command included, each as a badged row in the same block as the file rows; a record with no card names only its decision", status: planned, test: chef_tools_matches_tmux_capture }
```

## Follow a ==turn==

### The status ==strip==

The first segment tells you what is happening now or what you need to do. The access role beside it tells you what the pane is allowed to do.

| Status | When it appears |
|---|---|
| **Ready** in grey | Nothing is running. The pane is waiting for a message. |
| **⠹ Choosing a time** in lilac | A turn is running. Name the step and its target, if it has one. **⠹ Thinking** is for reasoning before a step is known. |
| **? Choose a guide** on amber | The turn is waiting for you. Name the action it needs. |
| **✓ Done** in green | The task finished. |
| **✓ Checks passed** in green | A managed cook passed its checks. Chiperus takes the hand-in from here. The card has not landed. |
| **✗ Stopped: check failed** on light red | The task stopped. Give the reason. |

Chiperus's own strip also counts the cooks: **2 working · 1 needs you · 0 parked**. These counts describe the cooks, not Chiperus's turn.

<details>
<summary>A completed task and a failed check</summary>

```terminal
title: A task finished
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/done-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/done-narrow.ansi }
```

```terminal
title: A task stopped by a failed check
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/stopped-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/stopped-narrow.ansi }
```

```requirements
title: Completion and failure rules
items:
  - { id: R-DISP-43, when: "the task finishes", then: "the strip says ✓ Done in green, or ✓ Checks passed for a managed cook whose work still needs to land", status: planned, test: done_matches_tmux_capture }
  - { id: R-DISP-44, when: "the task stops before completion", then: "the strip shows ✗ Stopped and names the reason on a light red background", status: planned, test: stopped_matches_tmux_capture }
```

</details>

```requirements
title: Status and usage rules
items:
  - { id: R-DISP-15, when: "Chipolata is working on a task", then: "the strip starts with the lilac spinner, followed by the current step and its target when known. It never says just Working", status: planned, test: working_matches_tmux_capture }
  - { id: R-DISP-42, when: "a figure shows a status", then: "the first segment uses the label, glyph and colour for its state in the status table. Chiperus shows the working, waiting and parked cook counts together", test: terminal_figures_are_consistent }
  - { id: R-DISP-37, when: "a turn has recorded usage", then: "show the access role, model, context, token count and estimated cost. The meter ends at column 78 on strip row 1 on Wide and column 55 on strip row 3 on Narrow", status: planned, test: terminal_figures_are_consistent }
```

<details>
<summary>Thinking, queued messages and failed sends</summary>

The provider does not show its reasoning. The strip is the only thinking cue.

```terminal
title: Thinking before a reply
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/thinking-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/thinking-narrow.ansi }
```

```terminal
title: A message waiting while a turn runs
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/pending-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/pending-narrow.ansi }
```

```terminal
title: A failed send keeps the message
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/pending-error-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/pending-error-narrow.ansi }
```

```requirements
title: Thinking and send rules
items:
  - { id: R-DISP-25, when: "Chiperus is thinking before a reply", then: "the strip shows ⠹ Thinking and the chat shows no private reasoning", status: planned, test: thinking_matches_tmux_capture }
  - { id: R-DISP-22, when: "a second message is queued during a turn", then: "a separate pending bubble shows the message and the send-now shortcut", status: planned, test: pending_matches_tmux_capture }
  - { id: R-DISP-23, when: "sending the queued message fails", then: "the pending bubble keeps the message and displays the send error", status: planned, test: pending_error_matches_tmux_capture }
```

</details>

<details>
<summary>A scoped cook</summary>

**Scoped** is an access label, not a work state. The pane can stay open after [hand-in](managed-hand-in.md).

```terminal
title: A cook working with scoped access
sizes:
  - { name: Wide, cols: 100, rows: 22, src: prototypes/scoped-wide.ansi }
  - { name: Narrow, cols: 56, rows: 22, src: prototypes/scoped-narrow.ansi }
```

```requirements
title: Scoped pane rules
items:
  - { id: R-DISP-28, when: "a scoped cook opens its pane", then: "the strip shows Scoped and there is no composer. Narrow reserves the meter row before the first model call so Chip stays in place when usage appears", test: scoped_matches_tmux_capture }
```

</details>

<details>
<summary>Chip in Ghostty and Nodeterm</summary>

Chip walks while a turn runs. She sleeps after 30 seconds idle and wakes when you type.

```requirements
title: Mascot rules
items:
  - { id: R-DISP-1, when: "the strip is redrawn without a change of pose", then: "Ghostty keeps Chip's current image rather than uploading or placing it again", test: repainting_footer_text_leaves_the_ghostty_image_alone }
  - { id: R-DISP-3, when: "a Ghostty pane has been idle for 30 seconds with REDUCE_MOTION=1", then: "Chip switches to a still sleep pose and stays still until activity resumes", test: reduced_motion_still_switches_to_a_static_sleep_pose }
  - { id: R-DISP-5, when: "Nodeterm is the only terminal attached to the session", then: "Chipolata emits no mascot images or private-use glyphs", test: nodeterm_frame_reserves_an_empty_mascot_slot }
  - { id: R-DISP-6, when: "Ghostty or Nodeterm displays the pane", then: "Ghostty draws Chip in the strip's bottom-right slot. When only Nodeterm is attached, that slot is empty", test: "attached_ghostty_gets_tmux_wrapped_chip_frames; nodeterm_frame_reserves_an_empty_mascot_slot" }
```

</details>

<details>
<summary>Keyboard and command reference</summary>

See [sessions](../../docs/chipolata/sessions.md) for starting and resuming work, and [reviewing work](../../docs/chipolata/work.md) for reading and approving a patch.

**Keys**

| Key | Does |
|---|---|
| Enter | Send a new message. In Nodeterm, Enter during a turn steers that turn. |
| ⌘Enter | Steer the running turn. Keep the draft until the steer is accepted. |
| Alt+Enter | Add a line. |
| Ctrl+C | Cancel the turn. Files already saved stay saved. |
| Wheel, Page Up, Page Down | Scroll the chat only. |
| Drag | Select chat text. Copy on release where the terminal supports it. |
| Tab | Complete a slash command. |

**Commands**

| Input | Result |
|---|---|
| Plain text; `/job TASK` | Start the same supervised task. Neither grants more access. |
| `/todo` | Show the task checklist. It is not a check result. |
| `/read PATH[:FIRST[-LAST]]`; `/ls [PATH]`; `/search TEXT` | Read file lines and anchors, list files or find literal matches. In proposal scope, these read the pinned base. |
| `/run COMMAND` | Run the entered command against the live checkout under confinement. Its output grants no access or approval and is not candidate evidence. |
| `/rules [PATH]`; `/skills [NAME]` | Show applicable rules or visible skills. Neither can grant more access. |
| `/grant`; `/status` | Show scope and checks, or model, usage and review details. The normal diff omits candidate IDs and detailed paths. |
| `/auth` | Connect the Chipolata Codex profile. Sign-in grants no workspace access. |
| `/apply`; `/apply ID` | Reopen the patch, or approve the exact displayed ID under the [approval contract](api-contract.md#standalone-approval-and-receipt). |
| `/log CHECK [stdout\|stderr [FIRST[-LAST]]]` | Show a check log for the current review. The default is the first 20 lines of stdout; a request can show at most 80 lines. |
| `/help`; `/quit` | List commands, or close the pane, stop its child processes and restore the terminal. |

</details>

## Lock the ==screens==

Changing an approved figure requires the chef's approval.

```requirements
title: Figure sizes, coverage and exact matches
items:
  - { id: R-DISP-40, when: "a figure shows chat content", then: "each width uses 22 rows unless the content needs more. A taller pane uses exactly the rows needed plus one blank chat row before the first message. No pane cuts content or leaves more than one leading blank chat row", test: terminal_figures_are_consistent }
  - { id: R-DISP-29, when: "the display adds a kind of message or file action", then: "a figure and a named lock cover it on Wide and Narrow", test: every_chat_variant_has_a_locked_screen }
  - { id: R-DISP-39, when: "the pane draws an approved example at Wide or Narrow", then: "each character, colour, text style and link matches the figure, as do Chip's activity state and slot", status: planned, test: all_terminal_figures_match_approved_designs }
```
