---
title: Start on your repo
summary: One command, Prep, sets jstack up on your repo, or you can do its steps by hand. Then the executive chef proposes your first card, you approve it into Ready, and the kitchen has its first order.
order: 3
dog: tail-going
---

You need macOS, Node 24 or later, and a checkout of open-coding-tools beside your repo. Then, from your repo's root:

```sh
../open-coding-tools/prep/prep
```

That's Prep. It checks your machine and both repos, then asks a few things: the kitchen's name, who the chef is, whether to add the commit style it read off your history, the display's port and modules, and whether to start the display at login. Then it runs every step below, showing each command as it goes, and commits what it wrote. `--plain` is for a screen reader or a log, `--dry-run` writes nothing, and `prep undo` takes the last run back.

It won't start while a file it would write has uncommitted changes, so your work never mixes with its own. Run it again later and it only does what's left. Without macOS it still copies jstack in and wires the gates, and skips the display.

{% drawing "drawings/jstack/your-repo.svg" %}

## By hand

The same steps, in Prep's order. Its first three only look at your machine, the checkout and your repo.

```sh
# 4. copy jstack in, and record today's counts for the source checks
node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
node kitchen/cli/jstack.ts check --kitchen .
node kitchen/invariants/invariants.ts --tighten
# 5. name the team in kitchen.config, then say how agents commit here
node kitchen/cli/jstack.ts commit learn >> kitchen.config
# 6. open the board: .plans/kitchen/README.md first, then the first card
printf 'title: Write the first order\narea: kitchen\nowner: "Your Name"\n' | node ../open-coding-tools/jstack/orders/orders.ts new --kitchen .
# 7. wire the gates
node kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code
node kitchen/cli/jstack.ts hooks --kitchen . --runtime git
# 8 to 11. describe, build and start the display, and start it at login if you want
dashboard/bin/dash init
dashboard/bin/dash install
dashboard/bin/dash start
dashboard/bin/dash service install
# 12. commit it
git add -- kitchen dashboard .claude/settings.json .gitignore kitchen.config
git commit -m "Build the kitchen from jstack"
```

`sync` puts the shared parts in `kitchen/` and the display in `dashboard/`, with each file's hash in `kitchen/jstack.lock`. It refuses while the checkout has uncommitted changes in jstack, because the lock records hashes, not a commit, so pull to a pushed commit first.

`kitchen.config` names the team: in `[team]`, which agent command runs as the executive chef and which as a cook, and in `[paths.shared]`, where the trail, the fault log and the to-do lists go. Prep copies both from open-coding-tools' own and never writes over yours. `commit learn` reads your last 300 commits and prints a `[commit]` section; read it before you add it. Prep only adds it if you say yes, and `--yes` leaves it out.

The board's first area, `.plans/kitchen/`, needs a `README.md` whose front matter gives the ID prefix (`prefix: KIT`). The first card comes from the checkout's card tool, because the kitchen's copy needs the packages `dash install` brings; if it can't load, run `npm --prefix ../open-coding-tools install`.

`hooks` adds jstack's gates to `.claude/settings.json` and leaves everything else alone, and points git's `core.hooksPath` at `kitchen/git-hooks/`; your own git hooks still run after. Prep then hands one gate a `git clean -fdx` to make sure it's refused.

`dash init` writes `dashboard/dash.config.ts` from your repo (its name, you from `git config user.name`, the board first) and never overwrites one you have. Add `.scratch/` and `*.md.lock` to your `.gitignore`. Your own adapters and modules go in `dashboard/adapters/` and `dashboard/modules/<kitchen>/`, which `sync` never touches.

`dash install` builds the display and makes the owner key every write from its page needs. The key lives in your login Keychain with an empty trust list, so macOS asks you every time anything reads it, and its public half goes in `.git/jstack/owner.pub`, which git's gates check card writes against. The display runs on `127.0.0.1`, port 3333 unless you chose another. `dash service install` writes one launchd agent to `~/Library/LaunchAgents/`, the only file outside your repo, with no `sudo`.

## Your first order

Run `dashboard/bin/dash open`. macOS asks for the owner key: say Allow, not Always Allow. The board shows its five lanes with "Write the first order" waiting in Ideas.

Open an agent with the executive chef's skill, `kitchen/executive-chef/SKILL.md`, and tell it what you want first. It proposes a card with its words, slices, a priority, a size and five researched checks. Approve, reject or edit each check, then approve the card into Ready. It takes it from there as an order: [how work moves](/jstack/executive-chef/). When the card comes back in Review with the cooks' evidence, check it and mark it Done.

## From first order to nights away

Setup is the first of eight steps a kitchen grows through, each one taking a job off you. After it come your kitchen's own commands, to the contract in `kitchen/cli/CONTRACT.md`; a verification skill that drives your app, with a Feature Map of what it can drive; the display on your real data; invariants, a test for every rule and a [Bend 2](/jstack/decisions/formal-tool/) law for each pure decision rule; one real order with two cooks; a night with no step from you; and the sous chef's review turning each fault into a kitchen change.

## A new jstack version

See what would change with `sync --dry-run`, run `sync`, then `dash install`, `dash stop` and `dash start`. Or run Prep again, which only does what the new version changed. If you edited a copied file in place, `sync` refuses and changes nothing: [copied, not linked](/jstack/kitchen/).
