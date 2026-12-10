---
title: Start on your repo
summary: One command, Prep, sets jstack up on your repo, or you can do its steps by hand. Then you write your first spec, approve its outcome and grant, and the kitchen takes it from there.
order: 3
dog: tail-going
---

You need macOS, Node 24 or later, and a checkout of open-coding-tools beside your repo with its packages installed. Then, from your repo's root:

```sh
git clone https://github.com/imjackofitall/open-coding-tools ../open-coding-tools
(cd ../open-coding-tools && bun run install:frozen)
(cd ../open-coding-tools && bash jstack/harness/go/install.sh "$OLDPWD")
(cd ../open-coding-tools && bash jstack/harness/go/install-account.sh "$PWD/.scratch/jstack-bin/jstack" "$(command -v bun)")
# Approve the installed launcher for this checkout before running Prep.
../open-coding-tools/jstack/prep/prep
```

Use the pinned Bun and Go versions in the source checkout. The installer builds the native tools once
and puts them in the source checkout and your kitchen under `.scratch/jstack-bin`. Run it again after
upgrading the source. Prep uses those installed tools; it does not compile them or remove them on undo.
`install-account.sh` installs jstack as your account's launcher in `~/Library/Application Support/jstack`, which
only you may read or change, and builds the small helper that keeps your key. The Git gate refuses an installation
another user could change. Run it again after each upgrade too, so the launcher knows every route the gate asks it.
Prep and the manual `sync` and `hooks` writes require [local launcher approval](/jstack/orchestrator/). Run them from the approved main checkout root, not a station.

That's Prep. It checks your machine and both repos, then asks a few things: the kitchen's name, who the chef is, whether to add the commit style it read off your history, the display's port and modules ([the board](/jstack/board/) first, so the display opens on it), and whether to start the display at login. Then it runs every step below, showing each command as it goes. It copies jstack in with `sync` and `check`, wires the gates with `hooks --runtime git`, and sets up the display with `dash init`, `dash install` and `dash start`, which seals your key to your Mac's Secure Enclave. Once you say yes, it commits what it wrote. `--yes` takes every default, so it commits too. `--plain` is for a screen reader, and `--dry-run` writes nothing.
Prep leaves a running display and any existing login service in place. Stop the display yourself before asking Prep to rebuild it.

`../open-coding-tools/jstack/prep/prep undo` takes the last run back, committed or not: its commits, the display it started and its LaunchAgent, the gates it wired into git, the keys it made and every file it wrote. It ends by saying what it took back. It won't take back commits once you've committed on top of them, so it never touches your work. `prep undo --dry-run` shows what it would do.

Prep won't start while a file it would write has changes of yours that aren't committed. Run it again and it only does what's left, after a failed step too: what the last run wrote, still as that run left it, is Prep's own, so it carries that run on, and `prep undo` takes both back.

{% drawing "drawings/jstack/your-repo.svg" %}

## By hand

The same steps, in Prep's order, after three that only look around:

```sh
# 4. copy jstack in, and record today's counts for the source checks
bun run --no-install --no-env-file ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
bun run --no-install --no-env-file kitchen/cli/jstack.ts check --kitchen .
kitchen/invariants/invariants --tighten
# 5. name the team in kitchen.config (Prep's is below), then say how agents commit here
bun run --no-install --no-env-file kitchen/cli/jstack.ts commit learn >> kitchen.config
# 6. wire the gates
bun run --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime git
# 7 to 10. describe, build and start the display (stop it first if it runs), and start it at login if you want
dashboard/bin/dash init
dashboard/bin/dash install
dashboard/bin/dash stop
dashboard/bin/dash start
dashboard/bin/dash service install
# 11. commit it
git add -- kitchen dashboard .gitignore kitchen.config
git commit -m "Build the kitchen from jstack"
```

Leave any paths your kitchen ignores out of `git add`.

`sync` puts the shared parts in `kitchen/` and the display in `dashboard/`. It records each file's hash in `kitchen/jstack.lock` and refuses to overwrite local edits. Because the lock records hashes, not a commit, `sync` refuses while your open-coding-tools checkout has uncommitted changes in jstack's shared parts: pull to a pushed commit first.

`kitchen.config` holds the kitchen's paths and budgets. `[paths.shared]` says where the trail, fault log and to-do lists go. A kitchen that has a `kitchen.config` keeps it. Otherwise Prep writes this one, which you can edit:

```toml
[paths.shared]
trail = "work/trail"
faults = "work/faults.tsv"
todos = "work/todos"
```

The executive chef keeps its to-do list in the configured to-do directory, and each cook keeps its own there as `<slice>.json`, not in its station.

Add two more tables yourself, because Prep can't know them:

```toml
[tests]
command = "npm test"

[paths]
private = ["work/"]
```

`[tests] command` is how a hand-in is tested before it lands. `jstack integrate` runs it with bash from the root of a clean copy of the hand-in's commit, and lands only when it exits 0. A kitchen with no `[tests] command` lands nothing: integrate says so and stops before main moves.

`[paths] private` lists what must never leave your machine, as paths from the repo's root (`work/` is the folder, `kitchen.config` the file). Git's pre-push gate refuses a push whose commits add or change any of them, naming each path and the commit that adds it. It reads the main checkout's kitchen.config, for `[git] emails` too, so a push from a station or worktree is checked against the same lists even when its own copy is older. integrate keeps the records it writes under them local instead of committing them. Add them to `.gitignore` too, so nothing else commits them by mistake. Leave the table out when your records may be public. A public repo lists more: open-coding-tools keeps `work/`, `.plans/`, `plans/`, `.omp/`, `kitchen.config`, `archive/` and `skills/` private.

`commit learn` reads your last 300 commits and prints a `[commit]` section; read it before you add it.

`hooks` points git's `core.hooksPath` at `kitchen/git-hooks/`. Your own git hooks still run after. Add `.scratch/` and `*.md.lock` to `.gitignore`.

`dash init` writes `dashboard/dash.config.ts`, the board first among its modules. `dash install` builds the display and makes the key every write from its page needs. The key is kept only sealed to your Mac's Secure Enclave, which opens it only with your fingerprint, or your login password, whichever program asks. Git's gates check card writes against its public half. The display runs on `127.0.0.1`, port 3333 by default. `dash status` says whether it runs and answers (exit 0), and `dashboard/bin/dash config` prints the kitchen, port and modules it loaded (`--json` for an agent). `dash service install` writes one launchd agent, the only file outside your repo, and `dashboard/bin/dash service remove` takes it out again.

## Your first spec

Run `dashboard/bin/dash open`. macOS asks for your fingerprint, or your login password when Touch ID can't be used, and names the program asking. The display opens on the board.

Write a spec for what you want: what that part of your project must do. In [Play Pen](/jstack/orchestrator/), switch the kitchen on. The executive chef compares the spec with the code, shows you the outcome and what the work will touch, and once you approve both, writes the menu and cards and runs the work: [how work moves](/jstack/executive-chef/). Look over the checks it chose on the board, and cut or reword any that are junk.

Each cook is a [Chipolata](/chipolata/) in its own station, listed under the kitchen's Cooks in Play Pen.

## From first spec to nights away

Setup is the first of eight steps a kitchen grows through, each taking a job off you. Then your own commands, to the contract in `kitchen/cli/CONTRACT.md`; a verification skill that drives your app, with a Feature Map of what it can drive; the display on your real data; invariants, with a Bend 2 law for each pure decision rule; one real spec with two cooks; a night with no step from you; and [Detective Chip](/jstack/detective-chip/) turning each fault into a kitchen change.

## A new jstack version

Check what would change with `sync --dry-run`, run `sync`, then `dash install`, `dash stop` and `dash start`. Or run Prep again. If you edited a copied file in place, `sync` refuses: [copied, not linked](/jstack/kitchen/).
