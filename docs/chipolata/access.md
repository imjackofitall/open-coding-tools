---
title: Access and checks
summary: Start read-only, grant a specific edit and use a check you chose to verify the saved files.
order: 30
---

## Choose what can change

| Launch with | Can change |
|---|---|
| No write flags | Nothing. Use this to read, search or ask for a plan. |
| `--allow-write README.md` | That file only. Repeat the flag for other files. Use `docs/` with a trailing slash for a subtree. |
| `--write` | Eligible files across the workspace. Protected paths stay protected. |

Use `/grant` to see the actual access. Relaunch to change it. Project rules and skills guide the work; they cannot grant permissions. A ChatGPT sign-in is not permission to write.

## What Chipolata refuses

The refusal is for the **model**. Chipolata sends a reason, a next step and evidence when available. The card shows what happened. The model can correct its request within the current grant; you only need to act if continuing requires your approval or a different grant. Protected paths stay blocked.

<figure class="terminal-example">
  <div class="terminal-excerpt">
    <strong class="terminal-reason">◆ Refusal</strong>
    <div class="terminal-refusal">
      <div class="terminal-reason"><strong>Refused [anchors-unseen]:</strong> Line 7 was not displayed for #1. Nothing written.</div>
      <div class="terminal-evidence">chipolata/how-it-works.md#1 · lines 7–7 of 76<br>7:01BA</div>
      <div class="terminal-next"><strong>Next:</strong> Review the returned lines, then retry the same edit.</div>
    </div>
  </div>
  <figcaption>Excerpt from the live demo. In a follow-up under the same grant, the model read the line and <a href="/chipolata/work/#review-or-make-an-edit">saved and checked the heading</a>.</figcaption>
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

Checks and commands you type with `/run` run in a macOS sandbox with no network. They can write to temporary scratch, not to the project, even in a write-enabled session. Codex can request named checks you supplied; it cannot choose its own shell commands.

## Approve an edit

For changes across two to four existing files, launch with `--review` and an `--allow-write` grant covering each file. Ask for the change, inspect the full proposal, then use `/apply` or `/discard`. Applying checks that the proposal still matches the files before starting. If writing stops partway through, already saved files stay changed. Have Chipolata verify the applied change in a new turn using the authorised checks.

## Keep private data out

Only open a workspace you can share with OpenAI. Prompts and requested file or check excerpts can leave your Mac during model work. Chipolata blocks protected paths such as credential files and Git internals, but a secret in a normal file is still a secret. Keep credentials and private data out of the workspace, prompts and check output.
