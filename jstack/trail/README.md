# The decision trail

The executive chef's step 6: one row per decision, one TSV per order. The chef, the sous chef and the dashboard's `trail` view read it later to see what was decided, why, on what evidence, and how it went.

Header (the first line of every trail):

```
ts	phase	decision	why	evidence	result
```

`ts` is an ISO 8601 UTC timestamp the script adds. The other five columns are free text.

## Use

```sh
node jstack/trail/trail.ts append work/trail/<order>.tsv \
  --phase plate --decision "send slice 3 back" \
  --why "lane 2 red" --evidence "receipts/slice-3.json" --result "cook re-fired"

node jstack/trail/trail.ts show work/trail/<order>.tsv          # the TSV as stored
node jstack/trail/trail.ts show work/trail/<order>.tsv --json   # rows, values unescaped
```

- A missing file (and its folder) is created with the header. The header is written to a temp file and linked into place, so when several cooks start one file at once, exactly one header lands and no row comes before it.
- Each row goes on in one write to the file opened for append, so cooks appending at once never lose or split a row.
- A value may hold tabs and newlines. They are stored escaped (`\t`, `\n`, `\r`, and `\\` for a backslash) so each row stays one line; `show --json` gives the original text back.
- `show` refuses a file whose first line is not the header.

Plain Node 24 or later: no build, no dependencies.

## Tests

```sh
node --test jstack/trail/
```

They write only under `.scratch/test/j5-trail/`.
