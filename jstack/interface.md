# The interface

The reference for building a kitchen from jstack, and for the agents that work in one: every part, sorted by who supplies it. A kitchen copies jstack's parts in unchanged and supplies the rest. "You" here is the chef, the human who owns the kitchen. What jstack is and how to use it are on [the docs site](../docs/jstack/index.md); setting a kitchen up is [Start on your repo](../docs/jstack/adopting.md).

The names are fixed, so any executive chef can work in any kitchen. `jstack check` refuses a copied part that was edited in place, so a fix to a shared part goes into jstack first: [jstack and your kitchen](../docs/jstack/kitchen.md).

## The parts

What the cooks, the worker agents, stand on, and what keeps them honest.

![The parts of a kitchen: what jstack ships in pink, what your kitchen adds in tan, and the gates, lanes and display that keep the cooks honest](../docs/drawings/jstack/interface.svg)

| Part | jstack ships | Your kitchen supplies |
|---|---|---|
| Rules | `worker.md`, the kitchen rules, and `craft.md` | its own rules file, `AGENTS.md`, which points at them |
| Commands | `jstack.ts`, with seven verbs, and the display's `dash` | its own commands, with names jstack fixes |
| Gates | the tool-call hooks and git's hooks | the wiring, with `jstack hooks` |
| The executive chef | its skill and ten playbooks | nothing; it may add playbooks of its own |
| The code's rules | the invariants check, the orders check and the trail tool | its requirements, their tests and their Bend 2 laws |
| Checking a hand-in | the four verification lanes every kitchen runs | its verification skill, its Feature Map and any lanes of its own |
| The display | its core, the board and the modules that need no adapter | `dash.config.ts`, its adapters and its own modules |

## 1. Your kitchen's map

The map is what your kitchen writes about itself, so the cooks stay on a narrow path (the glossary calls it kitchen layout and prep). jstack ships none of it.

- One rules file the cooks read (`AGENTS.md`, with `CLAUDE.md` importing it). It points at enforcement and never restates it.
- Invariants for each part of the app, in two forms. A requirement block with one test (`Relied on:`). And, for the part's pure decision rules, a [Bend 2](decisions/formal-tool.md) law the block links with `Proved: <file>!<law>`. The chef accepts the requirement's words; the cooks write the model, the law and its proof, and `bend <file> --verdict` checks it. The block's test runs the law's cases through the real code, so the model and the code cannot drift. No cook deletes or weakens an accepted requirement or its law to pass.
- `kitchen.config`: paths, stations, verification lanes, the gate map, budgets, how the repo commits, and the [orchestrator and agent harnesses](../docs/jstack/orchestrator.md) the kitchen runs on. Every script reads paths from it, never a hard-coded home folder or repo name.

## 2. Commands

A kitchen's commands are its knives: small tools an agent runs instead of improvising. jstack ships some; each kitchen writes the rest, to names jstack fixes. Every verb of `jstack.ts` and of your kitchen's own tool takes `--json` and answers with one envelope, and its exit code says what happened: 0 done, 1 found issues, 2 could not run, 3 refused. The envelope, the exit codes and each verb's arguments are in [`cli/CONTRACT.md`](cli/CONTRACT.md), which `sync` copies to `kitchen/cli/CONTRACT.md`.

### What jstack ships

`jstack.ts`, run as `bun --no-install --no-env-file kitchen/cli/jstack.ts <verb>`. Its `--help` lists every verb, and each verb's `--help` its full form.

| Verb | Does |
|---|---|
| `sync` | copies jstack's shared parts into `kitchen/` and `dashboard/`, and records each file's hash |
| `check` | refuses any copied file edited in place, naming each one |
| `hooks` | wires the gates into Claude Code's settings, or git's gates into the repo |
| `card` | the agents' side of the board: eight verbs, [below](#the-card-verbs) |
| `station` | each cook's own working copy and its lease, below |
| `canvas` | `canvas tidy` lays out every cook's window on the nodeterm canvas |
| `commit` | commits the repo's own way, from `kitchen.config`: [committing](#committing) |

A station is a git worktree at `.stations/<slice>`, on the branch `slice/<slice>`, leased to one cook:

| Station verb | Does |
|---|---|
| `station new` | makes the station, clones its dependencies and leases it to one cook |
| `station list` | each station's holder, heartbeat age and commits ahead of main |
| `station lease` | the cook's check before each edit: exits 3 once the lease is gone |
| `station reclaim` | takes a quiet cook's lease back, so a fresh cook can take the station |
| `station land` | fast-forwards local main to the slice's head, never over uncommitted work |
| `station done` | removes a station once every commit on it is on main |

How the executive chef uses them, from opening a cook to landing its slice: [How work moves](../docs/jstack/executive-chef.md).

The display has its own command, `dashboard/bin/dash`, with the verbs `init`, `config`, `install`, `key`, `start`, `stop`, `status`, `open` and `service`. How to run each in order: [Start on your repo](../docs/jstack/adopting.md).

### What your kitchen supplies

jstack ships none of these. `CONTRACT.md` fixes their names and arguments, and your kitchen writes each one over what your repo already has. A kitchen may add more.

| Verb | Answers |
|---|---|
| `doctor` | is this machine and toolchain ready, and is telemetry off |
| `status` | per repo: branch, uncommitted, unlanded, unpushed, last tag |
| `check` | the kitchen's gates for the changed paths, under its locks; it also runs jstack's `check` |
| `ci-status` | runs, queue and failures: local results first, GitHub only with ETag reads and a poll budget |
| `snapshot`, `screenshot` | hands and eyes: the app's state and its picture |
| `handover` | a short, task-only file for the next agent, copied to the clipboard |
| `archive` | moves a path aside instead of deleting it |

Your kitchen's own `check` takes `--base REF` and gives one JSON result keyed by tree. It is the Gates lane every hand-in goes through.

The verification skill is yours too. It wraps `snapshot` and `screenshot` with launch, drive, evidence and cleanup steps, and owns the Feature Map: `features/README.md` plus one file per feature, each saying what the feature is, how a user reaches it, how to drive it and what proves it works. Both follow pstack's `create-verification-skill`.

### The card verbs

Agents work [the board](../docs/jstack/board.md) through `bun --no-install --no-env-file kitchen/cli/jstack.ts card`, which every kitchen gets from jstack. The board page says what a card is, its lanes, and which moves only the chef makes. The verbs read and write through the display's card library, so install the display's dependencies with `dashboard/bin/dash install`. In a kitchen that keeps its cards in git, every card write, the agent's or the human's, is its own commit (`card: <ID> <what>`) with a proof git's commit gate checks ([a card's proof](#a-cards-proof)).

| Verb | Does |
|---|---|
| `card list [--ready]` | every card, or only the ones a human marked Ready; an archived card is marked so, and never listed as ready. It keeps its file and ID, so no new card takes its number |
| `card show <id>` | one card: the human's words, its acceptance items, claims, suggestions and log |
| `card lint [<id>]` | checks one card or the whole board for authoring gaps, without running its checks or changing it. `propose`, `suggest` and `edit` report the same findings immediately after a successful write |
| `card propose <area> --title <line> --agent <name> [--body <text>] [--priority P0-P3] [--slice <line>]… [--check <line> (--command <command> \| --look <why>)]… [--estimate <range> --confidence 1-5 --why <line>]` | proposes an idea in the area, the agent named on it, with its slices, a proposed priority, five researched checks as suggested checks, each with its metric, and the agent's estimate of its size |
| `card take <id> --agent <name>` | takes a Ready card and moves it to Doing |
| `card claim <id> <item> --result pass\|fail --evidence <ref> --note <line>` | says an acceptance item passes or fails, and points at the proof |
| `card suggest <id> <text>` | proposes a change for a human to accept or reject |
| `card suggest <id> --estimate <range> --confidence 1-5 --why <line>` | sizes an idea card: a range in % of the chef's weekly limit (`0.3-0.7`), how sure the agent is (5: the same kind of work measured lately; 1: a guess) and why. Once the chef changes the range, no agent's estimate replaces it |
| `card suggest <id> --check <line> (--command <command> \| --look <why>) …` | on an idea card, suggests five checks, as `card propose --check` does. Each carries its metric, set by the agent: `--command`, the command that proves it, or `--look` and why no command can, only when none can (the chef looks; at most one a card, kept last, CARD-7). Accepting one makes it an acceptance item, and needs the owner key. A new set closes the agent's open checks as replaced |
| `card suggest <id> --words <text> [--slice <line>]…` or `card suggest <id> --slice <line>…` | suggests new words for the card: `--words` (with its slices) as a whole new body, or `--slice` alone as a new slices list in the card's own words. Accepting needs the owner key. A newer suggestion closes the agent's open one as replaced |
| `card review <id>` | hands a Doing card back to a human once every item has a claim |
| `card verify <id> [<item>] --agent <name> [--at <commit>]` | a reviewing cook's or the executive chef's, never the writing cook's: runs the card's command checks at a landed commit a reviewing cook passed (default `main`). Each that passes is verified pass, signed as the agent, with no owner key; each that fails stays unverified, its output in the log. Only look checks then wait on the chef, and the executive chef may move a card whose checks all passed to Done |
| `card log <id> <text>` | adds one line to the card's log |
| `card merge`, `split`, `edit`, `archive`, `priority`, `size`, `decide`, `move`, `undo` | the executive chef's verbs (card decision 18), with their arguments in [his skill](executive-chef/SKILL.md#cards). Each needs `--chef <name>` and is one commit signed as him. `card merge <into> <from>` gives `<into>` the words and checks of `<from>` and archives `<from>`; `card edit` sets a new metric for each check or open suggested check it names, each `--check` followed by its own options |

### Committing

Each repo commits its own way, and the way is written down in `kitchen.config` under `[commit]`, so the agent that commits needs no memory of it. One repo writes `feat(booking-ui): …`; this repo writes `feat(board): …` for code and `trail: …` for its records. Whoever finishes a piece of work runs `commit plan` and `commit apply`, so nothing waits on someone else to commit it.

```toml
[commit]
form = "{type}({scope}): {subject}"   # or "{scope}: {subject}", or "{subject}"
types = ["feat", "fix", "docs", "chore", "test"]
never = [".env*", "*.pem", "*.key"]   # no agent ever commits these

[[commit.record]]                     # records commit together, as their own commit
scope = "trail"
paths = ["work/trail"]
form = "{scope}: {subject}"           # a record can keep a form of its own

[[commit.scope]]                      # first match wins, so the deeper folder goes first
scope = "board"
paths = ["jstack/dashboard/modules/board"]

[[commit.scope]]
scope = "dashboard"
paths = ["jstack/dashboard"]
```

Paths read as `.gitignore` reads them: a slash anywhere but the end ties the path to the repo's top, a name without one matches at any depth, and a folder takes everything in it. A rule can name a `type` its commits always take; otherwise a group of only `.md` files takes `docs`, only tests takes `test`, and anything else takes the first type in the list. The files the chef is working on himself go in git's config, not the tracked file, and they hold in every station: `git config --add jstack.commit.hold docs/jstack/index.md` (`git config --unset jstack.commit.hold <path>` lets it go).

- **`commit plan`** reads `git status` and `git diff --numstat` and proposes the commits: one for each record and each scope, with a message in the repo's form. A path no rule places stands alone, flagged, and the verb exits 1. Paths under `never`, held by the chef, or in a merge conflict go in no commit, listed as held. `--json` gives the plan as data.
- **`commit apply`** makes the planned commits with their paths named, through the repo's own hooks and never with `--no-verify`. It leaves out flagged commits, and anything already staged that isn't in the plan. The first commit git refuses stops the rest, with exit 3 and git's reason.
- **`commit learn`** reads the last 300 commits and writes a `[commit]` from them: the form most subjects use, their types, the folders each scope owns, and the records. It prints `kitchen.config` text to check before you add it.

The plan's subjects only say what changed (`update 3 files in jstack/cli`). The agent writes the reason into each subject in `commit plan --json`, then runs `commit apply --plan <that file>` (`-` reads stdin). Apply checks each message against the form and the types, and refuses the whole plan, committing nothing, if a path is held back, has no change, or appears twice. A commit with an agent's own lines among other people's uncommitted edits in the same file still needs a line-by-line tool (omp's `commit` in eval), since `apply` commits whole files.

Prep, the guided setup, proposes `[commit]` when it sets up a kitchen: step 5 runs `commit learn` on the kitchen's history, writes the proposal to `.scratch/prep/commit.toml`, and adds it to `kitchen.config` only if the chef says yes. The default is no, so `--yes` never adds it.

## 3. The kitchen rules

The kitchen rules are `worker.md`, which jstack ships and `sync` copies to `kitchen/worker.md`. Every cook reads it first: the first line of every brief says so. Read it whole, in [`jstack/worker.md`](worker.md); this page doesn't summarise it, so the two can't drift apart.

Beside it, [`craft.md`](craft.md) says how good code and writing look. What a brief adds to the rules is on [How work moves](../docs/jstack/executive-chef.md#opening-a-cook).

## 4. Gates every kitchen keeps

A gate is a check that refuses an action, whoever asks for it. One change meets four of them on its way out of the kitchen:

![Where the gates bite: a cook's action passes the hooks and its commit passes git's gates, making a hand-in; the gates and a reviewing cook check it before the executive chef lands it on main and pushes; you, the chef, are the last gate before a release or a deploy](../docs/drawings/jstack/gates.svg)

jstack ships the first two, below. The gates and review are on [How work moves](../docs/jstack/executive-chef.md#gates-and-review), and what waits on you is on [the overview](../docs/jstack/index.md#who-decides-what).

### Before a tool runs

The tool-call gates are in `kitchen/hooks/`. Each exits 2 to block, with the reason on stderr. They bind only the agent runtime they're wired into, so the rules that must hold for every agent and the human also live in git, below.

| Gate | File |
|---|---|
| Repo-only paths | `keep-paths-in-repo.sh` |
| Scoped searches | `scoped-searches.sh` |
| No scratch scripts | `no-scratch-scripts.sh` |
| No in-place edits | `no-in-place-edits.sh` |
| Archive rather than delete | `archive-not-delete.sh` |
| No paid route without the chef's approval in `kitchen.config` | `no-paid-route.sh` |
| No new telemetry (the names are in `telemetry-packages.txt`) | `no-telemetry.sh` |
| Status claims: a reply that states run, queue, push or build state cites a command run this turn | `status-claim.sh` (a Stop hook) |
| Orders still hold after an edit under `.plans/`: the cards and plan files keep their format and rules | `orders-check.sh` (after the edit) |
| A fix commit names the requirement it restores, or adds one | `invariants-commit.sh` |
| A cap on hook output: a reason over 4 KB is cut and kept whole in `.scratch/hooks/` | `tool-hooks`, the native binary built from `hooks/go/` that every gate runs |

`relative-paths.sh` also ships: it asks for repo-relative paths in shell commands. `tool-hooks` reads both Claude Code's and omp's tool names. `jstack hooks` wires the gates into Claude Code; another runtime needs its own wiring.

### Git's gates

`bun --no-install --no-env-file kitchen/cli/jstack.ts hooks --kitchen . --runtime git` points `core.hooksPath` at the git hooks in `kitchen/git-hooks/`. Git runs them for every commit, whoever makes it, agent or human. The hooks path the kitchen had before is kept in `git config jstack.hooks.chain`, and its hooks still run after jstack's.

| Hook | Refuses a commit when |
|---|---|
| `pre-commit` | the invariants check fails (when the commit stages anything outside `.plans/`), or the orders check fails (when it stages anything under `.plans/`) |
| `commit-msg` | a `fix:` names no requirement and adds none; or a card changes without its proof |

### A card's proof

Git's `commit-msg` gate holds the line between what an agent may change on a card and what only a human may, as [the board](../docs/jstack/board.md) sets it.

A card's proof is a `Card-Write:` line in the commit message, an HMAC over the change keyed by `.git/jstack/card.key`, which only `jstack card` and the display write. A change only a human makes also needs a `Card-Owner:` line, signed with the owner key, or, for any of them but a verdict, the executive chef's `Card-Chef:` line (an HMAC keyed by `.git/jstack/chef.key`) and `Card-By: <name>`, which the board's History lists. Those changes are:

- a new card, other than an agent's proposed idea (an idea with its agent set, no priority, no acceptance items, no suggestions but its agent's open suggested checks, and no size but its agent's estimate);
- a move to Ready, Done or Idea;
- a verdict, the card's words or its priority;
- a size the chef sets (an agent only estimates an idea the chef has not sized);
- archiving a card or bringing it back;
- a decided suggestion, accepting a suggested check or new words among them (an agent's newer set closing its own open ones as replaced is not one).

The owner key's seed is kept only sealed to a Secure Enclave key on the chef's Mac, made by `dash install` through jstack's owner-key helper, so his fingerprint, or his login password, opens it each time, whichever program asks; its public half is `.git/jstack/owner.pub`. `dash open` reads the seed once, registers it with the running display, and opens the page (`dash open --canvas`: a window in the chef's canvas) at a one-time code for it, never the seed: the page trades the code once, within 60 seconds, and keeps the seed for its tab. Every page write carries it; a page opened without it is read only, and says so. A card is never deleted, and a card with edits nobody committed is refused before anything is written.

What this stops: a cook editing a card file, a cook calling the card library as the human, and a cook posting to the display. What it doesn't: a process that turns the hooks off or commits with `--no-verify`, and one that reads `card.key` to forge a write an agent could make anyway. A card commit made that way has no valid proof line, so it shows, and the owner's signature can't be made without the human saying yes.

## 5. Budgets

A kitchen's budgets, for Actions minutes, GitHub API calls and telemetry, live in `kitchen.config`. What they are and why: [Where cooking happens](where-to-cook.md#budgets).

## Not in the interface

Model routing per role. jstack leaves the model to the runtime; pstack picks one per role.

The orchestrator and the agent harnesses. The interface states what each must do ([Orchestrator and agent harness](../docs/jstack/orchestrator.md)); the kitchen picks them.
