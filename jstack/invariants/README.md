# invariants

Invariants, not bandaids. Every rule the kitchen relies on is written down as a requirement, and each says how it
is held: by a test, by a proof, later, or not at all. A fix names the requirement it restores.

```sh
node kitchen/invariants/invariants.ts                 # the table
node kitchen/invariants/invariants.ts --check         # failures only, exit 1 on any
node kitchen/invariants/invariants.ts --json [ID]     # the CLI envelope (cli/CONTRACT.md)
node kitchen/invariants/invariants.ts --commits A..B  # also refuse a fix commit that names no requirement
node kitchen/invariants/invariants.ts --sources       # also list each source check's count per file
node kitchen/invariants/invariants.ts --tighten       # lower the source baseline to today's counts
node kitchen/invariants/invariants.ts --root DIR ...  # judge DIR, a copy of the repo (the git gate's copy of a commit)
```

Plain Node 24 or later. No dependencies, no build. Tests: `node --test kitchen/invariants/`.

## A requirement

A block in a comment (any language), a Python docstring or Markdown:

```
Requirement: CARD-3 Only a human moves a card to ready
A card SHALL move to ready only by a human's hand. An agent's move MUST be refused.
Scenario: WHEN an agent moves a card to ready THEN the move is refused and the card stays.
Relied on: CARD-3 an agent cannot move a card to ready
Proved: formal/laws/card.bend!only_human_moves
```

- The ID is capitals, a dash and a number. The name is one present-tense sentence.
- `Relied on: <ID> <test name>` links one test, by its name. Repeat the line for more.
- `Proved: <file>!<law>` links a law in a Bend file, by its path from the repo root or a path only it ends with
  (`formal/laws/card.bend` works here and in every kitchen). Its result is the last proof run's
  (`formal/formal.ts check`), from `.scratch/formal/results.json` (`{"<file>!<law>": "proved" | "failed"}`, the
  path from the repo root). A file that holds no such law, or a law the last run failed, fails the check.
- `Planned`: its test comes later. `Stated`: no test can fail it.
- A block runs to the next `Requirement:` line; in a comment, to the first line that is not one; in Markdown, to
  the next heading. Blocks in test files and inside a Markdown fence are not read.

## Statuses

| Status | Means | Fails the check |
|---|---|---|
| ok | every `Relied on` names a test that exists | no |
| missing | a `Relied on` names no test, or the block says how it is held nowhere | yes |
| unmarked | a test is named after the ID, but the block has no `Relied on` | yes |
| planned | `Planned`, and no test named after it yet | no |
| stated | `Stated`, and no test named after it | no |

A test counts for `CARD-3` only by the exact ID: `CARD-3` or `CARD_3` in its name, never `CARD-30`, `XCARD-3`,
`card_3` or `CARD3`. Tests are Python `def test…`, node:test and Vitest `test(`/`it(`, Swift `@Test` and XCTest,
Go `func Test…`, Rust `#[test]`, and a `*.test.sh` file, named by its file name.

## Source checks

A source check counts a pattern per file. `kitchen/invariants-baseline.json` holds each file's count, and a count
may only fall: a file over its count fails, so only new matches do. `--tighten` lowers the counts to today's and
seeds a check that has none yet. Two checks come with jstack: `skipped-test` and `silenced-check`. A kitchen adds
its own, or drops one with `null`, under `checks`:

```json
{
  "checks": {
    "no-force-unwrap": {"why": "Say why it can't be nil, or guard it.", "pattern": "\\w!\\.", "files": ["Sources/*.swift"]},
    "silenced-check": null
  },
  "sources": {"no-force-unwrap": {"Sources/App/Load.swift": 3}}
}
```

`files` are globs on the path from the repo root; `*` crosses folders. Only the chef raises a count.

## Fix commits

`--commits A..B` refuses a commit whose subject starts `fix:` or `fix(<scope>):` when its message names no known
requirement and its change adds no `Requirement:` line. `hooks/invariants-commit.sh` refuses the same commit
before it is made.
