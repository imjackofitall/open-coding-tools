# Card fixtures

`kitchen/.plans/studio/cards/PS-12.md` and `PS-13.md` are cards in the exact bytes a writer makes.
Reading one and writing it back must give the same bytes. The display's card library (`dashboard/core/cards/`)
is the one reader and writer; jstack's CLI (`cli/jstack.ts card`) writes through it. Both test suites read these files.

## The bytes

1. `---\n`, the front matter, `---\n`, a blank line `\n`, then the body exactly as the human wrote it.
   A reader drops that one blank line and keeps the rest of the body as is.
2. Keys always in this order, every key written, even when null:
   - card: `id title area status owner agent estimate priority created updated archived acceptance suggestions log`
     (a card written before `priority` existed reads as `priority: null`, and one before `archived` as
     `archived: null`; one with the old chef's `size` reads as `estimate: null`, its size dropped). `archived` is
     null, or the time the chef archived it: the card keeps its file and ID, off the lanes
   - estimate: `range confidence why by at`: `range` in % of the chef's week (`"0.3-0.7"`), `confidence` `"1"`
     to `"5"`; `confidence` and `why` are null when the chef set the range himself
   - acceptance item: `id text how command claim verified`, and `why` after `command` on a look check: the
     reason no command can prove it (written only when there is one, so older cards read back unchanged)
   - claim: `result evidence by at note`; verified: `result by at note`
   - suggestion: `id by at kind text how command state` (`why` after `command`, as on an item; `kind` is `change` or `check`; one written before `kind`
     reads as `change`. A check's `how` and `command` are its metric, as on an acceptance item; both null on a
     change, and on a check written before checks carried one. `state` is `open`, `accepted`, `rejected` or
     `replaced`, when its agent suggested a newer set); log entry: `at by text`
3. Two-space indent. A list sits under its key as `  - first: key`, the item's other keys at four spaces.
   An empty list is `key: []`. `estimate`, `claim` and `verified` are `null` or a block map two spaces deeper.
4. Every value is text or `null`. Text is written bare when it matches
   `^[A-Za-z][A-Za-z0-9 _.,/@+()'?!-]*$`, does not end in a space, and is not (any case) one of
   `null true false yes no on off y n`. Anything else is written as JSON writes a string
   (`json.dumps(s, ensure_ascii=False)` = `JSON.stringify(s)`), so times are quoted.
5. Times are UTC to the second: `2026-11-30T12:00:00Z`.

## The lock

A writer creates `<ID>.md.lock` next to the card with exclusive create (`O_CREAT|O_EXCL`, Node's
`open(path, "wx")`), waits up to 2 s for it, and treats one older than 30 s as left behind and removes it.
Under the lock it reads the card, changes it, and saves (temp file, then rename) only if the file still
holds the bytes it read, since an editor can write without the lock. Otherwise it re-reads, applies its
change again, and tries once more before refusing. A page that shows a card and saves later also refuses
when the card's `updated` is no longer the one it showed.
