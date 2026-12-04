---
title: Chipolata
nav: Overview
section: chipolata
summary: A terminal coding assistant for Apple Silicon Macs. This reference covers how Chipolata’s interface uses colour, type and layout.
order: 0
---

Chipolata uses Codex with a ChatGPT subscription. She starts read-only. See [install and launch](https://github.com/imjackofitall/open-coding-tools/blob/main/chipolata/README.md#install) to try the interactive preview.

## Design tokens

Make chat readable before adding colour. The default is light ink on dark paper. Position, weight and labels establish hierarchy; colour reinforces it.

`tui.ts` in the [Chipolata source](https://github.com/imjackofitall/open-coding-tools/tree/main/chipolata) maps [Sketchbook dark](https://github.com/imjackofitall/open-coding-tools/blob/main/packages/design/kit/terminal.ts) to the roles below. Pick a role, not a raw RGB value. Code and diffs keep their SynthWave ’84 palette so syntax and edit direction stay distinct from app state.

| Token | Sketchbook source | Use |
|---|---|---|
| `surface` | Dark paper | Header, footer, editor, pending bubble and inset cards. |
| `raised` | Paper shade | Sent messages, notices and checklists. A change in depth, not hue. |
| `selection` | Ink faint | Slate fill, paired with `text`. Visible on both chat surfaces. |
| `shadow` | Paper deep | One-cell offset under a bubble. Decorative only. |
| `text`, `quiet` | Ink, ink soft | Content and values; secondary labels and paths. Bold only at an entry point or to separate a filename from its path. |
| `edge` | Ink faint | Rails, dividers and empty meters. Never use it for text. |
| `action` | Lilac | The next action: composer marker, command, send-now hint or active task. |
| `link` | Sky | Links only. Blue never fills a chat message. |
| `success` | Mint | Confirmed or complete: ready, signed in, saved, passed or checked off. |
| `danger` | Rose | Refused, failed, needs attention, or context at 80% and above. |
| `onAccent` | Ink on pastel | Dark lettering on a filled badge. Never use it on dark paper. |

## Components

The atoms are foreground, background, paint, badge and cell padding. Compose them in the existing recipes rather than adding another card style.

| Recipe | Shape and behaviour |
|---|---|
| **Message** | Authored chat is right-aligned in a neutral bubble labelled **You**. Replies are left-aligned on the transcript. The pending message uses the same bubble, one step quieter, in the pinned area. Its one hint is **⌘Enter Send now**; an error replaces that hint. |
| **Notice** | A left-aligned raised bubble. Lead with the reason; colour small **Refused**, anchor and **Next** badges differently so they scan in order. Put the way forward in the notice, not in another message. |
| **Inset card** | One subdued left edge for `/grant`, verification and file changes. Routine reads get a plain verb and bold filename, not a filled badge. Changes get the compact success badge and signed line counts. |
| **Checklist** | Raised inset with a rounded frame when it fits. The next item is bold with `›`; completed items have `✓`. Short panes keep a compact preview. |
| **Composer and strip** | Two rules contain input. One activity label leads the strip; model, context and total tokens stay quieter. Drop the context meter before the counts. Chip has her own slot beyond a divider. |

Use words or symbols as well as colour. Keep text at 4.5:1 contrast on its actual surface. Check a normal pane and a narrow pane in Nodeterm; do not fix a contrast problem by adding another label.
