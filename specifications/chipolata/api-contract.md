---
title: API Contract
summary: The command line, model tools, approval receipts and private jstack launch for Chipolata.
swipe: Contract
type: contract
status: shipped
availability: Shipped in 345410d.
order: 53
related:
  - README.md
  - ../jstack/README.md
  - managed-hand-in.md
mascot: chipolata.svg
updated: "2026-12-10"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract records what Chipolata keeps stable for you, jstack and the model. The [display](display.md) covers the pane, its keys and its commands. Internal Rust modules are not public APIs.

## Standalone ==command line==

```text
chipolata [--workspace DIR] [--allow-write PATH …] [--check [NAME=]COMMAND …] [--task TEXT]
chipolata --resume ID
chipolata --validate-config [--workspace DIR] [--allow-write PATH …] [--check [NAME=]COMMAND …]
chipolata --help | -h
chipolata --version
```

- `--workspace` defaults to the current directory. The launch grant is fixed for the life of the pane. With no write paths, the workspace is read-only. A repeated `--allow-write` names workspace-relative files, or subtrees with a trailing `/`, for **proposals only**. A proposal requires a committed Git base at the workspace root. The model and local file browsing see that pinned base, not uncommitted work.
- `--check` requires proposal scope. Supply up to eight distinct checks. Names are lowercase, start with a letter and contain up to 32 letters, digits or hyphens. An unnamed check is `default`; a name cannot be reused. You authorise the command text; the model does not select it. `--task` starts one non-empty task in the live pane.
- `--resume ID` is a separate interactive launch and takes no workspace, scope, checks or task. A saved review can be inspected without the original project or a model connection. If durable consent already exists, resume tries to finish or confirm that publication. Otherwise it displays the review for approval. It never creates another candidate.
- `--validate-config` checks path syntax and reports the workspace, access, scope and check names. It does not grant access, disclose command text, run checks, sign in or open a pane. It takes no task or resume ID. Successful help, version, validation and normal exit return `0`. A refused standalone launch returns `2` with a reason and next step. Help, version and validation are the only public non-interactive calls.
- No `--headless`, `--lo-res`, direct-write flag, alternate renderer or API listener. Refuse an unusable terminal rather than launching a reduced session. The installer remains separate from the running app.

## Standalone ==approval and receipt==

- A review replaces one range in each of up to four existing regular files. It cannot create files or edit symlinks. The committed tree can hold up to 4,096 files and links; links into the tree are kept unchanged.
- `ReviewId` is the existing UUID. It identifies one sealed `review.json`, `review.patch`, `candidate.bundle` and `<check>.stdout`/`<check>.stderr` pairs in the current private review store. Preserve the manifest's ID, base, candidate commit, scope, check names and statuses, and evidence digests. Verify the original bytes when reopening. Do not reserialise a record to authenticate prior consent. Keep the existing format and paths, not an importer or duplicate store.
- An explicit `/apply ID` authorises only that sealed record after the entire patch and check summary have been displayed in the live pane. Viewing is tied to the record digest and viewport width. Only contiguous coverage counts. A resize or new review invalidates it. No terminal control text, provider tool, stored conversation or background process can provide consent.
- Success gives the bundle path, candidate commit and check statuses, with raw logs when present. With no configured checks, report **Checks not run**, not a pass. The bundle is one commit on the reviewed base. Publishing it does not change the live project, index or refs. Import is separate.
- A retry confirms or completes the same result, never replaces a different result, and never reruns Codex. If durability cannot be confirmed, report **Publication unconfirmed** and point to `--resume ID`. A failed check, missing evidence, read-only request, stale approval or conflicting occupant is not a successful receipt.

## Model ==tools==

Keep the existing tool names and argument shapes. Every named field is required. Reject unknown fields. `path` is workspace-relative, `tag` is the integer returned by a current read or search, and line ranges are positive and inclusive. Insertions use a single line position (`0` to prepend). Both the tool schema and the host capability must allow the action.

| Grant | Tool and input |
|---|---|
| All connected sessions | `list_files {path}`; `search_files {path, query}`; `read_file {path, first, last}`; `read_ranges {path, ranges: [{first, last}]}` |
| All connected sessions | `list_skills {}`; `load_skill {name}`; `update_todos {items: [{task, done}]}` (1 to 8 items, up to 160 characters per task) |
| Standalone proposal only | `propose_edits {edits: [Edit]}` (1 to 4 distinct paths) |
| Managed only | `create_file {path, text}` (never overwrite); `edit_file Edit`; `edit_ranges {path, tag, ranges: [{first, last, insert, replacement}]}` (non-overlapping, one file) |
| Managed with the assigned check | `run_check {}`; `read_check_log {id, stream, first, last}` (`stdout` or `stderr`, up to 80 lines, this session's log only) |

`Edit` is `{path, tag, first, last, insert, replacement}`. Empty replacement deletes the selected range. Edits require the current snapshot and shown lines. Return existing read excerpts `{path, tag, total, lines: [{line, anchor, text}]}`, scoped discovery and skill results, or structured refusals `{kind: "refusal", code, reason, next, evidence?}`. A successful proposal is not a save. A saved edit is not a passing check. Keep the existing check preview, log reference and syntax diagnostic fields and the 24,000-byte tool payload ceiling. The model cannot execute arbitrary commands, change the grant, approve, commit or publish. Standalone checks run against the sealed candidate separately from the model.

## Private jstack ==launch and hand-in==

Two private modes exist for [jstack](../jstack/README.md). They are not public Chipolata modes.

What jstack accepts as a hand-in is defined in [managed hand-in](managed-hand-in.md).

| Caller | Invocation and contract |
|---|---|
| Owner jstack launcher (`init_chipolata.go`) | `chipolata --managed-cook`. The current directory is the assigned station. Stdin is the existing single JSON request followed by EOF. Stdout is the live terminal, not the request channel. Descriptor 3 is the finalisation request; descriptor 4 is the acknowledgement. Validate the inherited channels and do not pass them to subprocesses. |
| Canvas launcher (`open-cook.ts`) | `chipolata --managed-idle` only after a successful cook, and only for keep-open. It uses the same terminal and existing final screen and exits on request. In Ghostty, it animates Chip to sleep. No lease, provider, writable workspace capability or receipt replay. |

- Keep the request's exact wire keys: `Version: 1` and string fields `Root`, `Slice`, `Holder`, `Card`, `AllocationID`, `Brief`, `Check`, `Model`, `Head`, `Git`, `NativeDir`. The brief still defines owned paths and declared check inputs. `Check` is the trusted check source supplied by the parent. Provider text is never treated as a check. Refuse missing, mismatched or unauthorised launch inputs before opening a writable session.
- Send byte `1` on descriptor 3 once the work is verified and ask the parent to revalidate authority. Proceed only on byte `1` from descriptor 4 while jstack holds its checkout lock. Revalidate the checked snapshot before commit. No acknowledgement, changed checked inputs or cancellation means no verified hand-in. A commit or publication that may already have happened is recorded as unresolved, not replayed.
- A hand-in is a `plate_ready` record in the existing version-1 journal, with the same session and sequence envelope, assignment, commit and evidence `{check, status: 0, log: {id, bytes}}`. An exit status or the screen's **Handed in** card is not proof by itself. Keep clean exit `0` and refused managed launch or run `3`. There is no human-facing non-TTY cook.
- Feed accepted provider usage into the existing integer-microusd meter. Keep the existing pricing and model admission rules. Show `Scoped · US$…` without an extra estimate paragraph. At reported usage priced at or above the cook spending stop, or when usage cannot be priced, stop the cook and block hand-in, and name the stop and where it is set. Rendering may lag but must not delay that decision. Do not present the estimate as a charge or hard cap.
- The cook spending stop is `cookSpendStopUsd`, in US dollars, in `~/Library/Application Support/Chipolata/settings.json`, which Play Pen's Settings writes. Chipolata reads it as each cook is admitted. A missing file or key means US$25. A value that is not a positive number, or a file that is not a JSON object, refuses the cook with the file's path and the fix; it never falls back.
