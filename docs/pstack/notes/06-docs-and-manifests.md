---
title: Docs and manifests
nav: "Notes: docs"
summary: What pstack's guide, README and plugin manifests state.
order: 16
---

Covers `docs/harness/claude-code.md`, `docs/guide/README.md`, `docs/guide/01-setup.md` to `10-recipes-and-pitfalls.md`, top-level `README.md`, `plugin.json`, `.cursor-plugin/plugin.json`, `.gitignore`, `LICENSE`. Skill and playbook mechanics are in notes 01-04; this note records what the docs themselves state.

## `docs/harness/claude-code.md` (Claude Code adapter)

- Read once per session; map each Cursor name in a skill with the tables. `<pstack>` = folder holding `skills/` and `docs/`. A Cursor field with no row: drop it and say so. Never pass a field or value the tool schema rejects.

### Tools

| Cursor | Claude Code |
|---|---|
| `Task` | `Agent` |
| `AskQuestion` | `AskUserQuestion`; absent in `-p` mode, so ask in plain text |
| Open a todolist / copy steps into the todolist tool | `TodoWrite` if offered; else keep the list in the reply, update each phase |
| Run another pstack skill (`/name`, "the **name** skill") | `Read` `<pstack>/skills/<name>/SKILL.md` and follow it. The `Skill` tool refuses most pstack skills. Tell the user `/pstack:<name>` |
| `Grep`, `Glob` | `Bash` with `rg` when the session lacks them |

### Subagent fields

| Cursor | Claude Code |
|---|---|
| `subagent_type: generalPurpose` | `subagent_type: "general-purpose"` |
| `poteto-agent`, `comment-sicko` | `pstack:poteto-agent`, `pstack:comment-sicko` |
| `model:` line in `poteto-agent`'s file | Holds a Cursor slug; pass `model` and `effort` on every `Agent` call spawning `pstack:poteto-agent`, mapped via Models, so the slug never reaches the API |
| `readonly: true` | `subagent_type: "Explore"`; it keeps `Bash`, so brief says "do not edit files" and check `git status` afterward |
| `readonly: false` | `general-purpose` (keeps session MCP servers) |
| `environment: "cloud"` | `isolation: "worktree"`; name the branch or commit to check out |
| `environment: "local"` | Omit |
| `cloud_base_branch: <b>` | Tell worker to check out `<b>` first |
| `run_in_background: true` | Omit; subagents run in background by default and notify on finish |
| `resume` | Spawn a new agent, paste the earlier result into its brief |
| `file_attachments` | List the paths in the brief |

### Models

| Cursor | Claude Code |
|---|---|
| `claude-<family>-<version>-<effort>[-fast]`, e.g. `claude-opus-5-5-xhigh` | `model: "opus"`, `effort: "xhigh"`. `model` takes only `opus`, `sonnet`, `haiku`, `fable`. Drop `-fast` |
| `gemini-*` or other non-Claude slug | Omit `model` (session model), and say so |
| `auto` or `inherit-parent` | Omit `model` |
| `pstack-models.mdc` rule, `~/.cursor/rules/pstack-models.mdc` | `~/.claude/rules/pstack-models.md`; loaded into every new session. If role lines are not in context, read the file. File or role line missing: use the skill's default slug |
| Role value `<model> <effort>`, e.g. `opus high` | `model: "opus"`, `effort: "high"` |

### setup-pstack changes

Claude Code loads every `.md` in `~/.claude/rules/` into each new session, so the rule goes there (setup-pstack mechanics: note 02).
- Detect: detected models = `model` values the `Agent` schema lists, each with an effort from its `effort` values; written `<model> <effort>` (e.g. `opus xhigh`); effort is the last token so the budget step works unchanged.
- Defaults: `claude-opus-5-5-xhigh-fast` → `opus xhigh`; `claude-opus-5-5-high-fast` → `opus high`; `claude-fable-5-2-high` → `fable high`; `gemini-4-neon-xhigh` → `inherit-parent`.
- Write: `~/.claude/rules/pstack-models.md`, no frontmatter, then comment lines, `# budget` line, one line per role. Overwrite whole file. Never put role lines in `CLAUDE.md` or `AGENTS.md`.

### Paths

| Cursor | Claude Code |
|---|---|
| `.cursor/skills/`, `~/.cursor/skills/` | `.claude/skills/`, `~/.claude/skills/` |
| `~/.cursor/plugins/`, `.cursor-plugin/plugin.json` | `~/.claude/plugins/`, `.claude-plugin/plugin.json` |
| `.cursor/rules/*.mdc`, always-applied rules | `CLAUDE.md`, or `AGENTS.md` when no `CLAUDE.md`. Claude Code never reads `.mdc`. Model rule is the exception (see Models) |
| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | `<pstack>/<path>` when it exists. Plugin ships the skills, `docs/guide/`, `README.md`. Read the local copy, never fetch; give the URL when the user needs a link |
| `~/.cursor/projects/<slug>/agent-transcripts/` | `~/.claude/projects/<slug>/<session>.jsonl`. Slug = workspace path with each `/` and `.` → `-` (`/Users/you/proj` → `-Users-you-proj`). Newest `.jsonl` directly in the folder = current session; `<session>/subagents/` holds subagent transcripts. Read only this workspace's folder |

### Cursor-only features

No Cursor Automations, Bugbot, Cursor cloud agents, or built-in PR tool. When a step needs one, write one line `Skipped in Claude Code: <step>. <reason>.` and continue; do not stop, ask, or retry. If a later step needs the skipped step's output (URL, key), leave a placeholder and name it in the line.

| Cursor | Claude Code |
|---|---|
| Automations: routines, `update_state` routine calls, `api2.cursor.sh/automations` webhooks, routine wakes, `SendToUser` secret requests | Skip with the line |
| Bugbot | Bugbot comments on a GitHub PR are ordinary review threads; triage with the step's forge command. Skip a step that starts, waits for, or configures Bugbot when the PR has no Bugbot check or comment |
| Cursor cloud agents | `environment: "cloud"` → worktree. Skip a step needing the cloud agent itself (dashboard status, its own machine) |
| Built-in PR tool | Use the step's forge command (e.g. `gh pr create`); not a skip, no line |

## `docs/guide/`

Images referenced (not described here): `router.jpg` (02), `understanding.jpg` (03), `design.jpg` (04), `verification.jpg` (06), `overnight.jpg` (07), `recipes.jpg` (10). Every page ends with a `Next:` link; 10 links back to the index.

### `README.md`

- Ten-page index; read in order first time, then each page stands alone.
- `/poteto-help` for stuck/which-skill: answers, hands a prompt, links source; does not start work ("a pstack run spends real tokens"); runs only when typed. Example: `/poteto-help which skill should i use to review this branch?`
- "If you only remember one thing": give the agent a goal and a way to check it. Example: `/poteto-mode the export writes duplicate rows when a retry lands mid-run. repro first, then fix and verify.` No playbook or skill names needed; matches Bug fix, copies steps into todo list.

### `01-setup.md`

- Install: Cursor `/add-plugin pstack`. Claude Code `/plugin marketplace add cursor/plugins`, then `/plugin install pstack@cursor-plugins`; commands take `pstack:` prefix (`/pstack:setup-pstack` writes `~/.claude/rules/pstack-models.md`).
- `/setup-pstack`: detects models, asks reasoning budget, shows roles (code delegates, judgment, review panels), writes `~/.cursor/rules/pstack-models.mdc`.
- Budget semantics: defaults = `large`. Code, prose, judgment on Opus 5.5 `xhigh`; review panels and swarm workers `high`. No role above `xhigh`. Outside a review panel, Fable 5.2 runs only when named or after two Opus 5.5 runs of the same brief fail their check. `medium` lowers each role one level, `small` two.
- Overrides: role with no line keeps skill default; delete a role's line to restore default. Rerun keeps any role whose model differs from default. Old-default pins persist until a rerun, which replaces recognized old defaults, reports which, keeps other choices. Unrecognized pin: delete the line or the file first.
- `inherit-parent` / `auto`: omit subagent `model`, inherit parent chat model; same meaning; not slugs. Panel role value is a list, one subagent per entry, list length = panel size. `swarm workers` = default `/swarm` worker model unless a race names a model per arm.
- Verification offers at end of setup: if no `verify-*` skill or harness, offers once `/create-verification-skill` → `.cursor/skills/verify-<app>/`, proven once before handover. Then offers once `/create-formal-verification-skill` unless one exists; say yes for concurrency, retries, state machine, parser. Start a new chat after setup (rule applies to new sessions).
- Cost controls (four): rerun with smaller budget or cheaper models (strong main chat + cheaper code roles); set a role to `auto`/`inherit-parent`; shorten a panel list; save `/poteto-mode` for work needing rigor.
- First task: `/poteto-mode add a --json flag to this command. text output stays byte-identical. verify both.` Todo list's first items = Feature playbook steps.
- Custom Mode: pick `/poteto-mode` from `/` menu with Option+Enter (Mac) / Alt+Enter (Windows); stays in context every turn until exited; available in Agents Window and CLI. Plain Enter attaches to one message.

### `02-poteto-mode.md`

- Flowchart: Your prompt → poteto-mode → Read the Principles section → Match the task → {Read-only question: Investigation; Defect: Bug fix; New behavior: Feature; Structure only: Refactoring; Measured slowness: Perf issue; Large work or no match: figure-it-out} → Verify and report. Other playbooks listed in prose; 22 total.
- Prompt carries up to five things: goal; done check (must pass/fail; "make it better" and "work on it for an hour" are not checks); proof wanted (command output, video, stored value, before/after number); what you know (symptom, repro, log line, link); real constraints ("repro first", "don't change any code yet", "zero behavior change", "let me review before proceeding").
  - Five-part example: `/poteto-mode the csv export drops its last row since yesterday's deploy. failing job id is 4812. repro first, then fix. done means the 60k-row fixture exports every row. show me the row counts before and after.`
- Leave out: the how (and skill lists); your theory of the cause at first.
- Restatement first: `/poteto-mode read this thread. restate the underlying issue in your own words, in plain english. don't change any code yet.` Restatement alone: `/in-your-own-words`.
- `/sharpen` (example `/sharpen write a migration guide for the v2 config format.`) and `/reframe` (example about settings page saving some fields immediately) usage; mechanics in note 02.
- Short follow-ups suffice: `/poteto-mode do it`, `continue`, `keep going until done`.
- "new task" forces re-match instead of continuing the prior playbook; "don't change any code yet" pins Investigation. Without them a mode mid-Feature treats the question as the next feature step.
- Parallel isolation: cloud subagent (own VM and branch) via `/in-cloud` or asking the parent to hand off; local: `/poteto-mode new task. branch off <base> in a fresh worktree, then port the parser change there.` Worktree cleanup prompt: `/poteto-mode what's eating my disk? prune the worktrees that are safe to prune.`
- Stepping away: `/poteto-mode im stepping away. keep going until the migration check reports zero old callers. log your decisions.` Routes through `/figure-it-out` with a `/show-me-your-work` log.
- Pitfall: don't enumerate skills in the prompt; name one only to override a specific choice.

### `03-understand.md`

- Two agent failure modes: misreading intent (handled on page 02), lacking context (this page).
- Read-only investigation: `/poteto-mode investigate why background jobs time out every few hours. give me what we know, what data you used, and your best hypotheses. don't change any code yet.` "what data you used" separates evidence from guesses. Choice between options → recommendation with trade-offs table. Fix = new task.
- `/how do we dedupe notifications? is there an n+1 when we look up subscribers?` — one read-only subagent.
- `/why was the retry limit set to five? does the reason still hold?` — answers from the record; "nobody wrote down why" is an answer. Combo prompt: `do why first then how`.
- `/teach me how this PR changes retries. convince me it fixes the cause and not the symptom.` "convince me" turns the explanation into a testable argument. Also on agent's own choices: `/teach me why you implemented it this way and not with a queue. what did you trade off, and why?`
- `/recall catch me up on the export work from last week`; load then hand over: `/recall my work on the virtualized list from yesterday, then read this bug report.` Resuming one specific chat = Session pickup, not `/recall`.
- Session pickup: `/poteto-mode take over this branch. read the decision log, figure out what's done, and continue from there. don't redo finished work.`
- Pitfall: skipping these skills; an agent without a traced model fixes the symptom at the first plausible spot.

### `04-design.md`

- Two common design mistakes: taking the first design; polishing a plan no code has tested. Order: prototypes answer open questions, README/tutorial sets the target, written plan last.
- `/architect design the import pipeline before writing any code. i care most about how callers use it.`
- `/arena take my prompt to the arena verbatim. i want to compare their proposals with yours.`; `/arena this, 5 candidates. the cache key format is expensive to change later.` Judge from a different vendor; when no other-vendor model can run, coordinator skips the judge and picks the base. Flowchart: One task → Configured panel → Candidate 1..N → Cross-judge → Pick a base → Graft the best parts → Verify.
- `/swarm check every package under packages/ against its check.sh. one worker per package. one report.` Workers report `PASS`, `ISSUES`, `BLOCKED`. Arena = same brief + base/graft; swarm = slices or declared race arms, no grafting.
- `/interrogate the whole branch, but skeptically. no nitpicks unless it's an actual bug or regression.` Read the Dropped list; you can override.
- Prototypes: `/poteto-mode prototype a few options for the new dropdown menu. take screenshots or videos for me to compare.` With review gate: `/poteto-mode we need rate limiting for external webhooks. /architect it first, and answer open questions with prototypes. let me review before proceeding.` Don't spend `/interrogate` on an abstract plan.
- Shared code, README first: `/poteto-mode write a tutorial for how i would use the new config package first. then /teach me why it beats the current one.` Name `/technical-writing` when the doc matters.
- No planning skill, on purpose. `/poteto-mode turn this design into a plan. small verifiable PRs, each with its own verification steps.` Passing test suite alone is not proof; plan is the deliverable, execution on "go". Migration: `... the result must match the original exactly, bugs included.` A multi-day plan may be committed temporarily, deleted when the work lands.
- Design ladder (seven rungs):
  1. Small finished change you're unsure about → `/interrogate` alone.
  2. Crosses function boundaries / moves ownership → `/architect` (brings `/arena` when large or contested).
  3. Standalone decision (naming, formats, algorithm) → `/arena` directly.
  4. Coverage matrix, parallel checks, race with declared arms → `/swarm`.
  5. Question answerable by running something → prototype.
  6. Contested design expensive to reverse → `/architect`, then `/interrogate` before shipping.
  7. Spans several PRs → plan, after design settles.
  `/poteto-mode` already applies the ladder.

### `05-build-and-clean.md`

- Per-playbook prompts: bug `/poteto-mode this command emits two records after a retry. repro first, then fix and verify.`; feature `/poteto-mode add a --json flag. text output stays byte-identical. verify both forms.`; refactor `/poteto-mode move parsing into one module, zero behavior change. record the current output first and prove it's unchanged after.`; perf `/poteto-mode startup takes 1.8s on this fixture. trace it, fix the measured cause, show me before and after.`
- Playbook supplies: reproduce before fixing, name the data shape before implementing, pin behavior before restructuring, profile before optimizing.
- Hillclimb: metric, target, floor on attempts. Both perf playbooks run `/benchmark-checklist`.
- Forensics (diagnosis, no fix): `/poteto-mode here's a cpuprofile from the slow startup. tell me where the time goes and which source lines own it. no fix yet.`
- `/tdd implement` is a complete prompt in context.
- `typescript-best-practices` does not auto-load; type it for `.ts`/`.tsx` work.
- `/deslop` ships in `cursor-team-kit`, not pstack; run by Opening a PR before each commit. Plain-words equivalent: "remove narrating comments, unsupported guards, dead compatibility paths, and unrelated edits." `/unslop the readme changes, no emdashes`; `unslop that, tighten it`.
- `/no-comments the diff` spawns Comment Sicko (keep list: license headers, public API doc comments, links explaining what code can't, behavior forced by an external dependency).
- Division: `/deslop` = code slop, `/unslop` = prose slop, `/no-comments` = comments to a reviewer who didn't write them.
- Pitfall: cleanup is not optional; say `deslop it` before committing.

### `06-verify-and-ship.md`

- Finish condition up front: `/poteto-mode add json output to this command. text output stays byte-identical, the json parses, both run against the sample project. show me the evidence.` A check that couldn't run should be reported "inconclusive"; confident reply without evidence is a warning sign.
- Check-to-change mapping: CLI → run the real command; UI → walk the changed flow in the running app (pixel match → Visual parity playbook); parser/migration → replay a saved input; perf → compare before/after profiles; storage → read back the written value. If fix already merged, rerun the check on main.
- `/blast-radius` for a small untrusted diff.
- `/benchmark-checklist vet the export speedup before it goes in the pr`; seven questions: (1) what limits the number, why isn't it double; (2) every side tuned like production; (3) breaks a physical limit; (4) errors or wrong output; (5) reproduces over alternating runs with median and range; (6) matters end to end; (7) work happened inside the timed region. Verdicts: faster, slower, no measurable difference, inconclusive.
- `/create-verification-skill` → `.cursor/skills/verify-<app>/` with Launch, Doctor, Drive, Evidence, Cleanup, Helpers sections and `features/` map; proof once end to end. Usage: `/poteto-mode build the bulk-archive action. use /verify-<app> to verify your changes and show me a video and screenshots as proof.`; `/poteto-mode repro this with /verify-<app>. if it repros on main, fix it and show me a video as proof.` Commit it as infrastructure.
- Control CLI traits (six): few composable commands doing real work; `--dry-run` on destructive ones; subcommands revealing features gradually; errors that say what to do; rich `--help`; machine-readable output (JSON). Also: repeatable dev setup (seeded data, test users, one command).
- `/maintain-verification-skill` at least once a day, ideally from a scheduled automation. Outcomes `clean`, `changed`, `blocked`.
- `/create-formal-verification-skill the job lease and retry logic. a job must never run twice at once.`; then `/maintain-formal-verification-skill` after merges/refactors that skip the skill.
- `/statechart what the user sees when they edit a note offline`.
- Ship prompts: `/poteto-mode open the pr. small ordered commits, evidence in the description.`; `/poteto-mode babysit this pr. get it green.`; status only `/poteto-mode check on pr 123. anything outstanding?`; `/poteto-mode land the stack.` Babysit never rebases, force-pushes, or merges. Shipping lands only the contiguous verified run from the bottom.

### `07-overnight.md`

- Four trust preconditions before an autonomous loop: done it once by hand or watched it; agent has your tools and signals (verification skill, profiler, logs); every stage proves its work and can stop the line; read transcripts and turned repeated failures into tools/skills/checks. Otherwise run it while you watch.
- Overnight contract prompt:
  ```text
  /poteto-mode im going to bed. migrate every caller to the new parser in a fresh worktree off <base>.
  done means zero old callers, all parser fixtures pass, old api deleted.
  keep a decision log. don't ask me before committing.
  /loop until done. if you're truly stuck after a few hours, stop and write up why.
  ```
  Line roles: "im going to bed" = session override (stop asking); "done means..." = checks per iteration; "fresh worktree off `<base>`" = no collisions; "don't ask me before committing" = pre-answered permission; `/loop` = Cursor's built-in wake mechanism, not a pstack skill; escape hatch = stop at a genuine dead end and write up why.
- Pause: tell the agent to pause / going offline / restarting Cursor → Pause safely playbook; "keep going" never triggers a pause.
- Loop flowchart: Check the finish condition → Make the smallest justified change → Verify against the real artifact → Progress? Yes: Commit / No: Discard → Log one decision row → back to start. Plateau = pivot, not stop; finish condition never relaxes.
- Morning: `/show-me-your-work catch me up on what you did last night` (Attention section first); quick status `/ketchup`.
- Queues: `/poteto-mode full autopilot on this queue. each item is independent. i want them merged by morning.`; `/poteto-mode autopilot these five changes, but don't merge. i'll land them in the morning.`; program-scale (no playbook, routes to `/figure-it-out`): `/poteto-mode migrate every package to the new store. own it until each one is converted and merged. i'll check in twice a day.`
- Cursor Projects: one coordinator with a persistent thread; writes no code; directs subagents (cloud by default); each reads `worker.md` first. Habits: one Project per body of work; drag related chats in; verification swarm per PR; plan backed by data with prototypes. Whole-Project prompt: `/poteto-mode refactor this repo so its architecture is more agent friendly. use /correct and /architect on past commits and review comments to find the mistakes agents make most here. use /recall for context from past chats. answer open questions with prototypes instead of asking me. come back with a plan backed by real data. once i approve it, run it with autopilot-stack or autopilot-full, and ask me which.`
- Staged automation (triage → reproduce → fix → verify), two rules: every stage can stop the line; every stage hands over evidence. Benny pack pointer (note 04).
- Pitfall: a duration is not a finish condition; give `/loop` a pass/fail predicate.

### `08-principles.md`

- 24 principles; `/poteto-mode` reads their index "at the start of every multi-step task", applies triggered ones, names each with the decision it changed.
- Steer by name, three examples: `use subtract before you add. delete the obsolete adapters first, then design what's left.`; `apply prove it works. run the real import flow and show me the written records.`; `separate before serializing shared state. give each attempt its own worktree, no locks.`
- A citation with no decision behind it = rule named, not applied.
- Groups: core 10, architecture 6, verification 5, delegation 2, meta 1 (one-line summaries; full bodies in note 01).

### `09-make-it-yours.md`

- Start smaller; add a skill or check when the same failure shows up twice.
- `/automate-me`; update: `/automate-me update my mode skill with everything since its last edit`.
- `/reflect that took way too long. capture what we learned so the next run doesn't repeat it.` Approve only proposals that change a future decision.
- `/correct` fix ranking: (1) make impossible via architecture/data structure; (2) block with types or lint/CI check whose error names the fix; (3) test; (4) doc or agent rule, last because nothing fails when skipped. "Human review isn't on the list." Example: `/correct agents keep calling the database client directly instead of going through the repository layer`. `/reflect` = skills from one session; `/correct` = repo.
- Authoring: `/poteto-mode write a skill for verifying database migrations in this repo` → Authoring playbook via Cursor's built-in `create-skill`.
- `/technical-writing review the readme changes`.
- Eval: `/poteto-mode run the eval playbook on this skill change. same task for both variants, candidates stay blind.`; `/poteto-mode update the review skill so it flags missing migrations, and eval the change.` Stated reason for the Eval playbook: the observer effect. If you disagree with the judge, suspect the rubric first.
- `/make-bot-ui` for Grok Bot users.
- Pitfall: don't edit a skill mid-task; fix it in its own PR.

### `10-recipes-and-pitfalls.md`

Recipes (heading → prompt):
- Understand an unfamiliar subsystem: `use /how first to understand how this initialization works. then use /why to figure out why it broke recently.`
- Restate a noisy report: `/poteto-mode read this thread. restate the underlying issue in your own words, in plain english. don't change any code yet.`
- Sharpen: `/sharpen write the onboarding doc for the new billing service.`
- Prototype: `/poteto-mode prototype a few options for the settings layout. put them behind a switcher and send me screenshots of each.`
- Plan: `/poteto-mode turn this design into a plan. small verifiable PRs, each with its own proof.`
- Second opinion: `ask /arena for a second opinion on this thread and our approach`
- Parallel slices: `/swarm check every package under packages/ against its check.sh. one worker per package. one report.`
- Skeptical review: `/interrogate the whole branch, but skeptically. don't change anything yet. no nitpicks unless it's an actual bug or regression in behavior.`
- Failing test: `/poteto-mode repro the duplicate write first. if there's a cheap test path, /tdd it. then fix and rerun.`
- Repro with proof: `/poteto-mode repro this with /verify-<app>. if it repros on main, fix it and show me a video as proof.`
- Formal property: `/create-formal-verification-skill the retry queue. a message must never be delivered twice.`
- Vet a number: `/benchmark-checklist vet this 40% speedup before it goes in the pr description`
- Same mistake: `/correct agents keep adding new config flags without registering them in the schema`
- Ask how: `/poteto-help how do i get poteto-mode to stay on every turn?`
- Away: `im going to bed, keep going autonomously until every fixture passes. do not stop. keep a decision log i can audit in the morning.`
- Redirect: `i said the goal is to repro. i did not ask for a fix yet.`; `apply prove it works. show me the real output, not the build log.`; `/unslop that, no emdashes`
- Plain words: `/bro`. Catch up: `/ketchup`, `/ketchup-video`.

Pitfalls (14):
1. Enumerating skills in the prompt.
2. A vague finish condition ("make it better").
3. Leading with your theory of the cause.
4. Taking the first design.
5. Polishing an abstract plan.
6. Parallel agents in one worktree ("own worktree per attempt" or cloud agents).
7. Looping before you trust the loop.
8. Trusting an unvetted number.
9. Correcting the same mistake by hand.
10. Using `/arena` for coverage (use `/swarm`).
11. Accepting every review comment.
12. Treating `auto` as a model slug.
13. Reporting success off a green build.
14. Writing a `SKILL.md` freehand.

## Top-level `README.md`

- Install: Cursor `/add-plugin pstack`. Claude Code `/plugin marketplace add cursor/plugins`, `/plugin install pstack@cursor-plugins`.
- Claude Code auto-update off for third-party marketplaces; enable via `/plugin` → **marketplaces** tab → `cursor-plugins` → **enable auto-update**. One-off update: `claude plugin update pstack@cursor-plugins`.
- Claude Code prefixes commands and agents: `/poteto-mode` → `/pstack:poteto-mode`. Adapter: `docs/harness/claude-code.md`. `/pstack:setup-pstack` writes `~/.claude/rules/pstack-models.md`; cursor-only steps (bugbot, automations) skipped with a one-line note.
- Harness generation: Claude Code installs a generated copy (incl. README and guide) from `harness/pstack/` at the repo root. After changing pstack, run `node scripts/generate-pstack-harness-trees.mjs` from the repo root and commit; CI fails while the copy is stale.
- Get started: `/setup-pstack`, then `/poteto-mode`. Defaults: code delegates (feature, refactoring, bug fix, perf, hillclimb), prose, judgment → opus 5.5 xhigh; no role above xhigh; fable 5.2 outside a panel only when named or after two failed opus 5.5 runs; default panel fable 5.2 / opus 5.5 / gemini 4 neon.
- Tables: 22-row playbook "for" table; 35-row skill "use it when" table; 24-row principle table (group, rule); examples block. Content of each matches notes 01-03.
- `poteto-agent`: wrapper for delegates; reads `poteto-mode` in full first; "substituting `generalPurpose` skips that read and drifts"; do not spawn it to run the playbook itself. Comment Sicko via `/no-comments`.
- Not shipped here: `/deslop` and `deslop` skill (`cursor-team-kit`); `control-cli` (CLIs/TUIs) and `control-ui` (browser, Electron, web) (`cursor-team-kit`); `/create-skill` (Cursor built-in); Cursor built-in `/autopilot` that watches a PR — inside `poteto-mode`, PR-status requests go to the babysit playbook. Install `cursor-team-kit` for the full set.
- No planning skills: Cursor plan mode exists; "the best spec is code".
- Rerun behaviour for pinned defaults: same as guide 01.
- Automations: dormant benny pack; setup via `FOR_AGENTS.md`, copied to `.cursor/automations/benny/`; cursor-only (note 04).
- License: MIT.

## Manifests and repo files

`plugin.json`:
- `$schema`: `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`
- `name`: `pstack`; `version`: `0.15.48`
- `description`: "if you want to go fast, go deep first. pstack helps you write less, but higher quality code. rigorous agent workflows you can parallelize with confidence."
- `author.name`: `Lauren Tan`
- `homepage`: `https://github.com/cursor/plugins/tree/main/pstack`; `repository`: `https://github.com/cursor/plugins`
- `license`: `MIT`
- `keywords`: `pstack`, `poteto-mode`, `workflow`, `principles`, `agent-style`, `subagents`, `unslop`

`.cursor-plugin/plugin.json`: same `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`; no `$schema`. Adds:
- `displayName`: `pstack`
- `logo`: `assets/logo.png`
- `category`: `developer-tools`
- `tags`: `workflow`, `principles`, `review`, `planning`
- `skills`: `./skills/`; `agents`: `./agents/`
- `automations/` is not registered.

`.gitignore`: `node_modules/`, `.DS_Store`, `*.log`.

`LICENSE`: MIT License, "Copyright (c) 2026 Lauren Tan".
