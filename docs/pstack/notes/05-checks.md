---
title: Things run or verified by hand
nav: "Notes: checks"
summary: Counts, test runs, cross-reference checks and the internal differences found between pstack's files.
order: 15
---

Each row was checked against the files in `.scratch/pstack` or by running code. Date: 2026-11-28. Environment: macOS arm64, Node v26.9.0 (volta), Java at `/usr/bin/java`, `gh` installed, no `bun` on PATH (used `npx bun@1.4.5`), no `tlc`, no `origin` CLI.

## Counts (counted in the tree)

| Item | Count |
|---|---|
| Playbooks | 22 files in `skills/poteto-mode/playbooks/` |
| Principles | 24 `skills/principle-*` dirs |
| Skills total | 59 dirs under `skills/` (24 principles + 35 others; `README.md:126-160` has a 35-row "all skills" table) |
| `disable-model-invocation: true` | 58 of 59. `setup-pstack` has no such line. Matches `skills/poteto-help/SKILL.md:42,145`: "Only `/setup-pstack` loads from the user's words" |

## Code run

| Target | Command | Result |
|---|---|---|
| `skills/poteto-mode/scripts` watch-pr tests | `bun test watch-pr` | 54 pass, 0 fail, 3 files |
| watch-pr typecheck | `bun x tsc --project watch-pr/tsconfig.json --noEmit --strict` | exit 0, no output |
| watch-pr CLI | `watch-pr/watch-pr --help` | Works only with `bun` on PATH (shebang `#!/usr/bin/env bun`). Flags: `--owner --repo --pr --stack --queued-stack --stack-prs --interval (60) --sweep-interval (300) --timeout (0) --max-query-errors (5) --status-only --allow-draft --pretty`. Default output JSON/NDJSON |
| `worktree-audit.sh` | `bash -n` | syntax OK (not executed) |
| `skills/statechart/scripts` tests | `npm install && npm test` (node `--test`) | 303 pass, 1 fail, 70 skipped, ~58 s |
| statechart skipped tests | `test/differential.test.ts:11`, `test/tlc-out.test.ts:14`, `test/corpus.test.ts:12`, `test/config-fuzz.test.ts:13`, `test/plain-tlc.test.ts` (imports `skip` from `test/tlc.ts`, which reads `TLA2TOOLS` at `:10`) | Skip unless `TLA2TOOLS` env points to `tla2tools.jar` (TLC). TLC is not installed here |
| statechart failing test | `test/cli.test.ts:159` "the launcher reached through an absolute and a relative symlink writes the committed chart on this Node" | `r.stderr` is `undefined` (expected `''`), meaning the child process did not spawn. The same test "by its own path" passes. Cause not investigated; test restricts `PATH` to `dirname(process.execPath)` plus a tools dir, and node here is a volta install |

## Cross-references

Method: every relative markdown link resolved against its file's dir; every `**name** skill` reference checked against `skills/<name>` and `skills/principle-<name>`; every backticked `/command` checked against `skills/`.

| Finding | Where |
|---|---|
| All relative markdown links resolve | skills, agents, docs, automations, README |
| All `**name** skill` references resolve, except `create-skill` (Cursor built-in, stated as such) | `playbooks/authoring-a-skill.md`, `automate-me` |
| All `principle-*` names used by Benny resolve | `automations/benny/skills/*` |
| `/loop`: Cursor built-in; 16 lines in 11 files | various; built-in per `poteto-help/SKILL.md:117` |
| `/deslop`: cursor-team-kit; 7 lines (8 occurrences) in 6 files | various |
| `/create-skill`: Cursor built-in | `README.md:265`, `skills/poteto-help/SKILL.md:117` |
| `/autopilot`: Cursor built-in that watches a PR | `README.md:265` |
| `/automate`: Cursor built-in | `automations/benny/FOR_AGENTS.md:85,87,89`, `automations/benny/skills/setup-benny/SKILL.md:19,89` |
| `/add-plugin`, `/plugin marketplace add`, `/plugin install`: install commands | `README.md:18,24-25`, `docs/guide/01-setup.md:10,15`, `skills/poteto-help/SKILL.md:38,46` |
| `/visualize`: not identified anywhere in the download | `skills/ketchup/SKILL.md:37` |
| `/orchestrate`: poteto-help says pstack has none | `skills/poteto-help/SKILL.md:118` |
| `/in-cloud` | `docs/guide/02-poteto-mode.md:115` |
| `control-ui`, `control-cli` named as cursor-team-kit skills, not shipped. `bug-fix.md:7` says only "the control skill (Non-negotiables)" | `skills/poteto-mode/SKILL.md:25`, `shipping.md:5`, `autopilot-full.md:14`, `skills/poteto-help/SKILL.md:116`, `README.md:264` |

## Internal differences found (stated, not judged)

| # | Difference | Files |
|---|---|---|
| 1 | `architect` description says "then stay in the loop while implementation fills in"; the body (two paragraphs: trace every system touched, sketch two shapes, pick the one with single state owners, one way per task, least caller knowledge; "Redesign instead of patching if workarounds repeat"; arena for large or contested designs) has no step for that | `skills/architect/SKILL.md:3,9-11` |
| 2 | `unslop` rule 33: "Spell out arrows and abbreviations." `→` appears in `poteto-mode/SKILL.md` (12 lines, e.g. `:19-29`), `maintain-verification-skill/SKILL.md` (2), `benchmark-checklist/SKILL.md` (1), `playbooks/authoring-a-skill.md:10` (1), `references/bugbot-triage.md` (1) | `skills/unslop/SKILL.md:40` and the files listed |
| 3 | Hillclimb log is `decision.tsv` with columns id, hypothesis, change, before, after, delta, tests, verdict, note. `show-me-your-work` (which hillclimb says to use) defines `decisions.tsv` with columns ts, phase, decision, why, evidence, result | `playbooks/hillclimb.md:9`, `skills/show-me-your-work/SKILL.md:46` |
| 4 | `worker.md` and `opening-a-pr.md`: PRs open ready, never draft. Benny's repro skill opens draft PRs only | `poteto-mode/worker.md`, `automations/benny/skills/reproduce-and-fix-issues/SKILL.md:291` |
| 5 | Principles whose rule sits in the frontmatter `description`, not the body: `guard-the-context-window` body is a "Why" line and a "Pattern" list with one item; `exhaust-the-design-space` body is one line; `migrate-callers-then-delete-legacy-apis` body is one bullet + an "applies when" list; `encode-lessons-in-structure` body is the judgment-only fallback and a corollary, the encode-as-lint/flag/check/script rule is only in the description | `skills/principle-*/SKILL.md` |
| 6 | `verify-existing-fix.md` sets operations status "verified" and "reproduced but not fixed"; the repro skill's status list (Reproducing, Could not reproduce, Blocked, Reproduced, Verifying existing fix, Attempting bounded fix, Draft pull request opened, Fix did not land) has neither | `automations/benny/skills/reproduce-and-fix-issues/references/verify-existing-fix.md`, `.../SKILL.md` step 4 |
| 7 | PR body limit: "under 40 lines" vs "40 lines at most" | `playbooks/opening-a-pr.md:7`, `poteto-mode/worker.md:10` |
| 8 | Opening a PR is "Invoked at the end of every other playbook"; a "Run Opening a PR" step appears in seven playbooks only, and Investigation says "No PR" | `opening-a-pr.md:3`; `authoring-a-skill.md:8`, `bug-fix.md:13`, `feature.md:17`, `hillclimb.md:19`, `perf-issue.md:21`, `refactoring.md:14`, `visual-parity.md:9`; `investigation.md:12` |
| 9 | Three stop lists: force-push to shared branches, deploys, data deletion, customer messages; deploy, deleted data, force-push to a shared branch, message to someone outside the run; force-push (any), delete production data, send external messages (no deploy) | `poteto-mode/SKILL.md:78`, `worker.md:7`, `principle-never-block-on-the-human/SKILL.md:13` |
| 10 | Block criteria: failing run at this head or a user-visible bug (two); a bug a user would hit, a failed gate, or a wrong shipped doc (three) | `worker.md:6`, `playbooks/autopilot-full.md:16` |
| 11 | "the review panels and swarm workers run at `high`" vs default panel seat `gemini-4-neon-xhigh` | `docs/guide/01-setup.md:27`, `poteto-mode/SKILL.md:92` |
| 12 | README principle table wording: `explain-the-number` row omits "before you measure, and"; `subtract-before-you-add` row says "dead weight" where the description says "dead code" | `README.md:252` vs `principle-explain-the-number/SKILL.md:3`; `README.md:236` vs `principle-subtract-before-you-add/SKILL.md:3` |
| 13 | Three reference forms for principles: "the **prove-it-works** principle skill", "the **principle-prove-it-works** skill", bare "(principle-build-the-lever)" | `playbooks/hillclimb.md:5`, `playbooks/session-pickup.md:9`, `playbooks/worktree-cleanup.md:3` |
