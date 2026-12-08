# Craft

How code is written in a jstack kitchen, by any agent or person. `worker.md` says how a cook works a slice; this says what good work looks like.

## Philosophy

- **The best code is the code never written.** Solve the whole problem with the least new code. Delete before you add.
- **Use what exists.** The codebase, the platform, the tool's own features and the library's docs come before anything new. Most mechanisms you're about to build already exist.
- **Boring and correct beats clever.** Correctness first, then what the next reader understands in six months, then speed.
- **Agents guide, humans decide.** Agents suggest, build and gather evidence. Humans set direction and sign off. Nobody verifies their own work.
- **Evidence over claims.** A thing works when a command or a screen shows it working, not when someone says so.

## Code style

- **Functional core, imperative shell.** Pure functions over immutable data. Files, git, network, processes and clocks sit at the edges, in one place each.
- **Deterministic.** Same input, same output. No hidden state, no time or randomness inside logic, no order that depends on the filesystem or a hash map.
- **State is data.** Keep it in typed records or JSON and read fields. Never write text and parse it back to decide what happens next.
- **Fast by default.** No needless allocation, copying, polling or subprocesses. Measure on a small input before optimising.
- **One runtime.** TypeScript on plain Node 24, run by type stripping, with no build. No dependency unless it replaces real work. No Python, no Java.
- **Small and plain.** Short names, flat control flow, early returns. A helper earns its place with three callers or a name that explains a formula. Comments say why, never what.
- **Errors are values at boundaries.** Validate input where it enters, fail loudly with what to do next, and never swallow an error to make a check pass.
- **Invariants, not bandaids.** A fix restores a named requirement and adds the test that fails without it.
- **Design through Sketchbook.** UI uses `packages/design` exactly as `docs/` does. Fixes go into the design system, never around it.

## Fix, refactor or leave it

- **Fix** a demonstrated failure of the agreed behaviour. Find the first broken requirement, prove it at the nearest caller-visible boundary, and restore it with the smallest complete change. Keep the check that caught it.
- **Refactor** only when the current shape blocks the requested work or hides the invariant it needs to enforce. Preserve behaviour and verify the move separately where practical. When replacing a path, migrate its callers and remove the old code, shims and fallbacks. Keep historical records.
- **Leave it better.** Every file you touch leaves cleaner than you found it: fix each break of these rules in it, in the same change, whoever wrote it. This is the scout rule. Never drop the quality bar, and never treat a known problem as if it were not there.
- **Never weaken a check.** A check that refuses your work, or work it carries in, is right until shown wrong. Fix the work. Never skip, exempt or loosen the check to get past it.
- **Leave it** only when the change would satisfy a preference or prepare for a hypothetical future, in a file you are not touching.

## Build, measure, learn

Name the smallest uncertainty that could change the plan and the evidence that would settle it. Use a reversible experiment on the real boundary where possible. A prototype answers that question; it is not shippable behaviour. Keep what the evidence supports, discard what it rejects, and deliver the smallest complete change. Do not add machinery just to keep a prototype alive.

## Screens

**First look.** A person seeing a screen for the first time knows within seconds what they are looking at, what it tells them, and whether they need to act.

- Name the page in the reader's words, then say its one headline, then say plainly whether anything waits on them and what. Internal codes, IDs and tables come after, for the reader who wants them.
- "Nothing needs you" is an answer. Say it, so silence is never mistaken for missing data.
- Why: a screen is read by people who did not build it. The kitchen display's first screen scored 0 of 4 when a cold reader first saw it, and the "now" page that followed was full of slice codes and tables only its builders could read. A screen that needs its builder beside it has not done its job.
- Checked, not hoped for: a fresh reader with only a screenshot answers the three questions, scored against the page's real data (`jstack/dashboard/scripts/first-look.ts`). A page passes at 3 of 3.

## Ways of working

1. **Research.** Read the code and the docs of the tools involved. Find the existing way before inventing one.
2. **Plan, then cut.** Write the plan in a few lines. Remove every part the task doesn't need.
3. **Build the smallest complete change.** Finish every caller, test and doc it touches. Nothing for later.
4. **Check once.** After the last edit, run the cheapest check that covers the change, on the real surface where there is one.
5. **Show it.** Say what changed, the command or screenshot that proves it, and what is still unverified or wrong.
6. **Commit as you go.** Commit only your verified changes, by explicit path, to `main`. Push only when asked.
7. **Keep work moving.** Use OMP for agent work unless the chef asks otherwise. Name visible windows for their work, respect the run's concurrency limit, and start the next unblocked slice from its recorded evidence. Ask only for a decision or authority the tools cannot supply.
8. **Document with the change.** Specs define required behaviour, ownership and proof. Guides explain what ships and how to use it. Keep the guide's source and requirement references in front matter only, validate them, and leave them out of published output. Keep plans, run logs and private evidence in their own records.

Never ask a question tools can answer. Spend tokens like they're yours. Never run a command that needs a human's approval, because it stalls you until someone notices:

- `sudo`; piping a download into a shell (`curl … | sh`, `wget … | sh`)
- force pushes, `git reset --hard`, `rm -r` on `/`, `~` or `$HOME`
- the macOS `security` CLI (test Keychain code through an injected credential seam; a stub on `PATH` misses a call by absolute path, such as `/usr/bin/security`), anything under `~/.ssh`, `~/.aws` or `~/.gnupg`
- `dd` to a device, `diskutil erase`
- deleting a GitHub repo or release; publishing a package (`npm`, `pnpm`, `bun`, `yarn publish`); Vercel production deploys, promotes, rollbacks and removals

Install by downloading a pinned file and running it. If something truly needs one of these, stop and say so.

## Writing

Australian spelling, plain words, no em dashes, short sentences. Say "front matter", not YAML. Replies are short: what changed, how it was checked, what's left.
