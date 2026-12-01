# Integrate

A plate has passed its lanes. It reaches main by the kitchen's route (`{kitchen: route}`: a local merge,
a local merge queue, or pull requests with review), one slice at a time.

A plate leaves its station as commits, never as files. The cook commits on its station's branch,
`slice/<slice>` (`station new` made it from main), and the plate is that branch's head commit. Lanes ran
on a clean copy of that commit, so nothing uncommitted in the station counts, and nothing in it moves.
On the local-merge route, the land command is `station land <slice>`, run anywhere in the main checkout. It
fast-forwards main to that commit, so main's new head is the very commit the lanes passed, with no merge
commit whose tree no lane saw. It starts no `git merge`, which omp's git guard (`bash.gitGuard`) refuses in a
shared main checkout. It runs the fast-forward's own two steps instead, which the guard allows:
`git read-tree -m -u main slice/<slice>` moves the index and working tree, then `git update-ref` moves main
only from the commit it read. Like git's fast-forward, it refuses rather than overwrite an uncommitted change
or an untracked file, and a refusal leaves main and every file where they were.

1. Check the slice is current with main: `git merge-base --is-ancestor main slice/<slice>`. If not, send
   it back to the slice's cook to merge main into `slice/<slice>` in its station; every lane then runs
   again. `{kitchen: the same check for each submodule or second repo}`.
2. Check every lane the slice needs has a `PASS` for the slice's current commit, `git rev-parse slice/<slice>`
   (`{kitchen: where lane results live}`). A result for an older commit does not count. A lane run by a
   cook in the slice's lease history (`station list --json`, `history`) does not count. Missing or not
   `PASS`: refuse, and send the slice back with what is owed.
3. Check main's working tree has no uncommitted change in a path the slice touches: compare
   `git diff --name-only main slice/<slice>` with `git status --short`. The chef's uncommitted work is
   never overwritten. If it has, refuse and tell the chef which paths.
4. Record main's commit (`git rev-parse main`, and each submodule's) before the landing in a trail row, so
   a failed landing can be put back.
5. Land it: `{kitchen: land command} <slice>`. It takes the land lock, lands the slice and moves the version
   once. On the local-merge route: `station land <slice>`, then `{kitchen: version move}`. `station land`
   refuses (exit 3) a slice that is not current (`not-current`), a main checkout off main (`not-on-main`) and
   a change in its way (`would-overwrite`, naming the paths). A failure must leave main at the recorded
   commit; check that it did.
6. Run the kitchen's `check` on main. Red: go to `bisect-reds.md` before landing anything else.
7. Run `station done <slice>`. It removes the station and its branch only once every commit on it is on
   main, and refuses otherwise.
8. Write the trail row:
   `--phase integrate --decision "land <slice>" --why "every lane PASS on <commit>" --evidence "<land command and its output line>" --result done`,
   or `--result refused` with the reason.

**Stop when** the slice is on the kitchen's local main with one version move and main's `check` passes,
or the landing was refused with its reason in the trail. Nothing leaves the machine: pushing is the chef's.
