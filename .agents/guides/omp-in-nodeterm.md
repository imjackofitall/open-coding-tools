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
2. Check Nodeterm's Settings, Agents, for a custom agent named "jstack cook" that runs the installed launcher, `'<home>/Library/Application Support/jstack/bin/jstack' launch cook`. Only if it is missing, ask the chef to add it. Check that `kitchen.config`'s `[team] cook_agent` holds this Mac's ID for it, not the old Mac's, and fix it if not.
3. The canvas command line is `sh "$HOME/Library/Application Support/Nodeterm Ghostty/canvas-control/nodeterm.sh"`. Run it with `help` to list its verbs.

Check after: `nodeterm.sh list` lists the open windows.

## 7. Start the spec lead

Open a terminal window on the canvas at the repository root, name it "Spec lead (omp)" and put it in its own group, then start `omp` there with this first message:

> You are the spec lead and executive chef for this kitchen. Read AGENTS.md, jstack/craft.md, specifications/lifecycle/README.md and .agents/skills/milestones/SKILL.md. Your to-do list holds the milestones: the next one is Milestone MVP: one card to Done in a clone (UD-14), on the menu From approved spec to landed software (MUD001). Report progress as milestones passed. Ask the chef only for a decision or authority the tools cannot supply.

Then pick up the level 2 cook as in `AGENTS.md`, step 5.

## How the spec lead works

These are the habits that made the work move. Each comes from a mistake on the first Mac.

1. **Run first.** Build the smallest thing that runs end to end, run it, and fix the first failure. Specs and reviews follow the run, never come before it.
2. **One cook per area of files.** Two cooks building halves that share files gave a merge of 32 conflicts. Give one cook the whole area, or make the shared code its own card first.
3. **Brief by file.** Write each brief to a file and start the cook with `omp @<brief file>`. A long prompt typed into a terminal gets cut off.
4. **Watch by state, not by screen.** Read each window's state from `nodeterm.sh list`, which the `nodeterm-status.ts` extension feeds, and the session log in `~/.omp/agent/sessions/`. Screen reading misses questions and finishes.
5. **Review once, by another model.** Send finished work to Codex once, read-only, with the goal and the hard requirements. Fix what it finds, then land. Stop review rounds once no code defect is left.
6. **Never simulate a crash.** Every crash test follows Never simulate a crash (C-CODE-6).
7. **IDs with titles.** Write every ID after its short title, as `specifications/craft/stable-ids.md` sets out.
8. **Stations and Owns.** A cook's station gate only lets it commit inside the `Owns:` lines of its sent brief in `.scratch/orchestration/sent/`. Widening those lines is the chef's decision.

## Better than the first Mac

What omp and Nodeterm offer that the first Mac didn't use, from their documentation:

- **omp subagents for read-only work.** omp's `agent()` starts a background subagent inside the session and returns its result when done, with `isolated` worktrees when wanted. Use it for reviews and research, where nobody needs to watch. Keep Nodeterm windows for cooks, which the chef wants to see.
- **Launch chains in Nodeterm.** `open-agent --after <id>` starts a node only once another finishes successfully. It works only for agents Nodeterm knows, such as Claude or Codex. A Codex reviewer can wait on a Claude node this way, with no polling.
- **Cooks that never ask.** With `cook.yml`, the `ask` tool is off, so no one has to answer a cook's form by keystroke. Keep the spec lead's own questions for the chef.
- **One sign-in per Mac.** `omp login` stores credentials per machine. Never move `agent.db` between machines.
- **Retire the local `.omp` folder (proposed).** omp accepts `--config <file>` and `--extension <file>` on its command line, and the extensions already live in `jstack/runtimes/omp/`. A cook started with those flags pointing at tracked files would need no `.omp` folder at all. That changes `[team] cook` in `kitchen.config`, so it waits for the chef.
