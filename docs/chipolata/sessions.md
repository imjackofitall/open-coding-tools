---
title: Sessions and jobs
summary: Run a supervised task, view usage and see what happens after a managed cook hands in.
order: 40
---

## Run a longer task while you watch

Enter an objective or use `/job TASK` to start a supervised task. Both use the same checklist and checks.

Run `--task 'Read README.md and suggest a check'` to open the terminal and start the task with your saved sign-in.

Use `chipolata --resume ID` to reopen one saved standalone review after closing the pane, including after an upgrade. If your consent survived, Chipolata confirms or completes that same publication. Otherwise she shows the saved patch for you to approve again. `/log CHECK` reads retained check output. Resuming needs no original checkout or model connection.

A [managed cook](/jstack/orchestrator/) keeps its pane open after hand-in, showing the checked result. In Ghostty, Chip falls asleep after 30 seconds. Resize the pane if it becomes too small for her. No new model call starts. Press `Ctrl+C` to exit.

## See current usage

In the terminal, `/status` shows the current model and usage reported for this connection. The API-equivalent cost is a comparison, not a charge or a quota reading.

The separate `~/.chipolata-codex` directory holds the saved sign-in. Keep it private.
