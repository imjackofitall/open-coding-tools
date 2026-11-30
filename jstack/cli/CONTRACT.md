# The verb contract

Every kitchen CLI follows this. `jstack.py` here is the first one.

## Verbs

The names are fixed (`docs/jstack/interface.md` §2). A kitchen may add its own.

| Verb | Arguments |
|---|---|
| `doctor` | none |
| `status` | none |
| `check` | `[--base REF]` |
| `ci-status` | none |
| `station new` | `<slice>` |
| `station list` | none |
| `station reclaim` | `<slice>` |
| `station done` | `[<slice>]` (the station you are in when omitted) |
| `snapshot` | none |
| `screenshot` | none |
| `handover` | none |
| `archive` | `<path>` |

Every verb takes `--json`. Without it, a short text summary; errors go to stderr.

A kitchen's `check` also runs `jstack.py check --kitchen <kitchen dir>`, and its `sync` runs
`jstack.py sync --from <jstack dir> --to <kitchen dir>`.

## The envelope

With `--json`, one object on stdout:

```json
{
  "verb": "check",
  "exit": 3,
  "ok": false,
  "data": {},
  "errors": [{"code": "edited-in-place", "message": "what is wrong", "fix": "the exact next command"}],
  "sources": [{"source": "the file or command read", "readAt": "2026-11-30T09:00:00+00:00"}]
}
```

- `ok` is `exit == 0`. `exit` equals the process exit code.
- `data` is the verb's result, or `null` when it could not run.
- `sources` names everything the result was read from, with when.

## Exit codes

| Code | Means |
|---|---|
| 0 | done, or passed |
| 1 | ran, and found issues |
| 2 | could not run (missing input, unreadable file); nothing changed |
| 3 | refused (a gate, the lock, the sign-off list); nothing changed |

## Refusals

Every error's `fix` is the exact next command to run, not advice. There is no flag that skips a refusal.

## jstack.py

- `sync --from <jstack dir> --to <kitchen dir>` copies `worker.md`, `hooks/`, `trail/`, `executive-chef/`
  and `cli/` into `<kitchen>/kitchen/`, and the display's `core/`, `app/`, `bin/`, `modules/`, `package.json`,
  `tsconfig.json`, `next.config.ts`, `proxy.ts`, `vitest.config.ts` and `VERSION` into `<kitchen>/dashboard/`.
  Lock entries under `dashboard/` live there; every other entry lives under `kitchen/`. The kitchen's own
  `dashboard/dash.config.ts`, `dashboard/adapters/` and `dashboard/modules/<kitchen>/` are never written.
  It writes `kitchen/jstack.lock`: the version (jstack's `VERSION` file,
  or a hash of the file list), where jstack was relative to the kitchen, and a sha256 per file. It prints
  what was added, changed and removed. It refuses, changing nothing, when a copy was edited in place or a
  kitchen file sits where jstack now ships one. With `--dry-run` it reports the same `added`, `changed`,
  `removed` and any refusal, with `dryRun: true`, and writes nothing.
- `check --kitchen <kitchen dir>` exits 3 naming every copied file edited or deleted in place, 0 otherwise.
  Files the kitchen added itself (in `kitchen/executive-chef/`, say) are not jstack's and are not checked.
- `hooks --kitchen <kitchen dir> --runtime claude-code [--dry-run]` merges the gates in `kitchen/hooks/` into
  `<kitchen>/.claude/settings.json` as `$CLAUDE_PROJECT_DIR/kitchen/hooks/<gate>.sh` commands: the Bash-only
  gates under `PreToolUse` matcher `Bash`, the gates that also read file writes under
  `Bash|Write|Edit|MultiEdit|NotebookEdit`, and `status-claim` under `Stop`. Every other entry is left alone,
  and a second run changes nothing. `data` lists the gates `added` and those already `wired`. `--dry-run`
  writes nothing. Claude Code is the only runtime until omp has a documented hook bridge.

## dash

`dashboard/bin/dash` is the display's CLI. Two of its verbs are for scripts:

- `init [--kitchen <name>] [--chef <name>] [--port <n>] [--modules <id,id>] [--dry-run]` writes the starter
  `dash.config.ts` with these values in place of its guesses. `--modules` picks, in sidebar order, from the
  modules `init` can wire without an adapter. `--dry-run` prints the config and writes nothing.
- `config --json` reads the loaded config and prints the envelope: `data` has `kitchen`, `chef`, `port`,
  `modules`, `root` (the repo root, absolute), `label` (the launchd agent's) and `keychain` (the owner token's
  `service` and `account`). It exits 2 with `no-config` when there is no `dash.config.ts`.
