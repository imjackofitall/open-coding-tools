# Tidy

The order is done, or stations and branches pile up. Tidy moves things aside; it never deletes work.

1. Run `station list` and read the trail.
2. For each station whose slice has an `integrate` row with result `done`: `station done <slice>`.
3. For each station with no live cook and no landing that the chef dropped or that a fresh slice
   replaced: `archive <station>`. Never `rm -rf`, never `git clean`.
4. Leave branches to `station done`, which removes only a landed slice's branch. List every other
   `slice/*` branch for the chef.
5. List locks and leftover files (`{kitchen: lock list}`, `{kitchen: scratch paths}`) without removing
   anything a live process holds.
6. Write the trail row:
   `--phase tidy --decision "tidy <order>" --why "<n> landed, <n> archived" --evidence "station list" --result done`.

**Stop when** every station is live, done or archived, every unlanded branch is listed, and `station list`
shows only live work.
