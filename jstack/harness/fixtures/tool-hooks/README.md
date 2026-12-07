# Tool-hook replay (BT-2-S2)

`jstack/cli/jstack.ts` syncs `jstack/hooks/` to `kitchen/hooks/`. Its `GATES` registry emits these Claude Code commands (`$CLAUDE_PROJECT_DIR/kitchen/hooks/<name>.sh`). No omp hook bridge is registered by jstack or Prep; lower-case payloads are supported and replayed, not a claim of omp wiring. Git lifecycle hooks are separate.

| Event | Matcher | Commands | Decision the caller sees |
|---|---|---|---|
| PreToolUse | Bash | `archive-not-delete`, `invariants-commit`, `no-in-place-edits`, `no-scratch-scripts`, `relative-paths`, `scoped-searches` | Silent exit 0 allows; exit 2 blocks with stderr feedback, before permissions. |
| PreToolUse | Bash, Write, Edit, MultiEdit, NotebookEdit | `keep-paths-in-repo`, `no-paid-route`, `no-telemetry` | Same, with file tool payloads as well as shell input. |
| PostToolUse | Bash, Write, Edit, MultiEdit, NotebookEdit | `orders-check` | Silent exit 0 or exit 2 with breaches and fixes after the edit, not a rollback. |
| Stop | None | `status-claim` | Exit 0 for both outcomes; JSON `decision: "block"` with `reason` blocks once. Empty stdout allows. |

- All eleven scripts source `_common.sh`. It has no independent registration. Its `deny` sends stderr and exit 2, and stores overlong reasons in `.scratch/hooks/` with a UTF-8-safe capped stderr excerpt. `archive-not-delete` and `no-in-place-edits` also use `split_commands` and `find_command`.
- `jstack/prep/src/steps.js` and `jstack/prep/src/flow.js` register the Claude Code hooks, then call the installed `archive-not-delete.sh` via Bash with inert `git clean -fdx` input. Prep requires exit 2. The preview and `jstack/prep/src/show/demo.js` display this smoke call, not another gate.
- `jstack/test.sh` and the BT-2-S2 cook check run the eight shell tests. `jstack/cli/jstack.test.ts` checks registration of all shipped gates. `output-cap.test.sh` exercises the shared log contract via `relative-paths`.
- Runtime calls in the leaf scripts: `invariants-commit` reads known IDs from the Invariants `--json` envelope even if the check exits 1; `orders-check` calls `orders.ts check`; `no-paid-route` reads approvals and cloud command names from the main checkout's config using the same TOML grammar as before. All three use Bun on PATH. No rules or registrations were removed.

From a checkout with its existing frozen dependencies installed, use Bun 1.4.5:

```sh
bun jstack/harness/fixtures/tool-hooks/replay.ts
for test in jstack/hooks/test/*.test.sh; do bash "$test" || exit; done
```

The three runtime-backed shell tests use Bun 1.4.5 on PATH, or resolve the same pinned `bun@1.4.5` via the cook check's npm fallback. Installed hooks never use that fallback.

Replay builds a disposable synced-layout kitchen, stages one inert text file, and sends the inputs from `cases.json` as JSON to the real scripts. The payload commands never run. It asserts exact exits, stdout and stderr with temporary paths normalised; for the capped denial it also checks the excerpt and the full saved reason. `$ROOT`, `$PARENT` and `$LONG` are fixture tokens (`$LONG` is `src/` + 3,000 `é` + `/x.ts`). Its child PATH contains pinned Bun and an allowlist of OS tools, never Node or npm.

For matched samples against the pre-slice checkout at `f57170f`, pass a clean snapshot and the actual Node binary (not a package-manager shim). The same run checks all baseline results, then reports raw milliseconds for shared startup and full hook invocations, alternating baseline and candidate order. Each sample includes a fresh Bash process; full samples also include the downstream check, where applicable.

```sh
base=$(mktemp -d)
git archive f57170f jstack/hooks jstack/invariants jstack/orders jstack/dashboard/core/cards | tar -x -C "$base"
bun jstack/harness/fixtures/tool-hooks/replay.ts --benchmark "$base" "$(node -p process.execPath)"
```
