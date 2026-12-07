---
title: Access and checks
summary: Declare a fixed proposal scope and named checks, and see how managed station access works.
order: 30
---

## Choose the proposal scope

Standalone sessions do not write to the project. With no `--allow-write` flags, access is read-only. Use `--allow-write README.md` to put one file in scope for proposed changes. Repeat the flag for other files, or use `docs/` with a trailing slash for a subtree.

A review can replace one range in each of up to four existing regular files. It cannot create files or edit symlinks. The committed tree can contain up to 4,096 files and links; links into the tree are kept unchanged.

`/grant` reports the current access and authorised checks. The scope is fixed for the session.

Exec Chef supplies a station grant when launching a cook. That grant stays tied to its station and lease. Project rules, skills, model requests and signing in cannot grant permissions.

## What Chipolata refuses

The refusal is for the **model**. Chipolata sends a reason, a next step and evidence when available. The card shows what happened. The model can correct its request within the current grant; you only need to act if continuing requires your approval or a different grant. Protected paths stay blocked.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/refusal.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/refusal.webp" width="2096" height="1240" alt="A rose refusal card in the chat with the reason and a Next instruction for the model."></picture></a>
  <figcaption>Finishing refused because one task was still open.</figcaption>
</figure>

| Blocked | What happens |
|---|---|
| A managed edit with a stale snapshot, unseen lines or mismatched anchors | Chipolata rejects the edit. The model gets current lines when they fit. |
| A write without station authority or outside the station grant; access to protected paths | The action stays blocked. The model cannot change the grant. |
| A check not authorised at launch | The check does not run. The model cannot choose a substitute command. |
| A managed cook’s “Verification: passed” claim without a current pass | Chipolata stops the claim and asks the model once to report the actual status. |

A failed check ran and returned a failure. A refused check did not run. A connection timeout is separate: the model turn stopped before it could finish.

## Approve a check

This launch declares `README.md` as the proposal scope and registers a named check for the heading `# Project setup`:

```sh
"$HOME/.chipolata/bin/chipolata" \
  --allow-write README.md \
  --check 'heading=/usr/bin/grep -qx "# Project setup" README.md'
```

Repeat `--check 'NAME=COMMAND'` to declare more checks. They run on the proposed commit’s raw files and modes, outside the live checkout, before you can approve the review.

For a managed cook, a pass means all authorised checks passed after the last save and the checked inputs stayed unchanged. A failing check or **not run** is not a pass. Save-time TypeScript diagnostics don’t count as verification. Managed hand-in evidence names the checked commit and retained log.

Named checks and standalone `/run` commands run in a macOS sandbox with no network. They can write to temporary scratch, not to the project. A managed cook can request checks in its station grant but cannot choose its own shell commands.

## Keep private data out

Only open a workspace you’re allowed to share with your model provider. Prompts and requested file or check excerpts can leave your Mac during model work. Chipolata blocks protected paths such as credential files and Git internals, but a secret in a normal file is still a secret. Keep credentials and private data out of the workspace, prompts and check output.
