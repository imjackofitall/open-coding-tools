# The decision trail

The executive chef's step 6: one row per decision, one TSV per card. The chef, the fault review and the dashboard's `trail` view read it later to see what was decided, why, on what evidence, and how it went.

Header (the first line of every trail):

```
ts	phase	decision	why	evidence	result	slice	operation
```

`ts` is an ISO 8601 UTC timestamp the script adds. `slice` names the slice the decision is about (`--slice`, the code the cook was opened with), so a reader such as `measure.ts` reads it from the column, never from the decision's words. Leave it out for a decision about no slice: the cell stays blank. The other columns are free text: write the decision as a plain sentence the chef can read.

`operation` (`--operation`) is the operation ID an agent acts under. Chiperus writes each decision twice under one ID: a row with result `planned` before it acts, and a row with the result after. Leave it out for a decision with no operation ID: the row then ends at `slice`.

Each of `slice` and `operation` came last in its turn, so a file started before them, under the six-column header `ts phase decision why evidence result` or the seven-column one ending `slice`, still reads and takes new rows. Readers take a row's cells by position: an older row has no `slice` or no `operation` key in `show --json`, and a row with an operation has its eighth cell whatever header its file started with.

## Use

```sh
./jstack/trail/trail.ts append work/trail/<card>.tsv \
  --phase lane --slice S3 --decision "send the page back to its cook" \
  --why "lane 2 red" --evidence "receipts/slice-3.json" --result "cook re-fired"

./jstack/trail/trail.ts show work/trail/<card>.tsv           # the TSV as stored
./jstack/trail/trail.ts show work/trail/<card>.tsv --json    # rows, values unescaped
```

- A missing file (and its folder) is created with the header. The header is written to a temp file and linked into place, so when several cooks start one file at once, exactly one header lands and no row comes before it.
- Each row goes on in one write to the file opened for append, so cooks appending at once never lose or split a row.
- A value may hold tabs and newlines. They are stored escaped (`\t`, `\n`, `\r`, and `\\` for a backslash) so each row stays one line; `show --json` gives the original text back.
- `show` refuses a file whose first line is neither header.

Bun 1.4.5: no build, no dependencies.

## Tests

```sh
bun test jstack/trail/
```

Each run writes only in its own temporary folder, outside any checkout, and removes it when done.
