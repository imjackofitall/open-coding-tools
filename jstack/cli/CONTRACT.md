# The verb contract

Every kitchen CLI follows this. Install jstack's native commands from the source checkout:

```sh
GO=/path/to/go1.27.4/bin/go bash jstack/harness/go/install.sh
GO=/path/to/go1.27.4/bin/go bash jstack/harness/go/install.sh /absolute/kitchen
```

Use the first command for the checkout alone, or the second to build once and install in both roots.
In a cook station the pinned compiler is `${COOK_ORCH%/orchestration}/toolchains/go1.27.4/bin/go`.
Both roots get `.scratch/jstack-bin/{jstack,go-core,invariants,git-gate,tool-hooks}`. These executables
stay outside the sync lock. Install them before registering hooks. No hook or launch builds tools.
Use Go 1.27.4 to install; the installed tools do not need Go, Node or npm. Use Bun 1.4.5 on `PATH`
for the orders front matter and acceptance store adapters, board and visual commands, the station
and commit commands, and the existing Core test suites. Canvas launch still runs Bun directly.
Linked worktrees share the main checkout's install unless they have one of their own.
An explicit absolute `JSTACK_NATIVE_DIR` shares an install with detached or disposable checkouts.

## Verbs

The names are fixed (jstack's `jstack/interface.md` §2). A kitchen may add its own.

| Verb | Arguments |
|---|---|
| `doctor` | none |
| `status` | none |
| `check` | `[--base REF]` |
| `ci-status` | none |
| `station new` | `<slice> --holder <cook>` |
| `station list` | none |
| `station lease` | `[<slice>] --holder <cook>` (the station you are in when omitted) |
| `station reclaim` | `<slice>` |
| `station land` | `<slice>` |
| `station done` | `[<slice>]` (the station you are in when omitted) |
| `snapshot` | none |
| `screenshot` | none |
| `handover` | none |
| `archive` | `<path>` |

Every verb takes `--json`. Without it, a short text summary; errors go to stderr.

To sync and check, run these from the source checkout after installation:

```sh
source_root=$PWD
kitchen=/absolute/kitchen
"$source_root/.scratch/jstack-bin/jstack" sync --from "$source_root/jstack" --to "$kitchen"
"$kitchen/.scratch/jstack-bin/jstack" check --kitchen "$kitchen"
"$kitchen/.scratch/jstack-bin/invariants" --check --root "$kitchen"
"$kitchen/.scratch/jstack-bin/jstack" hooks --kitchen "$kitchen" --runtime git
"$kitchen/.scratch/jstack-bin/jstack" hooks --kitchen "$kitchen" --runtime claude-code
```

Use these executable paths directly for automated callers. The Bun `cli/jstack.ts` entry forwards
named native verbs to the installed executables; it does not run a second implementation.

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

## jstack

- `sync --from <jstack dir> --to <kitchen dir>` copies `worker.md`, `craft.md`, `hooks/`, `git-hooks/`, `trail/`,
  `executive-chef/`, `cli/`, `orders/`, `invariants/` and `formal/` into `<kitchen>/kitchen/`, and the display's `core/`, `app/`,
  `bin/`, `modules/`, `package.json`, `tsconfig.json`, `next.config.ts`, `proxy.ts`, `vitest.config.ts` and
  `VERSION` into `<kitchen>/dashboard/`, all but the display's tests (`*.test.ts`, `*.test.tsx`): they read
  jstack's fixtures, which a kitchen does not get, and a kitchen's build type-checks every file there.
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
  `Bash|Write|Edit|MultiEdit|NotebookEdit`, `orders-check` under `PostToolUse` with that matcher (it runs once
  an edit has landed), and `status-claim` under `Stop`. Every other entry is left alone,
  and a second run changes nothing. `data` lists the gates `added` and those already `wired`. `--dry-run`
  writes nothing. Claude Code is the only agent runtime until omp has a documented hook bridge; git's gates, below,
  bind every runtime.
- `hooks --kitchen <kitchen dir> --runtime git [--dry-run]` sets git's `core.hooksPath` to `kitchen/git-hooks`
  (`jstack/git-hooks` in jstack's own repo), so git runs jstack's gates on every commit, whoever makes it. The path it
  replaces goes in `git config jstack.hooks.chain`, and the hooks there still run after jstack's. `data` holds
  `runtime`, `hooksPath`, `was` (the old path or null), `chain`, `changed` and `dryRun`; a second run changes
  nothing. It exits 2 with `no-git-hooks` before sync, or `not-a-repo` when the kitchen is not a repo's top. In a
  kitchen whose binding is `live` it is the chef's signed write below; a `revoked` binding refuses it (exit 3, `revoked`).
- `card <verb> [--kitchen <kitchen dir>]` is the agent's side of the board. A card is one file,
  `.plans/<area>/cards/<ID>.md`; `fixtures/README.md` gives its exact bytes and its lock. The verbs read and
  write cards through the display's card library, `dashboard/core/cards/` (beside `cli/` in jstack, beside
  `kitchen/` in a kitchen), so they need the display's dependencies installed (`bun install --frozen-lockfile`); without them a
  verb exits 2 with `no-card-library`. `--kitchen` defaults to the current folder; in a station, the same folder
  in the main checkout, where the git-ignored cards are (CARD-8).
  - `card list [--ready] [--owner <account>]`: `data.cards`, each with `id`, `title`, `area`, `status`, `owner`, `agent`, `size`,
    optional `kind` and `approvedAt`,
    `priority`, `updated`, `path` and `acceptance` (`items`, `claimed`, `verified` counts). It exits 1 naming a
    card it cannot read, and lists the rest. In a bound kitchen it lists the plans branch's cards, each with its
    `version` (the blob), as the display shows them, and needs `--owner`: the Keychain account whose
    `jstack dash owner` key is the kitchen's owner key. Without it, or with another key, it exits 3.
  - `card show <id>`: the whole card, its `body` and `path`.
  - `card lint [<id>]`: reads one card or the whole board and reports authoring gaps in active agent Ideas.
    It checks the brief, slices, priority, size and structured checks, and the Issue and Proposed fix of Bug
    and Security cards. It never runs verification commands or changes a card. Exit 1 names the findings;
    exit 2 means the named card could not be read unambiguously.
  - `card propose <area> --title <line> --agent <name> [--body <text>] [--priority P0-P3] [--slice <line>]...`:
    a new card in `.plans/<area>/cards/`, status `idea`, its `owner` and `agent` the proposing agent, its ID the
    next free number after the prefix in `.plans/<area>/README.md`'s front matter. Its body is `--body`, then a
    `## Slices` list of each `--slice`, then `Proposed priority: <P>. The chef sets it.`; its `priority` field
    stays null. `did` is `proposed`. An area with no README prefix is refused (`refused`).
  - `card take <id> --agent <name>`: a `ready` card only; sets `agent` and moves it to `doing`.
  - `card claim <id> <acceptance id> --result pass|fail --evidence <ref> --note <line>`: writes the item's
    `claim`, and clears a `fail` verdict. The card must be taken; an item already verified pass is refused.
  - `card suggest <id> <text>`: adds an `open` suggestion.
  - `card suggest <id> --check <line> [--check <line>]...`: on an `idea` card, adds each line as an `open`
    suggestion of kind `check`, as `propose --check` does; a card in any other status is refused (`refused`).
    `did` is `suggested check s<n>` (`suggested checks s<n>, s<m>` for more than one). Text and `--check` do not
    go together.
  - `card review <id>`: moves `doing` to `review`, once every acceptance item has a claim.
  - `card log <id> <text>`: adds a log line.
  - `card verify <id> [<acceptance id>] --agent <name> [--at <commit>]`: verifies each command check with no verdict yet
    (or the one named) at `--at` (default `main`), which must be on `main` and have an accepted independent review
    on landing or a reviewing cook's `PASS <commit>`. It uses a matching independent receipt or runs the command in a clean
    worktree. A pass is recorded by `--agent`; a failure stays unverified, with the end of its output in the log.
    One write holds them all. It exits 1 with `command-failed` for each that failed (VERIFY-1, VERIFY-2). Naming a
    look check, a check with a verdict, or a verifier who worked the card or claimed the item is refused.

  `propose`, `suggest` and `edit` also lint the result they wrote. Findings are on stderr and in the JSON
  `data.lint` array. A successful write still exits 0: correct the existing card instead of retrying the write.

  `claim`, `suggest`, `review` and `log` take `--agent <name>`, which defaults to the card's agent. Every write
  also adds a log line and sets `updated`; its `data` is the card's summary and `did`, the log line. In a kitchen
  whose repo top is the kitchen and that does not ignore the card, every write is then its own commit of that card
  alone, `card: <ID> <did>`, with a `Card-Write:` proof that git's commit gate checks; if git refuses it, the card
  goes back as it was and the verb exits 3 with `commit-refused`. A cook cannot change the card's body, title,
  acceptance text or priority, give a verdict, approve an idea, or move a card to `ready` or `done`. The executive chef's
  `card approve <id> --chef <name>` records approval without moving the idea or accepting proposed checks.
  `card move <id> ready --chef <name>` requires at least one accepted check. It does not approve the idea or accept
  proposed checks; use `card decide <id> <suggestion id> accept --chef <name>` to accept a check.
  `card move <id> done --chef <name>` requires every acceptance item to be verified `pass` (VERIFY-4), including the
  chef's verdict on any look check. Only `propose` makes a card, and only as an idea with its agent set and
  no priority. Refusals exit 3: `not-ready`, `not-taken`, `not-yours`, `verified`, `unclaimed`,
  `not-doing`, `card-locked`, `card-changed`, `card-dirty` (the card has edits nobody committed), `commit-refused`,
  `self-verify`, `not-landed`, `untasted`, and `refused` for any other rule the card library holds. Missing input
  exits 2: `no-card`, `bad-id`, `no-item`, `no-agent`, `bad-text`, `bad-card`, `no-card-library`.
- `station <verb>` gives each cook its own working copy. A station is a git worktree at `.stations/<slice>` in the
  main checkout, on the branch `slice/<slice>` made from `main` (an existing `slice/<slice>` is checked out as it is).
  `station new` adds `/.stations/` to `.git/info/exclude` when git does not already ignore it. The lease is
  `jstack-lease.json` in the station's git folder (`.git/worktrees/<slice>/`): `slice`, `holder` (null when free),
  `since`, `history` (every cook that held it) and `card` (if launched on a card). Its mtime is the heartbeat.
  The verbs run from the main checkout or any station; the slice defaults to the station you are in where shown.
  - `station new <slice> --holder <cook>` makes the station and leases it to the cook, or leases a free station that
    already exists. It clones every `node_modules` the main checkout has beside a tracked `package.json`
    copy-on-write (`cp -c` on APFS, `cp --reflink=auto` elsewhere): a few seconds and no disk until a file changes,
    where a symlink would make Turbopack refuse it and let the station's installs write into main's. `data` is the
    station, as `list` gives it, plus `dependencies` (`cloned` and `missing`); a folder it could not clone exits 1
    with `no-dependencies`. It refuses a held station (`station-held`) and a cook in its `history`
    (`reclaimed-holder`).
  - `station list`: `data.stations`, each with `slice`, `path`, `branch`, `head`, `holder`, `history`, `card`, `heartbeat`,
    `age` (seconds since the heartbeat), `ahead` (commits `main` does not have) and `dirty` (uncommitted files).
  - `station lease [<slice>] --holder <cook>` is the cook's check before each edit (`worker.md` rule 7). It beats the
    heartbeat and exits 0 while the cook holds the lease, and exits 3 with `lease-gone` once it does not.
  - `station reclaim <slice>` frees the lease and keeps its history; `data.was` is the cook it was taken from.
  - `station new`, `reclaim`, `land` and `done` refuse with `station-busy` (exit 3) while a protected host operation owns the station lock. The lease is not changed. A crash leaves the lock in `.git/jstack-station-<slice>.lock`; do not remove it until the host and its file worker have stopped.
  - `station land <slice>` fast-forwards `main` to `slice/<slice>`'s head in the main checkout, which must be on
    `main`, so `main`'s new head is the commit the lanes passed. It starts no `git merge`, which omp's git guard
    refuses in a shared main checkout: it runs `git read-tree -m -u <main> <slice head>`, the fast-forward's own
    checkout, then `git update-ref` of `main` from the commit it read. It runs no merge hooks. It holds
    `.git/jstack-land.lock` while it runs (`land-locked` exits 2 when another land does). `data` is `slice`,
    `branch`, `from` and `to` (`main` before and after) and `commits` landed, 0 when `main` already has them. It
    refuses, leaving `main` and every file as they were: `integrate-required` (use `integrate` for card slices),
    `moved` (the slice no longer points at the tested commit), `not-current` (`main` has commits the slice does not; the
    cook merges `main` in), `not-on-main`, and `would-overwrite` (an uncommitted change or untracked file in a path
    the slice changes; changes elsewhere stay). `main-moved` exits 2 when `main` moved during the land, which then
    puts its files back.
  - `station done [<slice>]` removes a station whose commits are all on `main`, and its `slice/` branch. It lands
    nothing and never moves `main`: `integrate` lands. A commit counts as on `main` when `main` has its patch, so a
    station cut from a history `main` has since rewritten is removed. It refuses a station with uncommitted changes
    (`station-dirty`) or with commits `main` lacks (`unlanded`, naming each and fixed by `integrate <slice>`). How a
    hand-in reaches `main` is `executive-chef/playbooks/integrate.md`.
  Missing input exits 2: `not-a-repo`, `not-in-station`, `no-station`, `no-holder`, `bad-slice`, `bad-lease`,
  `no-worktree`, `not-removed`, `no-slice`.
- `canvas tidy [--dry-run]` snaps what open-cook made to the one layout (`executive-chef/canvas.ts`): each area
  frame's windows 1028 by 1100, in a row 24 px apart; the area frames in one row, 48 px apart, 48 px below the
  lower of the frames titled `Your view` and `Executive chef`, and of the chef's window and any display window left
  outside them. Each place puts back the size of every window it moved, as nodeterm's resets it to 768 by 432. It
  moves only the cook windows and area frames in open-cook's records (`.scratch/orchestration/nodes/`), never the
  chef's notes, the executive chef, a display or another kitchen's nodes, and closes nothing. An empty area frame
  is not arranged (nodeterm refuses an empty group). It
  lists the canvas before and after each call, and exits 2 with `moved-other`, naming each node, when a call moved
  anything else. `data.calls` lists the nodeterm calls made (with `--dry-run`, the ones it would make). With no
  nodeterm CLI here it exits 2 with `no-canvas`; when nodeterm refuses a call it exits 2 with `canvas-call`, the
  call and nodeterm's words.
- `results add --title LINE --text TEXT [--image FILE]` adds one result to the display's Results page (`/results`),
  newest first (RESULTS-1). It appends to the kitchen's private `.scratch/results/results.jsonl` in the
  main checkout, from any station of it, and copies the screenshot beside it. `data` is the entry (`at`, `title`,
  `text`, `image`, the screenshot's name there or null) and `log`, the file. A screenshot that is missing or not a
  png, jpg, gif or webp, or an empty title or text, exits 2 with `bad-result` and adds nothing.
  `results serve --kitchen ROOT --listen 127.0.0.1:PORT` serves the same log and screenshots on a
  private loopback listener. The public Next route remains the HTTP boundary.
- `commit <verb>` commits each repo its own way, as `kitchen.config`'s `[commit]` says (`commit.ts`; the form,
  the rules and the reasons are in jstack's `jstack/interface.md`, "Committing"). It runs in the repo the current folder
  is in, and reads that checkout's `kitchen.config`.
  - `commit plan`: `data` is `form`, `commits` (each `kind` `scope`, `record` or `alone`, `scope`, `type`,
    `message`, `flagged`, `paths` and `files`, each file's `path`, `change` and its `added` and `deleted` lines,
    null for a binary or untracked file) and `held` (each `path`, `why`: `never`, `hold` or `conflict`, and the
    `rule` that held it). It exits 1 with `unplaced` when a commit is flagged.
  - `commit apply [--plan FILE]`: commits the plan as it stands, or the one in FILE (an edited `commit plan --json`,
    or `{"commits": [...]}`; `-` reads stdin), each with `git commit --only` and its paths. `data` is `made` (each
    `sha`, `message`, `paths`), `refused` (the commit git refused and `why`, or null) and `left`, the paths it did
    not commit. It exits 1 with `unplaced` when it left flagged commits out, and 3 with `commit-refused` when git
    refused one; the commits before it stay. Before committing anything it refuses (exit 3) `held-path`,
    `stale-plan` (a path with no change), `bad-plan` (a path twice) and `bad-message` (not in the form).
  - `commit learn`: `data` is `commits` (how many it read), `forms` (how many subjects were `typed`, `area`
    and `free`), `commit` (the `[commit]` it read) and `toml`, the text to add. Without `--json` it prints only
    the text, so `commit learn >> kitchen.config` adds it once checked.
  Missing input exits 2: `not-a-repo`, `no-kitchen-config`, `no-commit-config`, `bad-config`, `no-toml-reader`,
  `no-status`, `no-history`, `bad-plan` (a FILE that is not a plan).
- `integrate <slice>` runs the landing checks, including independent review, and lands locally: it pushes nothing
  and makes no network call. It writes the in-repo board's trail and records, so it holds the main checkout's old
  source lock shared from its binding check to its last effect, and a `switching` binding refuses it (exit 3,
  `cutover`). `--push FILE` takes one chef envelope from `jstack sign push` (verb `integrate push`, destination
  `unbound.<first 16 hex of this checkout's code identity>`, request `{remote, url, ref, commit, submodules}`, each
  submodule `{path, remote, url, ref, commit}`). Before anything changes integrate checks it against
  `.git/jstack/owner.pub` and the clock, that the destination is this checkout's, that `remote` and `ref` are main's
  remote and `refs/heads/main`, that the remote's push URLs are exactly the one signed `url`, and that the landing
  fast-forwards main to exactly `commit`; anything else refuses (exit 3, `push-unsigned`, `push-signature`,
  `push-remote`, `push-commit`, `push-submodule`) and lands nothing. After landing it makes the push's own
  operation record durable in `.git/jstack/operations/` (keyed `<destination>/chef/<operation>`, holding the envelope,
  state `started`), runs `git push --no-follow-tags --no-recurse-submodules URL COMMIT:REF` for each submodule the
  request names and then main, reads the remote's ref back and records `pushed` or `interrupted`. It reports `push`
  (`pushed`, `remote`, `url`, `ref`, `commit`, `operation`, `submodules`, `recordsLocal`); a records commit it makes
  after landing stays local. A failed push is an issue, never retried. A repeat with the same operation answers from
  its record (`id`, `envelope`, `state`, `remoteRef`) and lands and pushes nothing: exit 0 when `pushed`, exit 1
  `push-interrupted` otherwise; a record left `started` is settled once by reading the remote's ref. Another envelope
  under a recorded operation refuses (`push-conflict`). In a bound kitchen (binding `live` or `revoked`) integrate
  refuses (exit 3, `bound` or `revoked`) before any effect, naming `land`, which jstack level 3 brings.
- `jstack sign push --remote R --ref REF --commit SHA [--submodule PATH=REMOTE:REF:SHA ...] --operation ID
  --owner ACCOUNT [--out FILE]` works out the destination from the checkout and each remote's one push URL
  (`git remote get-url --push --all`; a remote with more or fewer refuses), prints the request to stderr, signs that
  envelope with the chef's Keychain key and writes it to FILE or stdout.
- The chef's signed writes. Each is one chef envelope, `{operation, destination, verb, request, time}`, run as one
  operation keyed `<destination>/chef/<ID>` (`specifications/jstack/api-contract.md`, "Protected writes"). Each runs
  from the installed launcher (`launcher` otherwise) in the kitchen's main checkout (`station` in a station or linked
  worktree), and takes `--operation ID`, which the chef chooses and repeats to retry, and one of `--owner ACCOUNT`
  or `--signed FILE`. With `--owner`, jstack builds the request, working out every identity and the kitchen ID
  itself, prints to stderr the exact canonical envelope it signs, and signs it with the Keychain key that matches
  `.git/jstack/owner.pub`. `--signed FILE` (`-` reads stdin) takes an envelope signed elsewhere, as the display sends
  it. `data` is the operation's reply: `operation`, `id` (the broker-wide ID), `status`, `result` and `events`. Exit 0
  is `done`. Exit 3 is `refused`, with the reply's `code`, `reason` and `next` as the error. Exit 2 is `open`, another
  run still carrying the operation (`fix`: repeat the same command), or could not run. A repeat of the ID answers
  its first receipt; the same ID with another request refuses `conflict`. Every verb can refuse `unsigned`,
  `bad-signature`, `stale-request` (signed more than a minute from jstack's clock), `wrong-verb`,
  `wrong-destination`, `wrong-operation` (the envelope names another `--operation`), `bad-request`, `fenced` and
  `changed`, and one that acts on a binding `not-a-kitchen`, `bad-binding` and `revoked`.
  - `binding sign --namespace N --plans-root DIR --plans-branch refs/heads/B --integration-ref refs/heads/B --scope
    planning-only|fixture`: destination the kitchen ID, request `{kitchen, namespace, code_root, code_identity,
    integration_ref, plans_root, plans_identity, plans_branch, scope}`. It writes the binding, `pending`. `result` is
    `{binding, kitchen, state, generation}`, as for every binding verb. It refuses `bad-binding`, `bad-plans`,
    `no-destinations`, `plans-bound` and `bound`.
  - `binding scope --path P [--path P ...] --action A [--action A ...] --check-revision SHA`: request `{binding,
    paths, actions, check_revision}`, `binding` the current binding's digest. It raises the grant's generation, and
    refuses `bad-scope`.
  - `binding revoke`: request `{binding}`. It appends one `kitchen` event, `revoked`, and ends every live
    allocation, so each cook's later requests refuse and its launcher stops its process group.
  - `approve spec --spec PATH --revision SHA`: request `{spec, revision, requirements}`. jstack works out
    `requirements`, the digest of the spec's requirement lines at that commit on the integration ref, and shows it
    before signing. `result` is the request. It refuses `bad-spec` and `requirements-changed`. `approve requirement`
    refuses `level`, naming jstack level 4, and changes nothing.
  - `destinations set [--code ROOT=refs/heads/B ...] [--plans ROOT=refs/heads/B ...]`: destination `account`,
    request `{destinations}`, each `{kind, root, branch, identity}` in the order given. It replaces the whole of
    `managed-destinations.json`. `result` is `{destinations}`. It refuses `bad-destination`, and `not-owner` unless the
    checkout's owner key is the owner key of every checkout in the current list and the new one.
  - `events reset`: request `{}`. It starts the kitchen's event log at its next epoch; `result` is `{epoch}`.
  - `kitchen on` and `kitchen off`: request `{state}`, `on` or `off`, written under the cook slots lock, so a launch
    admitted before a switch-off carries on and one asked for after it is refused `kitchen-off`. It appends one
    `kitchen` event, `on` or `off`; `result` is `{state}`. A binding going live writes the first record, `off`.
  - `admit card --card ID`: request `{card}`. Under the cook slots lock, jstack checks a card in Doing or Review
    in place, without moving its lane, against every admission rule but the lane's, for each slice in its slice list,
    at its version on the plans branch. It writes the card's admission record, naming the kitchen's Chiperus actor,
    and appends one `card` event, `admitted`; `result` is `{card}`. It refuses `not-in-place` for a card in another
    lane, `no-card`, and `not-admissible` naming each reason left. When level 2 ships, jstack makes this check once
    for every card already in Doing or Review, at the first `read_board` or `open_cook`.
  - `lookup --operation ID [--in kitchen|account]`: request `{operation}`, signed with the chef's key, for one of the
    chef's operations in the kitchen's records or, with `--in account`, the owner account's. It first recovers any
    stopped operation it can, then answers `{state, id, receipt, outcome, fenced}`, `state` one of `unknown`, `open`,
    `accepted`, `answered` and `fenced`. A key nothing has is fenced, so a request for it then refuses `fenced`.
  - `hooks --kitchen DIR --runtime git --operation ID (--owner ACCOUNT | --signed FILE)` in a `live` kitchen: verb
    `hooks git`, request `{hooks_path}`. It records what it replaces in the adoption journal and keeps the replaced
    path in `jstack.hooks.chain`, then sets `core.hooksPath`, its commit point. `result` is `{runtime, hooks_path,
    was, chain}`. Without `--operation` and a signature it refuses `unsigned` before reading or writing anything.
  - `init --image IMAGE --cook-agent AGENT --model PROVIDER/MODEL --owner ACCOUNT --operation ID [--json]` in a `live`
    kitchen: verb `init image`, request `{image, cook_agent, cook_model, installation}`, `installation` a fresh
    64-hex ID (a retry reuses the one its operation recorded). One Keychain read signs the envelope and the launch
    approval. The approval is staged in the owner account's `grants/`, then the installation marker is created, the
    commit point, then the approval is published. `result` is `{installation, approval}`. It refuses `installed` (a
    marker holds another ID), `removing`, `approved` and `no-omp`; `--cook-runtime` refuses `bad-request`.
  - `init --remove --operation ID (--owner ACCOUNT | --signed FILE) [--json]` in a `live` kitchen: verb `init remove`,
    request `{installation}`. It renames the marker to the removal marker, the commit point, restores every file
    and Git config entry the adoption journal names path by path, removes the removal marker, then the approval.
    `result` is `{installation, removed, left}`, `left` naming each path edited since adoption, which it leaves as it
    is. It refuses `not-installed`, `removing`, `no-approval`, `bad-adoption` and `prep-not-undone`. Without
    `--operation` and a signature both `init` forms refuse
    `unsigned`. In a kitchen that is not `live`, `init` is unchanged.
- `jstack plans where [--json]` reads only. In any checkout of the kitchen it reports `{layout, plans_folder,
  plans_git_root, namespace, shared}`: the in-repo layout, `.plans/` in the code checkout, until the binding is `live`,
  then the standalone layout, `.plans/<namespace>/` in the bound plans checkout, with every `[paths.shared]` key
  resolved by the path rule (`specifications/jstack/plans.md`, "Where paths resolve"). A bad plans path refuses
  (exit 3, `bad-plans-path`), naming the key and its fix.
- The Plans writer's calls, the chef's signed writes as above, each one commit on the bound plans branch under the
  plans lock. Each refuses `foreign-commit` while the branch tip is a commit the writer did not make, naming it, until
  `plans adopt` accepts it; `bad-plans-path` for a path outside the namespace, ignored, a symbolic link or not a
  regular file; and `unsaved` for a path with unsaved changes in the plans checkout. Their commit carries
  `Plans-Operation: <broker-wide ID>` and `Plans-Namespace: <namespace>`. The branch's compare-and-swap is the commit
  point; then the ref and its reflog are synced, the writer's tip recorded, and the plans checkout brought up to date
  path by path. A touched path someone edited meanwhile is left as it is. `result` is `{commit, branch, left}`, `left`
  naming each such path. Any later Plans writer call first finishes a call stopped part way.
  - `plans write --signed FILE|- [--json]`: verb `plans write`, request `{mutations}`, from the kitchen display or a
    signed file. Only a `live` binding takes it (`not-live`). Each mutation is one of
    `{kind: "card", card: ID, version: BLOB, by: NAME, actions: [ACTION, ...]}`, the display's actions on one card in
    turn (`dashboard/core/cards/rules.ts` `Action`: `edit`, `estimate`, `priority`, `addItem`, `editItem`,
    `removeItem`, `move`, `approve`, `decide`, `verify`, `archive`, `log`), where `version` is the card's blob at the
    tip the caller read; or `{kind: "create", by: NAME, card: {area, title, kind, body}}`, a new Idea taking its
    area's next ID. `split`, `merge` and `undo` refuse `level`, naming jstack level 4. A version that is no longer
    current refuses the whole call `conflict`, naming the card and both versions; a card its rules refuse refuses it
    with their code. It appends one `card` event per card, `changed` or `created`.
  - `plans adopt COMMIT --operation ID (--owner ACCOUNT | --signed FILE|-) [--json]`: request `{commit}`, the plans
    branch's tip (`not-the-tip` otherwise). It checks the namespace's records at it whole (`records-broken`), then
    records it as the writer's tip.
  - `plans cutover --step copy|fence|live --source-revision SHA --operation ID (--owner ACCOUNT | --signed FILE|-)
    [--json]`: request `{step, source_revision}`. `copy` writes the old board at that revision, the nested `.plans`
    repository's tip or a commit on the integration ref that tracks `.plans/`, into the namespace with `cutover.json`,
    while the binding is `pending` or `switching`; it refuses `source-unsaved`, `station-lease`, `todos-in-plans`,
    `namespace-in-use`, `bad-revision` and `bad-card`. `fence` takes the old source lock alone, waiting for every old
    writer, then the plans lock, and records the binding `switching`. It refuses `not-copied` unless the branch, at the
    writer's tip, holds exactly this revision's copy: `cutover.json` naming this old board and revision, each of its
    files at its row's path, and nothing else. `live` refuses
    `source-moved` while the old board differs from the copy, or no commit after the revision removes a tracked
    `.plans/` whole, leaving the binding `switching`, and otherwise makes it
    `live` with the old source retired; at jstack level 1 only a `fixture` binding (`level` otherwise).
- `bash jstack/test.sh [--at REF]` runs the installed `go-core test` gate. `--at` runs that commit's own
  test script in a detached checkout. `integrate` uses the same installed Core binary.
- `rehearse [--kitchen PATH] [--output DIR] [--json]` runs Swift, Rust and TypeScript cards in a disposable copy.
  The report gives each card's path to Done, the deliberately stopped cook's kept commit and first check, or the first
  failure. If Chiperus needs sign-in, open the private terminal named in the report and use `/auth`.
  `rehearse --resume DIR [--json]` continues that prepared run without copying any live credentials.

## dash

`dashboard/bin/dash` is the display's CLI. Two of its verbs are for scripts:

- `init [--kitchen <name>] [--chef <name>] [--port <n>] [--modules <id,id>] [--dry-run]` writes the starter
  `dash.config.ts` with these values in place of its guesses. `--modules` picks, in sidebar order, from the
  modules `init` can wire without an adapter. `--dry-run` prints the config and writes nothing.
- `config --json` reads the loaded config and prints the envelope: `data` has `kitchen`, `chef`, `port`,
  `modules`, `root` (the repo root, absolute), `label` (the launchd agent's) and `ownerKey` (the `account` the owner
  key is kept under). It exits 2 with `no-config` when there is no `dash.config.ts`.

`dash key` makes the owner key when there is none (`dash install` runs it), and `dash open` reads it, which asks the
human for a fingerprint, and opens the page holding it. Both go through jstack's owner-key helper.
