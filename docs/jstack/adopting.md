---
title: Start on your repo
summary: One command, Prep, sets jstack up on your repo, or you can do its steps by hand. Then the executive chef proposes your first card, you approve it into Ready, and the kitchen has its first order.
order: 3
dog: tail-going
---

You need macOS, Node 24 or later, and a checkout of open-coding-tools beside your repo with its packages installed: Prep makes your board's first card through the checkout's card library. Then, from your repo's root:

```sh
git clone https://github.com/imjackofitall/open-coding-tools ../open-coding-tools
(cd ../open-coding-tools && bun run install:frozen)
(cd ../open-coding-tools && bash jstack/harness/go/install.sh "$OLDPWD")
# Install and approve the current local launcher for this checkout before running Prep.
../open-coding-tools/prep/prep
```

Use the pinned Bun and Go versions in the source checkout. The installer builds the native tools once
and puts them in the source checkout and your kitchen under `.scratch/jstack-bin`. Run it again after
upgrading the source. Prep uses those installed tools; it does not compile them or remove them on undo.
Prep and the manual `sync` and `hooks` writes require [local launcher approval](/jstack/orchestrator/). Run them from the approved main checkout root, not a station.

That's Prep. It checks your machine and both repos, then asks a few things: the kitchen's name, who the chef is, whether to add the commit style it read off your history, the display's port and modules (the board first, so the display opens on it), and whether to start the display at login. Then it runs every step below, showing each command as it goes. It copies jstack in with `sync` and `check`, wires the gates with `hooks --runtime claude-code` and `hooks --runtime git`, and sets up the display with `dash init`, `dash install` and `dash start`, which puts the owner key in your macOS Keychain. Once you say yes, it commits what it wrote. `--yes` takes every default, so it commits too. `--plain` is for a screen reader, and `--dry-run` writes nothing.
Prep leaves a running display and any existing login service in place. Stop the display yourself before asking Prep to rebuild it.

`../open-coding-tools/prep/prep undo` takes the last run back, committed or not: its commits, the display it started and its LaunchAgent, the gates it wired into git, the keys it made and every file it wrote. It ends by saying what it took back. It won't take back commits once you've committed on top of them, so it never touches your work. `prep undo --dry-run` shows what it would do.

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
# 6. the board's first area, .plans/kitchen/README.md (prefix: KIT), then its first card
printf 'title: Write the first order\narea: kitchen\nowner: "Your Name"\n' | bun run --no-install --no-env-file ../open-coding-tools/jstack/orders/orders.ts new --kitchen .
# 7. wire the gates
bun run --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code
bun run --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime git
# 8 to 11. describe, build and start the display (stop it first if it runs), and start it at login if you want
dashboard/bin/dash init
dashboard/bin/dash install
dashboard/bin/dash stop
dashboard/bin/dash start
dashboard/bin/dash service install
# 12. commit it
git add -- kitchen dashboard .omp/extensions/house-rules.ts .omp/extensions/jstack-todos.ts .claude/settings.json .gitignore kitchen.config
git commit -m "Build the kitchen from jstack"
```

Leave any paths your kitchen ignores out of `git add`, including the extension files if `.omp/` stays local.

`sync` puts the shared parts in `kitchen/`, the display in `dashboard/` and the omp house rules in `.omp/extensions/house-rules.ts`. It records each file's hash in `kitchen/jstack.lock` and refuses to overwrite local edits. Because the lock records hashes, not a commit, `sync` refuses while your open-coding-tools checkout has uncommitted changes in jstack's shared parts: pull to a pushed commit first.

`kitchen.config` names the team. `[team]` says which agent command runs as the executive chef (`coordinator`) and which starts a cook (`cook`, which `open-cook` runs). `[paths.shared]` says where the trail, fault log and to-do lists go. A kitchen that has a `kitchen.config` keeps it. Otherwise Prep writes this one, which you can edit:

```toml
[paths.shared]
trail = "work/trail"
faults = "work/faults.tsv"
todos = "work/todos"

[team]
coordinator = "omp"
cook = "omp --auto-approve --max-cost 10"
```

With OMP, `sync` installs `.omp/extensions/jstack-todos.ts`. The coordinator publishes to `coordinator.json`
in the configured to-do directory. Each cook publishes to `<slice>.json` in that same directory, not in
its station. To start a session with a playbook checklist, set `COOK_PLAYBOOK` to its Markdown file.

Add two more tables yourself, because Prep can't know them:

```toml
[tests]
command = "npm test"

[paths]
private = ["work/"]
```

`[tests] command` is how a finished plate is tested before it lands. `jstack integrate` runs it with bash from the root of a clean copy of the plate's commit, and lands only when it exits 0. A kitchen with no `[tests] command` lands nothing: integrate says so and stops before main moves.

`[paths] private` lists what must never leave your machine, as paths from the repo's root (`work/` is the folder, `kitchen.config` the file). Git's pre-push gate refuses a push whose commits add or change any of them, naming each path and the commit that adds it. It reads the main checkout's kitchen.config, for `[git] emails` too, so a push from a station or worktree is checked against the same lists even when its own copy is older. integrate keeps the records it writes under them local instead of committing them. Add them to `.gitignore` too, so nothing else commits them by mistake. Leave the table out when your records may be public. A public repo lists more: open-coding-tools keeps `work/`, `.plans/`, `plans/`, `.omp/`, `kitchen.config`, `archive/` and `skills/` private.

`commit learn` reads your last 300 commits and prints a `[commit]` section; read it before you add it.

`hooks` adds jstack's gates to `.claude/settings.json` and points git's `core.hooksPath` at `kitchen/git-hooks/`. Your own git hooks still run after. Add `.scratch/` and `*.md.lock` to `.gitignore`.

`dash init` writes `dashboard/dash.config.ts`, the board first among its modules. `dash install` builds the display and makes the owner key every write from its page needs. The key lives in your login Keychain with an empty trust list, so macOS asks every time anything reads it, and git's gates check card writes against its public half. The display runs on `127.0.0.1`, port 3333 by default. `dash status` says whether it runs and answers (exit 0), and `dashboard/bin/dash config` prints the kitchen, port and modules it loaded (`--json` for an agent). `dash service install` writes one launchd agent, the only file outside your repo, and `dashboard/bin/dash service remove` takes it out again.

## Your first order

Run `dashboard/bin/dash open`. macOS asks for the owner key: say Allow, not Always Allow. The display opens on the board, where "Write the first order" waits in Ideas.

Open an agent with the executive chef's skill, `kitchen/executive-chef/SKILL.md`, and tell it what you want. It proposes a card with its slices, a priority, a size and five researched checks. Approve, reject or edit each check, then approve the card into Ready, and it takes it from there: [how work moves](/jstack/executive-chef/). When the card comes back in Review, check the evidence and mark it Done.

Each cook runs `[team] cook` in its own station. With no canvas, `open-cook` starts it in the background and keeps its output in the station's `.scratch/cook.log`. With nodeterm, it opens each cook in a window on the canvas.

## From first order to nights away

Setup is the first of eight steps a kitchen grows through, each taking a job off you. Then your own commands, to the contract in `kitchen/cli/CONTRACT.md`; a verification skill that drives your app, with a Feature Map of what it can drive; the display on your real data; invariants, with a Bend 2 law for each pure decision rule; one real order with two cooks; a night with no step from you; and the sous chef turning each fault into a kitchen change.

## A new jstack version

Check what would change with `sync --dry-run`, run `sync`, then `dash install`, `dash stop` and `dash start`. Or run Prep again. If you edited a copied file in place, `sync` refuses: [copied, not linked](/jstack/kitchen/).
