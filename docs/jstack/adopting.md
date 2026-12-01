---
title: Building a kitchen
summary: How a repo builds its kitchen from jstack, in the order that removes the chef as meat proxy first, and how kitchens feed what they sharpen back into jstack.
order: 6
---

## In order

| Step | Delivers | Done when |
|---|---|---|
| 1 | Copy jstack in: `worker.md`, the decision trail, the lanes, the shared gates | `jstack check` passes |
| 2 | Knives: the fixed verbs, mapped onto what the repo already has | a fresh session reaches its first edit with no step from the chef |
| 3 | Hands, eyes and the map: the verification skill and its Feature Map | a cook drives one mapped feature end to end and keeps the evidence |
| 4 | The kitchen display: jstack's core, the kitchen's adapters and modules | `dash check` passes on the kitchen's real data |
| 5 | Invariants: a requirement and its test for every rule, and a [Bend 2](/jstack/decisions/formal-tool/) law for each pure decision rule | `invariants.ts --check` passes, every `Proved:` law passes `bend --verdict`, the chef accepted each requirement |
| 6 | The executive chef's loop on one real order with two cooks | every plate passes every lane, with a trail row each |
| 7 | Unattended runs | one night with no step from the chef; the report shows trails and charts |
| 8 | The sous chef's review | every new fault links the kitchen change that removed it |

## How kitchens improve jstack

{% drawing "drawings/jstack/adopting.svg" %}

1. Kitchens copy jstack rather than link it, and record its version and file hashes. `jstack check` refuses a copied file that was edited in place: a change to a shared part lands in jstack first.
2. `jstack sync` copies a new version into a kitchen and lists what changed.
3. A knife or module that a second kitchen needs moves into jstack, with the kitchen-specific part behind an adapter.
4. A jstack change passes against every kitchen's fixtures, kept in jstack as sample data.
5. A kitchen's sous chef can propose a jstack change. The chef approves it.

## Layout of the jstack folder

```
jstack/
  worker.md            the kitchen rules every cook reads first
  craft.md             the code style, philosophy and ways of working
  executive-chef/      the loop skill and ten generic playbooks
  hooks/               the gates every kitchen keeps, with their tests
  cli/                 the verb contract and jstack.ts (sync, check, hooks, card, station, commit)
  trail/               the decision-trail script and its header
  dashboard/           the kitchen display: core, app, generic modules and bin/dash
  test.sh              runs every hook test and every node --test suite
```

`jstack sync` copies `worker.md`, `craft.md`, `executive-chef/`, `hooks/`, `cli/`, `trail/`, `orders/`, `invariants/` and `formal/` into a kitchen's `kitchen/` folder, and the kitchen display's shared parts (`core/`, `app/`, `bin/`, the generic `modules/`, `package.json` and the build config) into its `dashboard/` folder. `jstack check` refuses a copy edited in place. Neither touches the kitchen's own display files: `dashboard/dash.config.ts`, `dashboard/adapters/` and `dashboard/modules/<kitchen>/`.

The documentation, the source of truth for the interface, lives in `docs/jstack/`. `jstack/README.md` lists every file.

## Install jstack and the display

From the kitchen's root, with `open-coding-tools` checked out beside it. jstack's scripts are TypeScript that plain Node 24 or later runs, with no build:

```sh
node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
node kitchen/cli/jstack.ts check --kitchen .
node kitchen/cli/jstack.ts hooks --kitchen . --runtime claude-code
node kitchen/cli/jstack.ts hooks --kitchen . --runtime git
dashboard/bin/dash init
```

`hooks --runtime claude-code` wires jstack's gates into `.claude/settings.json` for Claude Code and leaves every other entry alone; a second run changes nothing. `hooks --runtime git` points git's `core.hooksPath` at `kitchen/git-hooks/`, the gates git runs for every commit whoever makes it (the [interface](/jstack/interface/#gits-gates) says what they refuse); the kitchen's own hooks still run after them. `sync --dry-run` and `hooks --dry-run` show the change and write nothing. Add `*.md.lock` to the kitchen's `.gitignore`: a card write holds `<ID>.md.lock` for a moment.

Edit `dashboard/dash.config.ts` for this kitchen (its port and modules), or give `dash init` the values up front with `--kitchen`, `--chef`, `--port` and `--modules` (`--dry-run` prints the config and writes nothing). `dash config --json` prints the loaded config. Then:

```sh
dashboard/bin/dash install
dashboard/bin/dash start
dashboard/bin/dash open
```

`dash install` also makes the owner key, in the login Keychain. `dash open` asks macOS for it (macOS asks you) and opens the page holding it: every write from the page needs it. [Install the display in a kitchen](/jstack/dashboard/#install-the-display-in-a-kitchen) walks through each step, the owner key and starting at login.
