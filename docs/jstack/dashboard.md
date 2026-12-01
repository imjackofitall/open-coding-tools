---
title: "The kitchen display: the chef's view of the kitchen"
nav: The kitchen display
summary: Every kitchen runs one local kitchen display (a KDS, its dashboard), jstack's core copied unchanged plus modules. The chef reads a page; the executive chef and cooks read the same data as JSON or plain text.
order: 4
dog: asleep
---

A module that two kitchens use moves into jstack, so what one kitchen sharpens reaches the others. The core comes from the source kitchen's dashboard, which already has schema-checked sources, an allowlist of commands, one shared sampler, a server-sent event stream, and a requirement with a test for every behaviour.

## Principles

1. **Every value comes from its source as it is now.** A missing or malformed source shows as missing, naming the file, never as zero.
2. **One read, many viewers.** A source is read once per tick per process, however many pages, agents and CLIs are watching.
3. **Send only what is looked at.** A page subscribes to the badges and the open module; nothing else crosses the wire.
4. **Same data for agents and humans.** The page, the JSON endpoint and the CLI all render one derived section.
5. **Local only.** Binds to 127.0.0.1, fetches nothing from the internet itself, carries no analytics, loads no remote fonts or scripts.
6. **Boring stack.** Next.js (built, not `next dev`), React, zod, lucide icons. Nothing a module can't do with those.
7. **First look.** A person seeing a page for the first time knows within seconds what it is, what it tells them, and whether they need to act. Every module's page meets this; see [First look](#first-look).

## Architecture

Built up in two steps. First, how a value reaches the page:

{% drawing "drawings/jstack/dashboard.svg", "", 1 %}

Then the chef's actions, added:

{% drawing "drawings/jstack/dashboard.svg", "", 2 %}

### Core (copied byte-identical into each kitchen)

| Part | Does |
|---|---|
| `sources/files` | reads a path through a zod schema; returns `{ok, value}` or `{ok: false, file, why}` |
| `sources/run` | runs only named commands: fixed argv, argument checked against a pattern, result cached for the command's TTL, never a shell string |
| `sampler` | one timer per process; each module ticks at its own interval; a module whose inputs did not change is not re-derived |
| `stream` | server-sent events; a client subscribes to `badges` plus the modules it shows; patches carry only changed sections; a failed read ends the stream so the page shows Reconnecting, never stale data as live |
| `writes` | each write is declared by a module with its zod input; every write needs the owner key; every write fires `written` so pages update within 200 ms |
| `shell` | sidebar with icon, name and badge; keys 1-9 and 0; narrow-window icon grid; light, dark and system; skip link; each module's h1 first |
| `ui` | Table, Badge, Tile, Sparkline, Bar, CopyChip, Tooltip, Age, Markdown (lazy), Empty and Missing states |
| `cli` | `dash list`, `dash <id>` (plain text table), `dash <id> --json`, `dash check` (budgets below) |
| `config` | `dash.config.ts`: repo name, root, port, enabled modules and their order |

### Module contract

A module is one folder: `modules/<id>/`.

```ts
export default defineModule({
  id: "ci",                       // kebab case, stable: URLs, keys and requirement IDs use it
  title: "Tests and builds",
  icon: FlaskConical,
  summary: "What ran, what failed, what is queued, per machine.",  // first line agents read
  sources: { runs: file("ci/runs.json", Runs), status: command("ciStatus") },
  tick: 2_000,                    // ms; the sampler never reads faster than the slowest source TTL
  derive: (s) => ({ ... }),       // pure: sources in, section out; no IO, no clock (now is a source)
  badge: (sec) => sec.failed.length || null,
  tile: (sec) => ({ label, value, tone }),   // the Overview reads tiles, never other modules' sections
  text: (sec) => rows,            // the CLI's plain table
  View: lazy(() => import("./view")),
  writes: {},                     // optional, declared actions only
});
```

Each module folder also holds `README.md` (frontmatter `title`, `summary`), `derive.test.ts`, one Playwright spec, and, where `derive` encodes a rule, a Bend 2 law for it, linked from the rule's requirement with `Proved: <file>!<law>`, and a conformance test running the law's cases through `derive`.

## Readable by agents

- `dash <id> --json` returns the section with `{source, readAt}` on every value, so a cook's status claim can cite it.
- `dash <id>` prints the same rows as text, at most 40 lines; `--all` for more.
- Each module's zod output schema exports as JSON Schema at `/api/m/<id>/schema`.
- Module READMEs open with a 2-5 line summary; `dash list` prints them.
- Vocabulary is the jstack kitchen's (chef, executive chef, cook, station, slice, lane, plate) plus run, check, receipt and lease. A module uses those words or defines its own in its README.

## First look

Every module meets the rule in jstack's craft: a newcomer understands its page within seconds. The page says what it is in the reader's words, gives its one headline, and says plainly whether anything waits on the chef and what. Codes, IDs and long tables come after. A page that only its builder can read fails, however right its data.

`jstack/dashboard/scripts/first-look.ts` checks it on a running display:

```sh
node jstack/dashboard/scripts/first-look.ts http://127.0.0.1:3335/
```

For each page in the sidebar it waits until the page has finished loading (the shell marks the page's sheet `aria-busy` while any of its sources is still being read), takes a 1280 by 800 screenshot and shows only that to three fresh headless readers. Each runs in an empty folder with no tools and a spending cap, as `cold-read.ts` does. Each answers three questions: what is this page, what is it telling you, and do you need to do anything, and what. The truth comes from the records, never from the page's own words: its title and README summary, its tile and badge as the overview reads them, and its section, the data the display read from the kitchen's files. Where the tile and the records disagree, the records win, so a misleading tile fails its page. A page the display lists but has no module for waits on the chef. Whether to act is scored by code against the badge; a text-only marker scores the rest against the truth. A page's score is the median of its three runs. It passes at 3 of 3. The script prints a table, or JSON with `--json`. It exits 1 if any page fails, and 2 if it could not run: bad arguments, no display, a page still loading after two minutes, or a reader or marker that gave no answer.

**Where it runs:** in the lane of every plate that changes the display (a module, the shell or `dash.config.ts`), against the display built from that plate. A page below 3 of 3 makes the verdict ISSUES, with the reader's wrong answers as the reason. It costs money and takes minutes, so it does not run on every commit.

## Speed budgets

Checked by `dash check` in each kitchen's Gates lane on the kitchen's real data. A miss fails the check. The baseline is makersketch's dashboard, measured on 30 November 2026 by `jstack/dashboard/baseline/measure.mjs` into `baseline/baseline.json`. The machine was busy with other agents (load average 35), so its times read high.

| Measure | Budget | Baseline |
|---|---|---|
| server start, built | 2 s | 0.83 s to listening, as `next dev` |
| page HTML | 100 ms, 50 KB | 24 ms, 24 KB |
| first stream frame, any module | 100 ms, 150 KB | 575 ms median, 868 KB (all 20 sections at once) |
| sampler CPU per tick | 50 ms | 69 ms; every section is serialised every second |
| new source data on the page | 2 s | 2 s (existing requirement) |
| write to page | 200 ms | 200 ms (existing requirement) |
| module switch | 100 ms | not measured |
| initial JS | 150 KB gzip | not measured |

The largest wins: send only the open module and the badges, send summaries and load a record's detail when it is opened, tick each module at its own rate, and skip derive when inputs are unchanged.

Where the 868 KB goes, from the same run:

```mermaid
xychart-beta
  accTitle: First stream frame by section
  accDescr: invariants 247, quality 238, board 201, tests 101, CI pool 22, locks 15, git 13 KB.
  title "First stream frame by section (KB)"
  x-axis ["invariants", "quality", "board", "tests", "CI pool", "locks", "git"]
  y-axis "KB" 0 --> 260
  bar [247, 238, 201, 101, 22, 15, 13]
```

Invariants, quality and the board each miss the budget on their own today. Under the budget, a module sends summaries: a card's title, state and slices, or a requirement's ID and verdict.

## Module catalogue

Generic modules live in jstack and are copied like the core. Kitchen modules live in the kitchen.

| Module | Shows | Adapter a kitchen supplies |
|---|---|---|
| `overview` | tiles from every enabled module, this machine's load, swap and disk | none |
| `orders` | the board: columns, cards, slices, questions waiting on the chef, answer form | a plan reader: frontmatter cards, or a markdown plan index |
| `ci` | latest run per check, queue, runners, failures, flaky, durations | the `ci-status` JSON contract |
| `cooks` | the executive chef, each cook, its station, lease, heartbeat and what it runs | station and lease paths |
| `git` | main, cooks' branches ahead and behind, unpushed, remotes | remotes to compare |
| `invariants` | requirements, their tests, and each `Proved:` law's last result | requirement reader |
| `architecture` | the kitchen's parts and how they connect, drawn from `kitchen.config` and the code, built up one part at a time | none |
| `trail` | decision-trail rows grouped by order, newest first, each with its slice as a label, in the reader's local time | trail paths |
| `faults` | the sous chef's fault log, grouped by cause, and the kitchen changes made | fault log path |
| `machine` | load, swap, disk, simulators | none |

`architecture` follows jstack's [diagram rules](/jstack/diagrams/): generated, never hand-drawn; the reader's words; about 20 arrows at most; a drifted chart fails `dash check`.

## Install the display in a kitchen

One path, run from the kitchen's root. It needs macOS, Node 24 or later, and an `open-coding-tools` checkout. The commands below assume it sits beside the kitchen; change `../open-coding-tools` if not.

1. Copy jstack in. This puts the shared parts in `kitchen/` and the display in `dashboard/`, and records a hash per file in `kitchen/jstack.lock`:

   ```sh
   node ../open-coding-tools/jstack/cli/jstack.ts sync --from ../open-coding-tools/jstack --to .
   node kitchen/cli/jstack.ts check --kitchen .
   ```

   `sync` refuses while the checkout has uncommitted changes in jstack's shared parts, since the lock records hashes and not a commit. Pull to a pushed commit first.

2. Write the kitchen's config. `dash init` writes `dashboard/dash.config.ts` from this repo (its name, the chef from `git config user.name`, the board first, so the display opens on it, then the generic modules that need no adapter) and `dashboard/.gitignore`. It never overwrites a config that exists.

   ```sh
   dashboard/bin/dash init
   ```

   To set the values up front, pass any of `--kitchen <name>`, `--chef <name>`, `--port <n>` and `--modules <id,id>` (in sidebar order, from the modules that need no adapter). `--dry-run` prints the config and writes nothing:

   ```sh
   dashboard/bin/dash init --kitchen plate --port 3340 --modules overview,git,machine --dry-run
   ```

   Then edit `dashboard/dash.config.ts`: pick a free `port` (3333 by default), and wire the modules this kitchen wants. A generic module built from an adapter, such as `orders` or `cooks`, says how in its `README.md`. The kitchen's adapters go in `dashboard/adapters/` and its own modules in `dashboard/modules/<kitchen>/`. `dash.config.ts` exports `modules` (each module's code), `commands` (their allowlisted commands) and the config, whose `modules` lists the ids shown, in sidebar order. `dashboard/bin/dash config` prints what the display loads from it; with `--json` it prints the envelope in `kitchen/cli/CONTRACT.md`, with the launchd label and the Keychain account too.

3. Install and build. This runs `npm install`, copies the design system's stylesheets and fonts from the `open-coding-tools` checkout that `kitchen/jstack.lock` names, runs `next build`, and makes the owner key (`dash key` makes it on its own):

   ```sh
   dashboard/bin/dash install
   ```

4. Run it on `127.0.0.1` at the config's port:

   ```sh
   dashboard/bin/dash start
   dashboard/bin/dash open
   ```

   `dash status` says whether it runs and answers (exit 0) or not (exit 1), and `dash stop` stops it. The pid file and the log are in `.scratch/dash/` under the repo root. The kitchen's `.gitignore` must ignore `.scratch/`.

   Every write from the page needs the owner key. `dash install` makes it once and keeps it in the login Keychain (service `jstack dash owner`, account the config's `kitchen`) with an empty trust list, so macOS asks you each time anything reads it, and writes its public half to `.git/jstack/owner.pub`. `dash open` reads it (say Allow, not Always Allow) and opens the page holding it; the page keeps it for that tab and takes it out of the address. A cook that posts to the display without it gets 403. Every card write is then its own commit, signed with the key, which git's commit gate checks.

5. Start it at login, if wanted. This writes a per-user launchd agent in `~/Library/LaunchAgents/` and needs no sudo:

   ```sh
   dashboard/bin/dash service install
   ```

   `dashboard/bin/dash service remove` takes it out again. The display keeps running until `dash stop`.

6. Commit `kitchen/` and `dashboard/`. `dashboard/.gitignore` keeps out `node_modules/` and the build.

To take a new jstack version, see what would change with `sync --dry-run`, run step 1 again, then:

```sh
dashboard/bin/dash install
dashboard/bin/dash stop
dashboard/bin/dash start
```

`jstack sync` never writes the kitchen's own files: `dashboard/dash.config.ts`, `dashboard/adapters/` and `dashboard/modules/<kitchen>/`. It refuses, changing nothing, when a copied file was edited in place; land that change in jstack first.

## Contribution model

1. The core and generic modules are copied with a `VERSION` and a hash. `dash check` refuses a copied file whose hash differs from jstack's: changes go to jstack first.
2. `jstack sync` copies jstack's core and generic modules into a kitchen and lists what changed.
3. A kitchen module that a second kitchen needs moves to jstack, behind an adapter for the kitchen-specific part.
4. A generic change lands with its tests passing against every kitchen's fixtures, kept in jstack as sample data.
5. Each module carries its own requirements (`<ID>-<n>` with one test each); the core's are `DASH-<n>`.

## Writes

Writes are the chef's actions: answer a question, move a card, archive. A module declares each action, its zod input and the command or file it touches. Nothing else writes, and every write needs the owner key, which only the page `dash open` opened holds.

## No telemetry

Next.js telemetry off (`NEXT_TELEMETRY_DISABLED=1`), a `default-src 'self'` content security policy, fonts and icons bundled, no analytics or error-reporting dependency (refused by `dash check`), and no outbound request from the server except the allowlisted commands.
