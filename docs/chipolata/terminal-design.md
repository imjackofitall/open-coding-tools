---
title: Terminal design
summary: Sketchbook colours and reusable components for the Chipolata terminal.
order: 50
---

## Design tokens

Make chat readable before adding colour. The default is light ink on dark paper. Position, weight and labels establish hierarchy; colour reinforces it.

`tui.ts` in the [Chipolata source](https://github.com/imjackofitall/open-coding-tools/tree/main/chipolata) maps [Sketchbook dark](https://github.com/imjackofitall/open-coding-tools/blob/main/packages/design/kit/terminal.ts) to the roles below. Pick a role, not a raw RGB value. Code and diffs keep their SynthWave ’84 palette so syntax and edit direction stay distinct from app state.

| Token | Sketchbook source | Use |
|---|---|---|
| `surface` | Dark paper | Header, footer, editor, pending bubble and inset cards. |
| `raised` | Paper shade | Notices and checklists. A change in depth, not hue. |
| `selection` | Ink faint | Slate fill, paired with `text`. Visible on both chat surfaces. |
| `shadow` | Paper deep | One-cell offset under a bubble. Decorative only. |
| `text`, `quiet` | Ink, ink soft | Content and values; secondary labels and paths. Bold only at an entry point or to separate a filename from its path. |
| `edge` | Ink faint | Rails, dividers and empty meters. Never use it for text. |
| `action` | Lilac | The next action: composer marker, command, send-now hint or active task. |
| `chat`, `link` | Sky | Sent user messages and links. Replies and pending text stay neutral. |
| `read` | Lilac | The Read label and filename; paths stay quieter. |
| `success` | Mint | Confirmed or complete: ready, signed in, saved, passed or checked off. |
| `danger` | Rose | Refused, failed, needs attention, or context at 80% and above. |
| `onAccent` | Ink on pastel | Dark lettering on a filled badge. Never use it on dark paper. |

## Components

The atoms are foreground, background, paint, badge and cell padding. Compose them in the existing recipes rather than adding another card style.

| Recipe | Shape and behaviour |
|---|---|
| **Message** | Sent chat is right-aligned in a blue bubble labelled **You**. Replies are left-aligned and unfilled. Pending messages have a dark fill and one hint: **⌘Enter Send now**. An error replaces the hint. |
| **Notice** | A left-aligned bubble with a neutral fill. A refusal uses rose for the reason and the drop shadow, quiet ink for anchors, and lilac for the next step. Put the way forward in the card, not in another message. |
| **Inset card** | One subdued left edge for `/grant`, verification and file changes. Reads get a lilac verb and filename, without a card. Changes get the mint badge and signed line counts. |
| **Turn result** | Mint for a pass, rose for a failure and quiet ink when checks didn’t run. The change summary uses the same green additions and red removals as each diff. |
| **Checklist** | Raised inset with a rounded frame when it fits. The next item is bold with `›`; completed items have `✓`. Short panes keep a compact preview. |
| **Composer and strip** | Two rules contain input. One activity label leads the strip; model, context and total tokens stay quieter. Room for progress is reserved so finishing a turn doesn’t move the composer. Chip has her own slot beyond a divider. |

Managed jstack cooks use a two-row footer with no composer. Chip stays fixed at the bottom right during sign-in, work and hand-in. The estimate appears beside the scope without a label, for example `Scoped · US$0.27`.
Use words or symbols as well as colour. Keep text at 4.5:1 contrast on its actual surface. Check a normal pane and a narrow pane in Nodeterm; do not fix a contrast problem by adding another label.
