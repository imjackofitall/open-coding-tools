---
title: Start on your repo
summary: Get jstack running on your own repo with one command, Prep, or the same steps by hand. Then the executive chef proposes your first card, you approve it into Ready, and it becomes the kitchen's first order.
order: 3
dog: tail-going
---

This page gets jstack running on your own repo, then gets you to your first piece of work. One command does the setup: Prep, a guided setup that asks a few questions and runs every step for you. After it, the executive chef, the coordinator agent, proposes your first card, and you approve it into Ready as its first order.

You need macOS, Node 24 or later, and a checkout of this repo, open-coding-tools, beside your own. Without macOS, Prep still copies jstack in and wires the gates, and skips the steps that build and start the display.

## With Prep

From your repo's root:

```sh
../open-coding-tools/prep/prep
```

Prep checks your machine and both repos, then asks a few questions: the kitchen's name, who the chef is, whether to add the commit convention it reads off your history, the display's port and modules, and whether to start the display at login. Then it runs the steps below, showing each command as it runs it, and commits what it wrote.

- `--plain` gives plain text, for a screen reader or a log.
- `--dry-run` shows every command and writes nothing.
- `prep undo` takes back what the last run did.
- `prep --help` lists the rest.

Prep refuses to start while any file it would write holds uncommitted changes, so your work never mixes with its own. Run it again later and it does only the steps that still need doing.

{% drawing "drawings/jstack/your-repo.svg" %}

## The same steps by hand

These are Prep's steps, in its order. Steps 1 to 3 only look: your machine, the open-coding-tools checkout, and your repo. Run the rest from your repo's root, with the checkout beside it.

**4. Copy jstack in.**

```sh
node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
node kitchen/cli/jstack.ts check --kitchen .
node kitchen/invariants/invariants.ts --tighten
```

`sync` puts jstack's shared parts in `kitchen/` and the display's in `dashboard/`, and records each file's hash in `kitchen/jstack.lock`. `check` confirms every copy matches its hash. `sync` refuses while the checkout has uncommitted changes in jstack's shared parts, since the lock records hashes, not a commit: pull to a pushed commit first. `--dry-run` shows the change and writes nothing. The last line writes `kitchen/invariants-baseline.json`, today's counts for the source checks, so the invariants check starts from your repo as it is. What `sync` copies, and why: [jstack and your kitchen](/jstack/kitchen/).

**5. Name the team.** Write `kitchen.config` at your repo's root. Its `[team]` section says which agent command runs as the executive chef and which as a worker agent (a cook). Its `[paths.shared]` section says where the decision trail, the fault log and the to-do lists go. Prep copies both sections from open-coding-tools' own `kitchen.config`, and never writes over one you have.

Then say how agents commit here. `commit learn` reads your last 300 commits and prints a `[commit]` section: the form most subjects use, their types and the folders each scope owns. Read what it prints, then add it:

```sh
node kitchen/cli/jstack.ts commit learn
node kitchen/cli/jstack.ts commit learn >> kitchen.config
```

Prep writes the same text to `.scratch/prep/commit.toml` and adds it only if you say yes. The default is no, so `--yes` leaves it out. What `[commit]` holds: [committing](/jstack/interface/#committing).

**6. Open the board.** The board is the cards under `.plans/`, in areas. Make the first area, `.plans/kitchen/`, with a `README.md` whose front matter gives its cards their ID prefix, and commit it:

```markdown
---
title: The kitchen
prefix: KIT
status: active
---
```

Then make the first card from its front matter, on standard input:

```sh
printf 'title: Write the first order\narea: kitchen\nowner: "Your Name"\n' | node ../open-coding-tools/jstack/orders/orders.ts new --kitchen .
```

This runs the checkout's copy of the card tool, because the kitchen's copy needs the packages step 9 installs. If it says it can't load, the checkout needs its own packages first: `npm --prefix ../open-coding-tools install`. The card starts in Ideas, and is its own commit.

**7. Wire the gates.**

```sh
node kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code
node kitchen/cli/jstack.ts hooks --kitchen . --runtime git
```

The first adds jstack's gates to `.claude/settings.json` for Claude Code and leaves every other entry alone; a second run changes nothing. The second points git's `core.hooksPath` at `kitchen/git-hooks/`, the gates git runs for every commit, whoever makes it. Your own git hooks still run after them. `--dry-run` shows the change and writes nothing. Prep then tries one gate: it hands `kitchen/hooks/archive-not-delete.sh` a `git clean -fdx` and checks it is refused. What each gate refuses is on [the interface](/jstack/interface/).

**8. Describe the kitchen to the display.**

```sh
dashboard/bin/dash init
```

`dash init` writes `dashboard/dash.config.ts` and `dashboard/.gitignore`, and never overwrites a config you have. The config takes its name from your repo, the chef from `git config user.name`, the board as the first screen, and the modules that need no adapter. To set the values up front, pass `--kitchen <name>`, `--chef <name>`, `--port <n>` (3333 by default) or `--modules <id,id>`, in sidebar order; `--dry-run` prints the config and writes nothing. `dashboard/bin/dash config --json` prints what the display will load.

Then add two lines to your `.gitignore`: `.scratch/`, where the display keeps its pid file and log, and `*.md.lock`, which a card write holds for a moment.

Later, to show more: a module built from an adapter, such as `orders` or `cooks`, says how to wire it in its `README.md`. Your adapters go in `dashboard/adapters/`, your own modules in `dashboard/modules/<kitchen>/`, and `dash.config.ts` lists the ids shown. `sync` never writes any of these.

**9. Build the display.**

```sh
dashboard/bin/dash install
```

This runs `npm install`, copies the design system's stylesheets and fonts from the checkout `kitchen/jstack.lock` names, runs `next build`, and makes the owner key. Every write from the display's page needs that key. It lives in your login Keychain (service `jstack dash owner`, account the kitchen's name) with an empty trust list, so macOS asks you each time anything reads it. Its public half goes in `.git/jstack/owner.pub`, which git's gates check every card write against.

**10. Start it.**

```sh
dashboard/bin/dash start
dashboard/bin/dash status
```

The display runs on `127.0.0.1` at the config's port. `dash status` exits 0 when it runs and answers, and `dash stop` stops it. Its pid file and log are in `.scratch/dash/`.

**11. Start it at login, if you want.**

```sh
dashboard/bin/dash service install
```

This writes a per-user launchd agent in `~/Library/LaunchAgents/`, the one file outside your repo, and needs no `sudo`. `dashboard/bin/dash service remove` takes it out.

**12. Commit it.**

```sh
git add -- kitchen dashboard .claude/settings.json .gitignore kitchen.config
git commit -m "Build the kitchen from jstack"
```

`dashboard/.gitignore` keeps out `node_modules/` and the build.

## Your first order

Setup is done. Now give the kitchen its first piece of work.

1. Open the board: `dashboard/bin/dash open`. macOS asks you for the owner key: say Allow, not Always Allow. The page keeps the key for that tab. The board shows five lanes, Ideas, Ready, Doing, Review and Done, and the first card, "Write the first order", waits in Ideas.
2. Open an agent with the executive chef's skill, `kitchen/executive-chef/SKILL.md`, and tell it what you want first. It proposes it as a card in Ideas: its words, its slices, a priority, a size it estimates, and five researched checks, each with its metric.
3. On the board, approve, reject or edit each check in place, refine the words if you want, and approve the card. It moves to Ready; it needs at least one accepted check. Only you can approve it.
4. The executive chef takes the Ready card as its order. It splits the order into slices, opens a worker agent (a cook) for each, sends every finished slice through its tastings, and lands and pushes what passes.
5. When the cooks hand the card back, it waits in Review with their evidence. Check it, and mark it Done. Releases and deploys stay with you.

From then on, every piece of work starts the same way: the executive chef proposes, and you approve. How work moves after that: [Executive chef and cooks](/jstack/executive-chef/).

## From first order to nights away

Setup is the first of eight steps a kitchen grows through. Each removes a step you'd otherwise do by hand.

| Step | Delivers | Done when |
|---|---|---|
| 1 | jstack copied in: the kitchen rules, gates, command line tool, the executive chef's skill, the display | jstack's check passes and the gates are wired; Prep does this step |
| 2 | Your kitchen's own commands, to the contract in `kitchen/cli/CONTRACT.md`, mapped onto what the repo already has | a fresh session reaches its first edit with no step from you |
| 3 | A verification skill that drives your app, and the Feature Map, a list of the features it can drive | a cook drives one mapped feature end to end and keeps the evidence |
| 4 | The display on your real data: your adapters and modules | the board and every module you chose show the kitchen's own records |
| 5 | Invariants: a requirement and its test for every rule, and a [Bend 2](/jstack/decisions/formal-tool/) law for each pure decision rule | the invariants check and every law pass, and you accepted each requirement |
| 6 | The executive chef's loop on one real order with two cooks | every finished slice passes every tasting, with a decision-trail row each |
| 7 | Unattended runs | one night with no step from you; the report shows trails and charts |
| 8 | The sous chef's review: each fault turned into a kitchen change | every new fault links the kitchen change that removed it |

## A new jstack version

See what would change, take it, then rebuild and restart the display:

```sh
node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to . --dry-run
node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
dashboard/bin/dash install
dashboard/bin/dash stop
dashboard/bin/dash start
```

Or run Prep again: it does only the steps a new version changes. If you edited a copied file in place, `sync` refuses and changes nothing: [jstack and your kitchen](/jstack/kitchen/) says what to do.
