# Bisect reds

Main is red after a landing. Nothing else lands until main is green again.

1. Confirm the red with the kitchen's `check` on main, and keep the failing command and its output.
2. Write a trail row that holds every landing:
   `--phase bisect --decision "hold landings" --why "main red" --evidence "<check output line>" --result BLOCKED`.
3. Find the last green main from the trail's `integrate` rows.
4. Open a station from main (`station new bisect-<date> --holder <you>`), never the main checkout: bisecting moves HEAD.
5. In that station, `git bisect start <red> <last green>`, then
   `git bisect run {kitchen: the failing check, as one command}`.
6. Name the first bad commit and the slice it landed with (its trail `integrate` row). Log a fault for
   the fault review: which lane should have caught it.
7. Fix forward: a fix slice with a fresh cook and the failing command as its bar. If main must be green
   sooner, a revert slice instead. Either passes every lane and lands through `integrate.md`.
8. `git bisect reset` in the bisect station, then `station done bisect-<date>`.
9. Write the trail row:
   `--phase bisect --decision "first bad <commit> from <slice>" --why "git bisect run" --evidence "<bisect output line>" --result done`.

**Stop when** the first bad commit is named and a fix or revert slice is open with its cook. Landings
resume only after main's `check` passes again.
