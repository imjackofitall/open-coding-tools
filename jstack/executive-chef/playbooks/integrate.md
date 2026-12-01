# Integrate

A plate has passed its lanes. It reaches main by the kitchen's route (`{kitchen: route}`: a local merge,
a local merge queue, or pull requests with review), one slice at a time.

A plate leaves its station as commits, never as files. The cook commits on its station's branch,
`slice/<slice>` (`station new` made it from main), and the plate is that branch's head commit. Lanes ran
on a clean copy of that commit, so nothing uncommitted in the station counts.
On the local-merge route, one command lands it, run anywhere in the main checkout:
`node {kitchen: jstack path}/cli/jstack.ts integrate <slice>`. Its `station land` step fast-forwards main to the
very commit the test passed, with no merge commit whose tree no test saw, and starts no `git merge` in the main
checkout, which omp's git guard (`bash.gitGuard`) refuses. Like git's fast-forward, it refuses rather than
overwrite an uncommitted change or an untracked file, and a refusal leaves main and every file where they were.

A submodule lands the same way, first. A station's submodule is a worktree of the main checkout's, on its own
`slice/<slice>`, so its commits are already in the main checkout's submodule. `station land` fast-forwards each
submodule's main to the commit the slice's gitlink names, then main, so main's gitlink always names a commit the
main checkout's submodule has. A submodule gets every refusal main gets, and a refusal puts back any submodule
already moved.

1. Check no lane has said `ISSUES` or `BLOCKED` for the slice's current commit, `git rev-parse slice/<slice>`
   (`{kitchen: where lane results live}`); one has: refuse, and send the slice back with what is owed. A lane
   run by a cook in the slice's lease history (`station list --json`, `history`) does not count. No taster yet
   does not hold the landing: it lands `untasted`, and is done only once a taster who did not cook it writes
   `PASS <commit>` for the landed commit or the cook's head. `line-check` lists it, oldest first, until then, so
   open its taster as you land it.
2. See what it will do: `jstack integrate <slice> --dry-run`. Add `--keep-open` for a cook still working that
   committed part of its work: it lands what is committed and leaves the cook's window and station. Add
   `--no-rebuild` to leave the chef's display as it is. For another kitchen that takes jstack, add
   `--tell <agent> > agent://<agent>`: the note of what landed in jstack and why (the landed commits' subjects)
   is then the only standard output, written only once main is pushed, so nothing is sent for a landing that
   failed. Never write that note by hand.
3. Land it: `jstack integrate <slice>`. In order, it:
   - merges main into `slice/<slice>` in the station if main has moved, and fast-forwards each station submodule
     to the gitlink the merge brings. It refuses a station with uncommitted changes, and a merge that conflicts:
     it aborts the merge and names the files. Both go back to the cook.
   - runs kitchen.config's `[tests] command` from the root of a clean copy of the station's head (here,
     `jstack/test.sh`), and refuses on a failing exit or any `FAIL` line. The failure goes back to the cook. A
     kitchen with no `[tests] command` is refused before anything moves.
   - runs `station land <slice>`, only if the branch is still the commit tested. It refuses (exit 3) a main
     checkout or submodule off main (`not-on-main`), a submodule whose main has commits the slice's does not,
     behind or diverged (`not-current`), and a change in its way (`would-overwrite`, naming the paths): the
     chef's uncommitted work is never overwritten, so tell the chef which paths.
   - when main moved while the suite ran (you committed a record meanwhile), merges main in again and lands,
     up to three tries. It runs the suite again unless main's new commits touch only records (`work/`,
     `plans/`, `.plans/`) and none of the slice's own files. Main still moving after three tries: refused
     (`main-kept-moving`); land it again once main is still.
   - pushes each submodule whose main is ahead of its remote, whichever landing moved it, then main, and main
     only once every such submodule is pushed: a gitlink its submodule's remote lacks breaks every fresh clone.
   - rebuilds and restarts the chef's display when the landing changes the display's code (the dashboard
     folder), with kitchen.config's `[display]` `rebuild` command, and says what it did. A failed rebuild is
     an issue (`rebuild-failed`, with the rebuild's last lines); the landing stands. Run the command yourself
     once it is fixed, then look at the display.
   - closes the cook's canvas window once its cook has retired, with its area's frame in the same call when it
     was the last window there, runs `station done <slice>`, which removes the
     submodules' worktrees and branches too, and appends the trail row (`integrate`, the slice, `landed`, the
     commits, the test result) to the newest trail (`--trail <file>` for another). Its result is `done` when a
     taster's PASS already names the landed commit or the cook's head, else `untasted`; every landing is also
     recorded in `.scratch/orchestration/landings.jsonl`, which `line-check` reads.
   - commits the order's records, the uncommitted files under `work/orders/` and the trail, by path in one
     `orders: ...` commit, and pushes it. Every other uncommitted file stays yours. Then it runs `canvas tidy`.

   A refusal stops before main moves. Once main has moved, a step that fails is an issue: integrate reports
   it, runs the rest and exits 1. A cook still running keeps its window and station (`cook-alive`); run
   `station done <slice>` once it retires. Then `{kitchen: version move}`, once, and
   `{kitchen: the same landing for each second repo that is not a submodule}`.
4. On a refusal, write the trail row by hand: `--phase integrate --decision "land <slice>" --result refused`
   with the reason.

**Stop when** the slice is on main, main is pushed and the trail row is written, or the landing was refused
with its reason in the trail. Red on main after a landing: go to `bisect-reds.md` before landing anything else.
