---
title: Work in a session
summary: Send a task, change direction while Chipolata works and review a managed cook’s changes.
order: 20
---

## Give Chipolata a small task

Name the outcome and the files to look at. Try “Read `README.md` and tell me how to check the setup instructions.” If you’re directing a managed cook, name the authorised check you want her to run.

**Enter** sends. While Chipolata is working, **⌘Enter** steers the current turn; in Nodeterm, plain **Enter** does too. If Codex does not accept it, the draft stays editable.

For work with several steps, the checklist stays above the composer. Use `/todo` to see the full list in a short pane. A checked-off list is not proof that a verification command passed.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/working.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/working.webp" width="2096" height="1240" alt="Chipolata working: your message, file activity and a proposed change, the task list, the composer and the status strip with model usage."></picture></a>
  <figcaption>Working on a two-step task.</figcaption>
</figure>

## Publish a standalone review

Chipolata shows the changed lines, where they are and the check results. Use `/status` for the commit, base and path to the full patch, or `/log CHECK` for check output. A failed or skipped required check blocks approval. **Checks not run** means you did not configure checks.

Page through the patch, then use `/apply ID` to publish one Git bundle. If the patch is no longer available or the pane was too small, enlarge it if needed and type `/apply` without an ID to reopen the patch. Import the bundle separately into a repository with the pinned base. The workspace files, index and branches stay unchanged. If publication is unconfirmed, reopen the same ID instead of starting again.

## Review a managed cook’s changes

In a managed cook pane, **Created** and **Edited** mean a file was saved in the station. The numbers beside a file show lines added and removed. Review the diff and check results before landing the cook’s hand-in.

## Find what you need

| Want to | Use |
|---|---|
| Find literal text or read a range | `/search TEXT` or `/read PATH:FIRST-LAST` |
| See which project guidance applies | `/rules PATH`; `/skills` lists visible project skills |
| Copy part of the conversation | Drag over chat in a terminal that supports clipboard forwarding |
| Return to older chat | Wheel or Page Up; Page Down returns towards the latest reply |
| Stop current work | Ctrl+C. In a managed cook pane, this does not undo completed saves. |

Tab completes slash commands. Alt+Enter adds a line without sending. `/help` lists the commands available in the installed build.

