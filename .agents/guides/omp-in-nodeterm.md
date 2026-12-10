# Set up omp in Nodeterm on a new Mac

For the agent setting up a new Mac, such as Claude Code. When you finish, one omp session in Nodeterm works as the spec lead: it keeps the milestones, writes briefs, opens omp cooks in Nodeterm windows, watches them, has a second agent review the work, and lands it. omp cooks build. Follow the steps in order. Each one checks first and acts only on what is missing or wrong.

Read `AGENTS.md`, `jstack/craft.md` and `.agents/skills/milestones/SKILL.md` first.

## What travels and what doesn't

| Thing | Where it comes from |
|---|---|
| Code, specs, skills, this guide | This repository |
| Menus, cards, trail, briefs, `kitchen.config`, the omp setup files | The private plans repository, cloned into `.plans` |
| omp's logins, sessions and memory | Made fresh on this Mac. Never copy `~/.omp/agent/agent.db` or `omp auth export` output between machines: it holds refresh tokens. |
| The jstack install and signing key | Made fresh on this Mac. This checkout is its own kitchen. |
| The Nodeterm canvas | Made fresh by opening windows as below |

## Check before you act

Every step below starts with a check. Act only when the check shows something missing or wrong, and say what you found either way. Never reinstall a tool that is already at the right version, log in again when a login already works, re-clone a repository that is there, or overwrite a file without comparing it first. When a file differs, show the difference and keep the newer intent; ask the chef if it is unclear which.

## 1. Install the tools

Check each version first:

```sh
bun --version     # 1.4.5
go version        # go1.27.4
cargo --version
omp --version     # omp/19.4.8
```

Install or upgrade only a tool that is missing or at another version. Install by downloading a pinned release and running it, never by piping a download into a shell. omp also ships through Homebrew as `can1357/tap/omp`. Check Nodeterm is installed: `ls "$HOME/Library/Application Support/Nodeterm Ghostty/canvas-control/nodeterm.sh"`.

## 2. Clone the code and the plans

Check first: `git -C ~/src/open-coding-tools remote -v` and `git -C ~/src/open-coding-tools/.plans remote -v`. If both are there, `git pull` each instead of cloning. Otherwise follow "Set up another Mac" in `AGENTS.md`, step 2. Before copying `kitchen.config`, compare it with `diff .plans/machine/kitchen.config kitchen.config` if one is already there.

Then check the jstack install before building it: `ls -la ~/Library/Application\ Support/jstack/bin/` and `stat -f %Lp ~/Library/Application\ Support/jstack`. Build and install, as `AGENTS.md` step 3 says, when the launcher is missing, older than main's build, or the folder is not `700`. Check after: the folder prints `700`, and `.scratch/jstack-bin/git-gate` exists.

## 3. Check omp's logins

Check first: `omp auth-broker list`. It must show Anthropic, which runs every role, and OpenAI's Codex, the second reviewer. Only for a provider that is missing, ask the chef to run its login themselves, with `! ` in front if you are Claude Code, because each opens a browser:

```sh
omp login anthropic
omp login openai-codex
```

Check again after.

## 4. Set omp up for this account

The chef's account-wide omp files are in the plans. They hold no secrets. Check what is already there before copying:

```sh
for f in config.yml RULES.md AGENTS.md; do diff -q ".plans/machine/omp-agent/$f" "$HOME/.omp/agent/$f"; done
ls -la ~/.omp/agent/extensions/nodeterm-status.ts
```

Copy a file only when it is missing, or when it differs and the plans' copy is what the chef wants. Make the link only when it is missing or points somewhere else:

```sh
mkdir -p ~/.omp/agent/extensions
cp .plans/machine/omp-agent/config.yml .plans/machine/omp-agent/RULES.md .plans/machine/omp-agent/AGENTS.md ~/.omp/agent/
ln -s "$PWD/jstack/runtimes/omp/nodeterm-status.ts" ~/.omp/agent/extensions/nodeterm-status.ts
```

- `config.yml` sets the model roles, asks before every dangerous command (force pushes, `sudo`, `security`, publishing), keeps `~/.ssh`, `~/.aws`, `~/.gnupg` and the Keychain out of reach, and caps a session's spend warning at $10.
- `RULES.md` and `AGENTS.md` load `jstack/craft.md` into every session. They name `~/src/open-coding-tools`. If the repository is cloned elsewhere, change that path in both.
- The `nodeterm-status.ts` extension tells Nodeterm whether each omp session is working, idle or waiting. The kitchen display's Agents page reads it.

## 5. Set omp up for this repository

omp reads project settings and extensions from `.omp/` in the checkout. That folder is never committed. Check it first:

```sh
diff -rq .plans/machine/omp-project .omp
ls -la .omp/skills
```

Copy only what is missing or differs, and link only the skills that are missing:

```sh
mkdir -p .omp/extensions .omp/skills
cp .plans/machine/omp-project/config.yml .plans/machine/omp-project/cook.yml .plans/machine/omp-project/omp.d.ts .plans/machine/omp-project/tsconfig.json .omp/
cp .plans/machine/omp-project/extensions/*.ts .omp/extensions/
for s in .agents/skills/*/; do [ -e ".omp/skills/$(basename "$s")" ] || ln -s "../../$s" ".omp/skills/$(basename "$s")"; done
```

- `config.yml` publishes every session's to-do list to `.plans/todos/`. The spec lead's list is `coordinator.json`, which the display's Health tab reads.
- `cook.yml` is for cooks only. It denies every dangerous command outright and turns off the `ask` tool, so a cook never waits on a question nobody is watching.
- `extensions/house-rules.ts` blocks Python and Keychain reads in every session. `pass.ts` keeps a cook working until its check passes. `todos.ts` publishes to-do lists.
- The skill links let omp find the skills in `.agents/skills/`.

Check after: start `omp` in the repository and run `/skills`. It lists milestones, review-plan, review-work and unslop.

## 6. Set Nodeterm up

1. Check the repository is open as a Nodeterm project, and open it if not.
2. Check Nodeterm's three kitchen agents with `node .agents/guides/nodeterm-agents.mts --check`. It prints each agent's ID and exits 1 when one is missing or differs. Then quit Nodeterm, run it without `--check`, and start Nodeterm again. It never edits a running Nodeterm, which keeps its own copy of the agents. It makes:
   - **jstack cook**: base agent opencode, launch command `'<home>/Library/Application Support/jstack/bin/jstack' launch cook`. Check that `kitchen.config`'s `[team] cook_agent` holds this Mac's ID for it, and fix it if not.
   - **omp cook**: base agent Grok, launch command `sh '<repo>/jstack/runtimes/omp/nodeterm-cook.sh'`. Grok's launch line is the one omp takes (`--model`, `--session-id`, `--resume`, the brief after `--`). The script drops the permission flag Nodeterm adds, which omp lacks, and names the slice after the station folder.
   - **Chiperus**: base agent Codex, launch command `sh '<repo>/chipolata/chiperus-ghostty.sh'`. Start the node at the kitchen root. Chiperus runs in the node so her cooks open on the canvas. The launcher also opens Ghostty attached to the same session. Only Ghostty draws Chip, at full resolution. Closing that window leaves Chiperus running in Nodeterm.
3. Check Ghostty 1.4.0 is installed with `sh chipolata/ghostty-install.sh`, which leaves a matching install alone.
4. The canvas command line is `sh "$HOME/Library/Application Support/node-terminal/canvas-control/nodeterm.sh"`. Run it with `help` to list its verbs.

Check after: `nodeterm.sh list` lists the open windows.

## 7. Start the spec lead

Open a terminal window on the canvas at the repository root, name it "Spec lead (omp)" and put it in its own group, then start `omp` there with this first message:

> You are the spec lead and executive chef for this kitchen. Read AGENTS.md and jstack/craft.md, then work by the spec-lead skill in .agents/skills/spec-lead. Your to-do list holds the milestones of the menu From approved spec to landed software (MUD001), starting with the first one not yet passed. Report progress as milestones passed.

Then pick up the level 2 cook as in `AGENTS.md`, step 5.

## Running the kitchen

How cooks and the canvas work in Nodeterm, and the traps that cost time.

- **One cook per area of files.** Two cooks building halves that shared files gave a merge of 32 conflicts. Give one cook the whole area, or make the shared code its own card first.
- **Open a cook as an agent node, with its brief in a file:** `nodeterm.sh open-agent --agent <omp cook id> --cwd <station> --model <model> --group <the "Cooks" frame> --prompt-file <brief>`. With no "Cooks" frame, leave out `--group`, then `nodeterm.sh group --nodes <node> --label Cooks`; `--title` is ignored. A plain `open-terminal` with typed commands reports no state, and a fresh cook takes no message until its first turn ends.
- **Rename a cook only while it is IDLE.** On an agent node, Nodeterm types `/rename <title>` into the session, and a busy omp queues it as a message for the cook's next turn. To take one back: Alt+Up in its pane, then Ctrl+E, Ctrl+U.
- **Watch by state.** `nodeterm.sh list` shows each cook QUEUED, WORKING, NEEDS YOU, IDLE or DROPPED. A failed turn is IDLE with "Turn failed: <error>". Read a cook through `agent://peers?all`, `agent://<pid>` and `history://<pid>`, and message it with a write to `agent://<pid>`.
- **A cook's station gate** lets it commit only inside the `Owns:` lines of its sent brief in `.scratch/orchestration/sent/`. Widening those is the chef's decision. Close a cook's node and remove its worktree once its slice lands.
- **The canvas is laid out for a person, as close to 16:9 as it packs.** `node .agents/guides/canvas-tidy.mts --watch` waits for 10 seconds with the same nodes, then packs the Spec Lead, "Cooks", "Chiperus and her cooks", other frames, then loose nodes. It pulls nested frames out, preserves every node, and logs each change. Gaps are 48 px except for the 38 px inset below each frame title. Keep Nodeterm's 24 px snap grid enabled. Run `node .agents/guides/canvas-tidy.mts --check` to name any unequal gaps or overlaps without moving anything.

## Better than the first Mac

What omp and Nodeterm offer that the first Mac didn't use, from their documentation:

- **omp subagents for read-only work.** omp's `agent()` starts a background subagent inside the session and returns its result when done, with `isolated` worktrees when wanted. Use it for reviews and research, where nobody needs to watch. Keep Nodeterm windows for cooks, which the chef wants to see.
- **Launch chains in Nodeterm.** `open-agent --after <id>` starts a node only once another finishes successfully. It works only for agents Nodeterm knows, such as Claude or Codex. A Codex reviewer can wait on a Claude node this way, with no polling.
- **Cooks that never ask.** With `cook.yml`, the `ask` tool is off, so no one has to answer a cook's form by keystroke. Keep the spec lead's own questions for the chef.
- **One sign-in per Mac.** `omp login` stores credentials per machine. Never move `agent.db` between machines.
- **Retire the local `.omp` folder (proposed).** omp accepts `--config <file>` and `--extension <file>` on its command line, and the extensions already live in `jstack/runtimes/omp/`. A cook started with those flags pointing at tracked files would need no `.omp` folder at all. That changes `[team] cook` in `kitchen.config`, so it waits for the chef.
