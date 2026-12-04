---
title: Sessions and jobs
summary: Pick up the same conversation, recover after a stopped turn and inspect the evidence Chipolata kept.
order: 40
---

## Come back to a conversation

Run `/session` and save the session ID before you close the pane. Reopen from the same project with the same write paths, checks, check paths and review option:

```sh
"$HOME/.chipolata/bin/chipolata" --resume "$SESSION_ID"
```

Set `SESSION_ID` to the value from `/session`. The command above is for a default read-only session; repeat your original grant flags if you used any. If you want different permissions, start a new session instead.

An interrupted task is not replayed. Read the current files, check any edits reported as already saved, and send a fresh instruction. If Chipolata refuses to resume because a write may have been interrupted, inspect the workspace before starting a new session. Do not assume the last edit either succeeded or rolled back.

## What survives a restart

```mermaid
flowchart TD
  accTitle: Local records and resumed model context
  accDescr: Chipolata keeps the journal and retained check logs on your Mac. Resume requires the same workspace and grant. The next model turn gets bounded conversation and recovery details, not a full journal or log.
  work[Session activity] --> journal[Local journal]
  work --> logs[Local check logs]
  journal --> resume{Same workspace and grant?}
  resume -->|No| stop[Resume refused]
  resume -->|Yes| recent[Bounded conversation and recovery details]
  recent --> model[Next model turn]
  logs -.->|Requested excerpts only| model
```

The next model turn gets recovery details such as the previous task, confirmed saves and every check that failed and has not since passed. It can request the saved check logs when needed. The terminal shows the most recent failure. Chipolata does not replay tool calls, and a new session does not inherit an earlier session's work.

## Run a longer task while you watch

Use `/job TASK` when a single objective may hit the tool limit. Chipolata can continue that objective across up to three attempts, carrying the checklist and confirmed writes. She stops at the limit rather than starting a different task. This is still an interactive, supervised session.

Run `--task 'Read README.md and suggest a check'` to open the terminal and start the task with your saved sign-in. The unattended `--prompt` option is disabled.

For a managed jstack cook, use [`open-cook --keep-open`](/jstack/orchestrator/) to keep the same Nodeterm pane open after hand-in. Chip falls asleep if the pane has room for her and you leave its size unchanged. No new model call starts. Press `Ctrl+C` to exit.

## Inspect what happened

```sh
"$HOME/.chipolata/bin/chipolata" --inspect "$SESSION_ID"
"$HOME/.chipolata/bin/chipolata" --metrics "$SESSION_ID"
```

`--inspect` prints the session’s JSON Lines records, including outcomes and check results. `--metrics` shows the token counts and context usage reported by the provider, not billing or remaining quota. In the terminal, `/status` shows the current model and usage.

Session journals and retained logs live in `~/.chipolata-sessions`. The separate `~/.chipolata-codex` directory holds the saved sign-in. Keep both private; don’t publish a journal to share a result.
