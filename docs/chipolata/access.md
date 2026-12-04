---
title: Access and checks
summary: Choose which files Chipolata can edit and which checks she can run.
order: 30
---

## Choose what can change

| Launch with | Can change |
|---|---|
| `--read-only` | Nothing. Use this to read, search or ask for a plan. |
| `--allow-write README.md` | That file only. Repeat the flag for other files. Use `docs/` with a trailing slash for a subtree. |
| `--write` | Eligible files across the workspace. Protected paths stay protected. |

Without a grant, an interactive launch asks whether to trust the folder, open read-only or exit. Enter opens read-only.

`/grant` shows the current access. Use `/grant docs/` to set a write scope, `/grant add src/` to add another, or `/grant read-only` to revoke writes. `/grant write` grants workspace-wide edits. A change opens a new session in the same pane. Review sessions keep their original grant.

Exec Chef supplies a station grant when launching a cook. That grant stays tied to its station and lease. Project rules, skills, model requests and signing in cannot grant permissions.

## What Chipolata refuses

The refusal is for the **model**. Chipolata sends a reason, a next step and evidence when available. The card shows what happened. The model can correct its request within the current grant; you only need to act if continuing requires your approval or a different grant. Protected paths stay blocked.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/refusal.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/refusal.webp" width="1280" height="720" alt="Chipolata’s full pane with a rose refusal card, the missing line anchor and a lilac Next instruction for the model."></picture></a>
  <figcaption>Chipolata returned the unseen line to the model. It retried within the same grant and <a href="/chipolata/work/#review-or-make-an-edit">saved and checked the heading</a>.</figcaption>
</figure>

| Blocked | What happens |
|---|---|
| Stale snapshot, unseen lines or mismatched anchors | Chipolata rejects that edit. The model gets current lines when they fit. |
| A write in read-only mode or outside the grant; access to protected paths | The action stays blocked. The model cannot change the grant. |
| A check not authorised at launch | The check does not run. The model cannot choose a substitute command. |
| A “Verification: passed” claim without a current pass | Chipolata stops the claim and asks the model once to report the actual status. |

A failed check ran and returned a failure. A refused check did not run. A refused edit does not undo earlier saves. A connection timeout is separate: the model turn stopped before it could finish.

## Approve a check

From a project with a README, this launch lets Chipolata edit only that file and check for the heading `# Project setup`:

```sh
"$HOME/.chipolata/bin/chipolata" \
  --allow-write README.md \
  --check 'heading=/usr/bin/grep -qx "# Project setup" README.md' \
  --check-path README.md
```

Ask for the README change and tell Chipolata to run `heading`. Use `--check 'NAME=COMMAND'` again for more checks. `--check-path` says which inputs must stay unchanged for the result to count. It does not change write access or restrict which files a check can read.

A pass means all authorised checks passed after the last save and the checked inputs stayed unchanged. A failing check or **not run** is not a pass. Save-time TypeScript diagnostics don’t count as verification. If a check prints output, `/log` opens the latest retained log.

Checks and commands you type with `/run` run in a macOS sandbox with no network. They can write to temporary scratch, not to the project, even in a write-enabled session. The model can request named checks you supplied; it cannot choose its own shell commands.

## Approve an edit

For changes across two to four existing files, launch with `--review` and an `--allow-write` grant covering each file. Ask for the change, inspect the full proposal, then use `/apply` or `/discard`. Applying checks that the proposal still matches the files before starting. If writing stops partway through, already saved files stay changed. Have Chipolata verify the applied change in a new turn using the authorised checks.

## Keep private data out

Only open a workspace you’re allowed to share with your model provider. Prompts and requested file or check excerpts can leave your Mac during model work. Chipolata blocks protected paths such as credential files and Git internals, but a secret in a normal file is still a secret. Keep credentials and private data out of the workspace, prompts and check output.
