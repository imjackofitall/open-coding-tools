# formal

Laws, proved by Bend 2. A test checks the cases someone thought of. A law covers every case: every card, every
list of moves, every order. Write one where a rule must hold whatever happens, and a few tests can't say so.

```sh
node kitchen/formal/formal.ts check          # prove every law, one line per file
node kitchen/formal/formal.ts check --json   # the CLI envelope (cli/CONTRACT.md)
```

Plain Node 24 or later, and Bend 2. No Java, no build. Tests: `node --test kitchen/formal/` (they need no Bend).

## Bend

`check` finds Bend at `$BEND`, then on the `PATH`, then at `~/.bend/bin/bend`, where its installer puts it.
Without it, `check` exits 2 with the install command and leaves the last results alone. A human installs it once:

```sh
curl -fsSL https://bend-lang.com/install.sh | sh
```

`bend guide` prints the language guide; read its "Laws and Proofs" section before writing one.

## A law

A law is a claim in a `.bend` file, proved by the `def` of the same name beside it:

```
law agent_lands_in_doing_or_review:
  for +c: Card
  for +to: Lane
  for ok: {can_move(c, Agent{}, to) == True{} : Bool}
  {agent_lane(to) == True{} : Bool}
```

- The model is a small copy of the code's rule, in Bend. Say at its top which file and function it copies, and
  what it leaves out. When the code's rule changes, change the model in the same commit.
- A human reads the `law` lines and the model; the proof under each is checked by Bend, not by eye.
- Link it from a requirement with `Proved: <file>!<law>` (see `invariants/README.md`). Write the path from
  `formal/` on, as `formal/laws/card.bend`, so the same line works here and in every kitchen.

`laws/card.bend` models the card lanes in `dashboard/core/cards/rules.ts`: an agent's move lands only in doing
or review, done needs every item verified pass, and no run of agent moves reaches ready or done.

## The check

`check` runs `bend <file> --verdict` on every `.bend` file in the repo that states a law, skipping
`node_modules`, build output, archives and hidden folders but `.plans`. `--verdict` checks each proof twice, the
second time with Bend's small proven kernel. Every law in a file is proved only when the whole file checks, since
one law may lean on another; otherwise each is failed. A file over 120 s fails.

The results go to `.scratch/formal/results.json`, as `{"<file>!<law>": "proved" | "failed"}` with the path from
the repo root, holding this run's laws and no others. They are this machine's, so they stay in scratch.
`invariants.ts` reads them; a failed law fails its check. Exit 0 when every law is proved, 1 when any fails, 2
when Bend is missing.
