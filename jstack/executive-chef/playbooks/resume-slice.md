# Resume a slice

A slice has a station but no live cook: the session ended, the cook was reclaimed, or you are picking
up an order from a handover.

1. Read the order's trail: `python3 {kitchen: jstack path}/trail/trail.py show {kitchen: trail path}/<order>.tsv`.
   Find the slice's last `open`, `lane`, `reclaim` and `integrate` rows.
2. If the slice already has an `integrate` row with result `done`, it is landed: go to `tidy.md` for it.
3. Read the station's state: `station list` (lease, heartbeat, holder) and
   `git -C <station> log main..HEAD --oneline` and `git -C <station> status --short`.
4. If the holder is a live cook (the orchestrator shows it working, or it is running a command), leave it.
5. Otherwise, when the heartbeat is older than `{kitchen: lease stale time}`, run `station reclaim <slice>`.
6. Open a fresh cook in the station with the orchestrator's open verb. The brief is the slice's saved
   brief from the plan, plus: the last commit, the uncommitted files, the lanes still owed and where the
   last cook's returned text is.
7. Write the trail row:
   `--phase resume --decision "fresh cook on <slice>" --why "<lease state>" --evidence "station list" --result waiting`.

**Stop when** a live cook holds the station's lease with the saved brief, or the slice is shown landed.
