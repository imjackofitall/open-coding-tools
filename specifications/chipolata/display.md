---
title: Display
summary: The terminal pane Chipolata runs in, its parts, keys and commands.
swipe: Display
type: contract
status: shipped
availability: Shipped in the native app. Screenshots taken in Ghostty on 7 Dec 2026.
order: 52
related:
  - README.md
  - api-contract.md
  - ../../docs/chipolata/terminal-design.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## A new ==session==

<figure>
  <picture class="shot sk"><img src="screenshots/launch.webp" width="2096" height="1240" alt="A new Chipolata session: Chip sitting large at the top left beside dev-guidance, the saved sign-in and the /help hint, with an empty composer and Ready · Proposals in the status strip."></picture>
  <figcaption>A new session that may propose changes to README.md.</figcaption>
</figure>

A new session shows the guidance it always applies (`dev-guidance`), the sign-in state and the `/help` hint. Ghostty also shows Chip. Nothing is sent to the model until you type.

## The ==pane== at work

<figure>
  <picture class="shot sk"><img src="screenshots/working.webp" width="2096" height="1240" alt="Chipolata working: your message in a blue bubble, file activity and a proposed change, Chipolata's reply, the task list, the composer, and the status strip with Chip at the bottom right."></picture>
  <figcaption>Working on a two-step task.</figcaption>
</figure>

| Part | What it shows |
|---|---|
| **Header** | [Chipolata](README.md), the workspace path, and the sign-in state. **Sign-in saved** means a saved sign-in exists; **signed in**, in mint, means the provider confirmed it for this connection. |
| **Chat** | Set on a darker canvas than the header and status strip, so the chat reads as the pane's well. Your messages on the right in a blue bubble labelled **You**. On the left: file activity such as **Listed** and **Read**, changes with their line counts (**Proposed** on your own; **Created** or **Edited** for a cook, meaning saved in its [station](../jstack/architecture.md#station-leases)), Chipolata's replies, notices and refusals. Only the chat scrolls. |
| **Tasks** | The task's steps and how many are done, just above the composer. The next step is bold with `›`; done steps have `✓`. `/todo` shows the full list. |
| **Composer** | Where you type. Finishing a turn never moves it. |
| **Status strip** | First row: what Chipolata is doing (**Ready**, **Working**, **Needs you**) and its access (**Read-only**, **Proposals**, or **Scoped** for a cook), with tokens and the usage estimate on the right. Second row: context used and the model. While working, a third row says what it is doing and that Ctrl+C cancels. |
| **Chip** | In Ghostty, the mascot sits bottom right beyond a divider. She walks while Chipolata works and sleeps after 30 seconds idle. Typing wakes her. Chiperus runs in her Nodeterm node. A Ghostty window attached to that same session draws Chip; the Nodeterm view leaves her slot empty. |

## When something is ==refused==

<figure>
  <picture class="shot sk"><img src="screenshots/refusal.webp" width="2096" height="1240" alt="A refusal card in the chat: the reason in rose and the next step below it, after Chipolata's reply."></picture>
  <figcaption>Finishing refused because one task was still open.</figcaption>
</figure>

A refusal card says why the action stopped and what to try next. When an edit is refused, it also shows the file lines needed to recover. Nothing is changed.

## A cook's ==pane==

A cook has no composer. Its footer has two rows: what it is doing, and its scope with the usage estimate, such as `Scoped · US$0.27`. A pane kept open after [hand-in](managed-hand-in.md) shows the final screen. In Ghostty, Chip stays bottom right and falls asleep after 30 seconds idle.

## ==Keys==

| Key | Does |
|---|---|
| Enter | Send. In Nodeterm, plain Enter steers the current turn. |
| ⌘Enter | Steer the current turn. The draft stays until the steer is accepted. |
| Alt+Enter | Add a line. |
| Ctrl+C | Cancel the current work. In a cook's pane, saves already made stay made. |
| Wheel, Page Up, Page Down | Scroll the chat. The header, composer and status strip stay put. |
| Drag | Select chat text. Releasing copies it, where the terminal allows. |
| Tab | Complete a slash command. |

## ==Commands==

| Input | Result |
|---|---|
| Plain text; `/job TASK` | Start the same supervised task. Neither authorises extra access. |
| `/todo` | Show the current task checklist, not a verification result. |
| `/read PATH[:FIRST[-LAST]]`; `/ls [PATH]`; `/search TEXT` | Show file lines and anchors, a listing or literal matches. In proposal scope these read the pinned base. |
| `/run COMMAND` | Run what you entered against the live checkout under confinement. This is not model access, candidate evidence or approval. |
| `/rules [PATH]`; `/skills [NAME]` | Show applicable rules and scopes, or list or read project skills from `.agents/skills/`. No rule or skill can widen access. |
| `/grant`; `/status` | Show the fixed scope and check names, or model, usage and review details. Candidate IDs and detailed paths stay on demand, not in the normal diff. |
| `/auth` | Connect the existing Chipolata Codex profile. Sign-in grants no workspace access. |
| `/apply`; `/apply ID` | Reopen the current patch, or approve the exact displayed ID after paging through it. A guessed ID, an unread or clipped patch, a changed record, a failed check or incomplete evidence cannot approve. |
| `/log CHECK [stdout\|stderr [FIRST[-LAST]]]` | Read the retained log for a named check in the current review. Defaults to stdout and the first 20 lines; at most 80 lines per request. |
| `/help`; `/quit` | List commands, or close the pane and clean up its child processes and terminal modes. |

## Keep the pane ==steady==

```requirements
story: As the chef, I want the pane to stay put and readable while a cook works, so that I can watch it without losing my place.
items:
  - { id: R-DISP-1, when: "the usage estimate updates", then: "Chip does not flicker", test: repainting_footer_text_leaves_the_ghostty_image_alone }
  - { id: R-DISP-2, when: "the pane resizes or a turn finishes", then: "the bottom-right slot stays reserved, Ghostty draws Chip at full resolution, and the composer does not move", status: stated }
  - { id: R-DISP-3, when: "REDUCE_MOTION=1 is set and Chipolata has been idle in Ghostty for 30 seconds", then: "Chip changes to her still sleep pose and nothing animates after it", test: reduced_motion_still_switches_to_a_static_sleep_pose }
  - { id: R-DISP-4, when: "the pane is drawn, in Ghostty or Nodeterm", then: "every chat row, blank or not, is painted on canvas (paper deep), darker than the header, composer and status strip on surface (dark paper)", test: blank_chat_rows_are_darker_than_the_header }
  - { id: R-DISP-5, when: "Chipolata runs in a Nodeterm pane", then: "the Nodeterm view leaves the bottom-right mascot slot empty and draws no mascot font glyphs; with no Ghostty client attached to that session, Chipolata emits no mascot images", test: nodeterm_frame_reserves_an_empty_mascot_slot }
  - { id: R-DISP-6, when: "Chiperus runs in her Nodeterm node with Ghostty attached to the same tmux session", then: "a new Ghostty view starts at the node's terminal size, the shared pane fits the smaller view after a resize, and Ghostty draws Chip at full resolution in the pane's bottom-right slot with the same frames and timing as plain Ghostty", test: attached_ghostty_gets_tmux_wrapped_chip_frames }
```

The [terminal design reference](../../docs/chipolata/terminal-design.md) defines the colour roles and components.
