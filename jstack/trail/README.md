# The decision trail

The executive chef's step 6: one row per decision, one TSV per order. The chef, the sous chef and the dashboard's `trail` view read it later to see what was decided, why, on what evidence, and how it went.

Header (the first line of every trail):

```
ts	phase	decision	why	evidence	result
```

`ts` is an ISO 8601 UTC timestamp the script adds. The other five columns are free text.

## Use

```sh
python3 jstack/trail/trail.py append work/trail/<order>.tsv \
  --phase plate --decision "send slice 3 back" \
  --why "lane 2 red" --evidence "receipts/slice-3.json" --result "cook re-fired"

python3 jstack/trail/trail.py show work/trail/<order>.tsv          # the TSV as stored
python3 jstack/trail/trail.py show work/trail/<order>.tsv --json   # rows, values unescaped
```

- A missing file (and its folder) is created with the header.
- Each append holds an exclusive `flock` on the file, so several cooks can append at once without losing a row or writing the header twice.
- A value may hold tabs and newlines. They are stored escaped (`\t`, `\n`, `\r`, and `\\` for a backslash) so each row stays one line; `show --json` gives the original text back.
- `show` refuses a file whose first line is not the header.

Python 3 standard library only. Needs `fcntl`, so macOS or Linux.

## Tests

```sh
python3 -m unittest jstack/trail/test_trail.py
```

They write only under `.scratch/test/j5-trail/`.
