---
title: Work in a session
summary: Send a task, change direction while Chipolata works and review what actually changed.
order: 20
---

## Give Chipolata a small task

Name the outcome, the files in scope and how to check it. Try “Add a `# Project setup` heading to `README.md`. Make no other changes and run `heading`.” This assumes you [granted the file and check](/chipolata/access/#approve-a-check).

**Enter** sends. While Chipolata is working, Enter queues one follow-up above the composer. **⌘Enter** sends it now. If delivery is unconfirmed, the message stays put rather than being sent twice.

For work with several steps, the checklist stays above the composer. Use `/todo` to see the full list in a short pane. A checked-off list is not proof that a verification command passed.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/working.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/working.webp" width="1206" height="268" alt="Chipolata working on the OCT docs with a pinned checklist and model usage in the status bar."></picture></a>
  <figcaption>The checklist shows what’s left. The status bar reports the model and usage for this session.</figcaption>
</figure>

## Review or make an edit

**Created** and **Edited** mean a file was saved. The numbers beside a file are lines added and removed. Review the diff before committing it yourself. A proposed diff in [review mode](/chipolata/access/#approve-an-edit) is not saved until you use `/apply`.

<figure class="terminal-example">
  <div class="terminal-excerpt">
    <div><strong class="terminal-pass">Edited</strong> chipolata/how-it-works.md. [<span class="terminal-pass">+2</span>/<span class="terminal-reason">−0</span>]</div>
    <div class="terminal-pass">+ ## From prompt to checked change</div>
    <div class="terminal-pass">+</div>
    <div class="terminal-verification"><strong>Verification:</strong> <strong class="terminal-pass">passed.</strong></div>
  </div>
  <figcaption>Excerpt from the live demo. The <code>guide</code> check passed after the heading was saved.</figcaption>
</figure>

To change a file yourself without signing in, open a session with write access to it. Then:

1. Use `/read README.md:1-3`. Copy `README.md#TAG` from the result, substituting the actual number for `TAG`.
2. Use `/edit README.md#TAG 2-3`, then enter the replacement lines. Use `+3` instead of `2-3` to insert after line 3.
3. Use `/save` to write the draft or `/cancel` to discard it. For a new file, start with `/new PATH`.

If you get a stale snapshot, read the file again and use the new tag. If Chipolata returns unseen lines with an unchanged tag, review those lines before retrying. Don’t guess new line numbers.

## Find what you need

| Want to | Use |
|---|---|
| Find literal text or read a range | `/search TEXT` or `/read PATH:FIRST-LAST` |
| See which project guidance applies | `/rules PATH`; `/skills` lists visible project skills |
| Copy part of the conversation | Drag over chat in a terminal that supports clipboard forwarding |
| Return to older chat | Wheel or Page Up; Page Down returns towards the latest reply |
| Stop current work | Ctrl+C. It does not undo completed saves. |

Tab completes slash commands. Alt+Enter adds a line without sending. `/help` lists the commands available in the installed build.

If ⌘Enter queues instead of sending, your terminal did not pass the modifier through. Nodeterm 0.5.3 is affected. Enter still sends the follow-up when Chipolata finishes.
