# Open Coding Tools

Read these before any work here:

- `jstack/craft.md`: what good work looks like.
- `jstack/worker.md`: how a cook works a slice.
- `specifications/`: what each part must do. Start with `specifications/lifecycle/README.md` for how work moves from spec to outcome met.

Skills live in `.agents/skills/`, one folder each: spec-lead, milestones, review-plan, review-work, unslop, changes, fast-checks, testing, carmack-mode and speak-clearly. To set up omp in Nodeterm on a new Mac, follow `.agents/guides/omp-in-nodeterm.md`.

Two rules that are easy to miss:

- Never write an ID alone. Give the short title first, then the ID in brackets, such as Milestone MVP: one card to Done in a clone (UD-14). See `specifications/craft/stable-ids.md`.
- Never simulate a crash. Kill the real program with SIGKILL at a named point it reaches deterministically. See Never simulate a crash (C-CODE-6) in `specifications/craft/README.md`.

## Set up another ==Mac==

The code is in this repository. The private plans (menus, cards, trail, faults, briefs and this kitchen's `kitchen.config`) are in a separate private repository, cloned into `.plans`. Agent sessions, the Nodeterm canvas and signing keys stay on the machine that made them. The full guide, for an agent doing the setup, is `.agents/guides/omp-in-nodeterm.md`.

Check each step before you act. Skip what is already in place, fix only what is missing or wrong, never overwrite a file without comparing it first, and say what you found.

1. Install the tools, after checking each one's version: Bun 1.4.5, Go 1.27.4, Rust with cargo, omp 19.4.8 and Nodeterm.
2. Clone the code, then the plans into it, unless they are already there (then `git pull` each). Compare `kitchen.config` with the plans' copy before replacing one that exists:
   ```sh
   git clone git@github.com:imjackofitall/open-coding-tools.git
   cd open-coding-tools
   git clone git@github.com:imjackofitall/open-coding-tools-plans.git .plans
   cp .plans/machine/kitchen.config kitchen.config
   bun run install:frozen
   ```
3. Build jstack from main and install it as this account's launcher, unless `~/Library/Application Support/jstack/bin/jstack` already holds main's build and the folder is `700`. The installer makes `~/Library/Application Support/jstack` private to you:
   ```sh
   GO=/path/to/go1.27.4/bin/go bash jstack/harness/go/install.sh
   bash jstack/harness/go/install-account.sh "$PWD/.scratch/jstack-bin/jstack" "$(command -v bun)"
   ```
   Then install Ghostty and make Nodeterm's three kitchen agents ("jstack cook", "omp cook" and "Chiperus"). Chiperus runs in her Nodeterm node and opens an attached Ghostty window that draws Chip at full resolution. The agents script refuses while Nodeterm runs, because Nodeterm keeps its own copy of the agents: quit it first, then start it again after.
   ```sh
   sh chipolata/ghostty-install.sh
   node .agents/guides/nodeterm-agents.mts
   ```
4. This checkout is its own kitchen. Its ID comes from this disk, so it never shares a binding with another machine. Make this Mac's own signing key and sign a fresh binding when a milestone needs one.
5. To pick up work in progress on a branch such as `slice/level-2`, check `git worktree list` and `.scratch/orchestration/sent/` first. Make the station and restore its sent brief only if they are missing, then open a cook from the brief:
   ```sh
   git worktree add .stations/level-2 slice/level-2
   mkdir -p .scratch/orchestration/sent
   cp .plans/briefs/sent/level-2.md .scratch/orchestration/sent/level-2.md
   cd .stations/level-2 && omp @../../.plans/briefs/level2-brief.md
   ```
