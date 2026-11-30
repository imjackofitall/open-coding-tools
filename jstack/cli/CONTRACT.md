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
  kitchen file sits where jstack now ships one.
- `check --kitchen <kitchen dir>` exits 3 naming every copied file edited or deleted in place, 0 otherwise.
  Files the kitchen added itself (in `kitchen/executive-chef/`, say) are not jstack's and are not checked.
