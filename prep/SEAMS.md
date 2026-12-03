# Prep's seams

How the run (`prep/src/`, B2) and the screens (`prep/src/show/`, B3) meet. The run never draws; the screens never run
a command. Everything the screens show arrives as an event.

## The command

`prep/prep` is a POSIX `sh` launcher. It requires Bun 1.4.5 on `PATH`, then runs `prep/src/prep.js`
without package auto-install or `.env` loading. The workshop runs the checkout's frozen Bun install.
Kitchen setup still calls `dashboard/bin/dash` and Git's installed gates, which use Node; the dashboard build uses npm.
It sits inside `prep/` because the repo root can't hold both a file and a folder called `prep`. Run it as
`../open-coding-tools/prep/prep` from a kitchen.

## Which face draws the run

`prep.js` picks one face and attaches it before the run starts:

- `prep/src/plain.js` when `--plain`, `--screen-reader` or `--json` is given, when stdin or stdout isn't a TTY, or when
  `prep/src/show/index.js` doesn't exist yet.
- `prep/src/show/index.js` otherwise.

Both export the same thing:

```js
export async function attach(events, flags) {
  // events: the Events object below. Subscribe with events.on(fn).
  // flags: the parsed command line, e.g. { plain, yes, json, dryRun, repo, offline, motion, sound, intro, paper, tier }.
  return { close: async () => {} };   // prep awaits close() before it exits: restore the terminal here
}
```

A face must answer every `ask` event by calling its `reply(value)`. Nothing else is asked of it.

## events.js

```js
import { Events } from "./events.js";
const events = new Events();
const off = events.on((ev) => {});   // every event, in order, synchronously; returns an unsubscribe
events.emit({ type: "note", text: "hi" });
const answer = await events.ask({ id: "port", n: 6, text: "Port", default: 3333 });
```

`ask` emits an `ask` event carrying `reply`. With `--yes` the run doesn't wait: it emits `answer` with `auto: true`
and the default, and never emits `ask`.

## The events

Every event has `type` and `at` (ms since the run started). `n` is the step number, 1 to 12 (1 to 6 on the workshop
route). Text is exactly what the command printed: no colour added, nothing trimmed but the line ending.

| type | fields | when |
|---|---|---|
| `begin` | `route` (`kitchen` or `workshop`, `null` until step 3), `oct`, `dryRun`, `steps: [{n, name, title}]` | first, once |
| `step` | `n`, `name`, `title` | a step starts |
| `command` | `n`, `cmd` (the line as you'd type it), `pid` | a command starts |
| `line` | `n`, `stream` (`out` or `err`), `text` | each line a command prints, split on CR, LF or CRLF |
| `result` | `n`, `cmd`, `exit`, `ms` | a command ends (`exit` is `null` when a signal ended it) |
| `done` | `n`, `ms`, `summary` | a step landed. `summary` is one short fact: `added 212, changed 0, removed 0` |
| `failed` | `n`, `exit`, `cmd`, `code`, `message`, `fix`, `log` | a step failed and the run stops. `fix` is the command's own `fix:` line, or `null`. `code` is the envelope's error code when there is one |
| `skipped` | `n`, `why` | a step didn't run: `already done`, `macOS only`, `you said no` |
| `stopped` | `n`, `cmd`, `time` (`14:07`) | Ctrl-C stopped the running command's process group |
| `sheet` | `repo`, `version`, `kitchen`, `chef`, `port` (all three `null` on the workshop route), `steps: [{n, name, title, state, cmds, writes, network, why}]` | after the probes, before step 4. `state`: `done`, `todo`, `update`, `skip` |
| `ask` | `id`, `n`, `text`, `choices` (`[{value, label}]` or absent for free text), `free` (true when a typed answer is fine as well as a choice), `default`, `reply(value)` | the run needs an answer |
| `answer` | `id`, `n`, `value`, `auto` | an answer was taken |
| `note` | `n` (may be absent), `level` (`info` or `warn`), `text` | a fact worth a line: `not pushed`, `your file now: edit dashboard/dash.config.ts` |
| `end` | `exit`, `summary`, `run` (the manifest path, or `null`) | last, once. `exit` is prep's exit code |

Step names, in order, on the kitchen route: `checks`, `checkout`, `kitchen`, `sync`, `team`, `board`, `gates`,
`card`, `build`, `key`, `login`, `plate`. On the workshop route (the chosen repo is the checkout): `checks`,
`checkout`, `kitchen`, `install`, `docs`, `tests`.

Step 9's three segments light on its own `line` events: `$ npm install`, `copied … to …`, `$ npm run build`.

A dry run sends the same events. Its steps 4 to 12 run only the preview commands, and `step` carries `dry: true`.

## Exit codes

0 done, 1 a step failed or was stopped, 2 could not run (a missing tool, no repo, not a TTY without `--yes`),
3 refused (root, uncommitted changes where prep would write, or in jstack's shared parts).

## Files prep writes

Only under `<repo>/.scratch/prep/`, and never on a dry run: `runs/<time>.json` (the manifest), `logs/<time>/<n>-<name>.log`,
`state.json`, `commit.toml` (step 5's proposed `[commit]`, for the chef to read before saying yes), and a `.gitignore`
holding `*` so git never sees any of it.
