# Integrate

A plate has passed its lanes. It reaches main by the kitchen's route (`{kitchen: route}`: a local merge,
a local merge queue, or pull requests with review), one slice at a time.

1. Check the slice is current with main: `git merge-base --is-ancestor main slice/<slice>`. If not, send
   it back to the slice's cook to bring main in on its own branch; every lane then runs again.
   `{kitchen: the same check for each submodule or second repo}`.
2. Check every lane the slice needs has a `PASS` for the slice's current committed tree
   (`{kitchen: where lane results live}`). A result for an older tree does not count. A lane run by a
   cook in the slice's lease history does not count. Missing or not `PASS`: refuse, and send the
   slice back with what is owed.
3. Check main's working tree has no uncommitted change in a path the slice touches. The chef's
   uncommitted work is never overwritten. If it has, refuse and tell the chef which paths.
4. Record main's commit (and each submodule's) before the landing in a trail row, so a failed landing
   can be put back.
5. Run `{kitchen: land command} <slice>`. It takes the land lock, lands the slice and moves the version
   once. A failure must leave main at the recorded commit; check that it did.
6. Run the kitchen's `check` on main. Red: go to `bisect-reds.md` before landing anything else.
7. Run `station done <slice>`.
8. Write the trail row:
   `--phase integrate --decision "land <slice>" --why "every lane PASS on <tree>" --evidence "<land command and its output line>" --result done`,
   or `--result refused` with the reason.

**Stop when** the slice is on the kitchen's local main with one version move and main's `check` passes,
or the landing was refused with its reason in the trail. Nothing leaves the machine: pushing is the chef's.
