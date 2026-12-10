# jstack

The shared parts a kitchen is built from. The interface they implement is `interface.md`, beside this file, with the
verb contract in `cli/CONTRACT.md`; `docs/jstack/` explains jstack to the people who use it. When this folder's parts
and the interface or the docs disagree, the interface and the docs win and the parts are fixed.

## Layout

| Part | What it is |
|---|---|
| `interface.md` | The interface reference, for kitchen builders and their agents: every part, verb and gate, by who supplies it. Not copied into kitchens. |
| `worker.md` | The kitchen rules. The first line of every brief: `Read <path>/worker.md before anything else.` |
| `craft.md` | The code style, philosophy and ways of working, for any agent or person. |
| `executive-chef/SKILL.md` | The executive chef's loop, with `{kitchen: …}` slots the kitchen fills in. |
| `executive-chef/playbooks/` | Ten generic playbooks: resume, integrate, release, run status, research, bisect, handover, pause, tidy, fault review. |
| `hooks/_native` | Runs the installed agent-tool gate. |
| `hooks/keep-paths-in-repo.sh` | Refuses a write outside the repo. |
| `hooks/scoped-searches.sh` | Refuses a search rooted at `/`, `~`, `..` or the repo root. |
| `hooks/no-scratch-scripts.sh` | Refuses running a one-off script from scratch space, or a heredoc into an interpreter. |
| `hooks/no-in-place-edits.sh` | Refuses `sed -i`, `perl -i` and a redirect or `tee` onto a tracked file. |
| `hooks/archive-not-delete.sh` | Refuses `rm -r`, `git clean` and `find -delete` outside build output and `.scratch/`. |
| `hooks/no-paid-route.sh` | Refuses a paid run (workflow run, rerun, hosted macOS, cloud agent) the chef has not approved in `kitchen.config`. |
| `hooks/no-telemetry.sh` | Refuses a new analytics, crash-reporting or tracing dependency. |
| `hooks/telemetry-packages.txt` | The package globs `no-telemetry.sh` refuses. Without it the gate refuses every manifest change. |
| `hooks/status-claim.sh` | Stop hook: blocks a reply that claims run, queue, push or build state with no command this turn to show it. |
| `hooks/relative-paths.sh` | Refuses an absolute in-repo path in a shell command. |
| `hooks/orders-check.sh` | After an edit under `.plans/`, runs `orders/orders.ts check` and hands every broken card or plan file back to the agent. |
| `hooks/invariants-commit.sh` | Refuses a `fix:` commit that names no known requirement and adds no `Requirement:` line. |
| `hooks/test/` | Tests for archive-not-delete, invariants-commit, no-in-place-edits, no-paid-route, no-telemetry, orders-check, status-claim and the output cap. |
| `orders/orders.ts` | Checks and lists a kitchen's `.plans/`: cards and plan files, stale cards, a new card from front matter. |
| `invariants/invariants` | Checks every requirement block: its tests, its `Proved:` laws and the source-count baseline. See `invariants/README.md`. |
| `formal/laws/*.bend` | Bend 2 laws for jstack's own rules, checked with `bend <file> --verdict`. Why Bend: `jstack/decisions/formal-tool.md`. |
| `git-hooks/_gate` | Runs the installed Git gate: invariants and orders checks, requirement references on fixes and proofs for card changes. |
| `git-hooks/pre-commit`, `git-hooks/commit-msg` | Run `_gate`, then the kitchen's own hook of that name. `jstack hooks --runtime git` points `core.hooksPath` here. |
| `cli/jstack.ts` | Run with `bun --no-install --no-env-file jstack/cli/jstack.ts`. It provides `sync`, `check`, `hooks`, `card`, `station` and the other kitchen verbs. |
| `git-hooks/gate.test.ts` | Tests for the gates and the card commits they check. |
| `trail/trail.ts` | The decision trail: `append` a row, `show` the TSV. See `trail/README.md`. |
| `cli/CONTRACT.md` | The fixed verbs, the `--json` envelope and the exit codes every kitchen CLI follows. |
| `cli/commit.ts` | `jstack commit`: `kitchen.config`'s `[commit]` as data, the plan from `git status` and numstat, apply through the repo's hooks, and `learn` from history. |
| `cli/quote.ts` | Shell quoting for the `fix` commands the CLI prints. |
| `cli/*.test.ts` | Tests for `jstack.ts`, its card, station and commit verbs, and for `dashboard/bin/dash init` and `dash config`. |
| `dashboard/` | The kitchen display's core. See `dashboard/README.md`. |
| `test.sh` | Runs every test suite below. |

`jstack sync` copies `worker.md`, `craft.md`, `executive-chef/`, `hooks/`, `git-hooks/`, `cli/`, `trail/`, `orders/`, `invariants/` and
`formal/` into a kitchen's `kitchen/`, and the display's shared parts into its `dashboard/`. Not this README or
`test.sh`.

## Exit codes

Two sets, for two callers:

- A tool-call gate exits 2 to block, reason on stderr, and 0 to allow: the agent runtime's protocol.
  `status-claim.sh` exits 0 and prints `{"decision": "block", "reason": …}`, as a Stop hook must.
- A CLI verb exits 0 done, 1 issues, 2 could not run, 3 refused, with the envelope in `cli/CONTRACT.md`.

## Tests

From the repo root:

```sh
jstack/test.sh
```

It runs the shell checks, Bun tests, TypeScript checks and invariants at once, up to one per core, with one Bun
per test file, and reports each in a fixed order. Install the native tools with
`bash jstack/harness/go/install.sh` using Go 1.27.4, and the workspace dependencies with `bun run install:frozen`
using Bun 1.4.5. Failing suite logs go to `.scratch/test/jstack/`.

`jstack/test.sh --at <ref>` runs the same checks on a clean copy of the given commit.

Run `bun run test` from `jstack/dashboard/` for the dashboard unit tests.
