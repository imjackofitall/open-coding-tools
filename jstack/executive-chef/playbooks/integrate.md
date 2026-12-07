# Integrate

A hand-in has passed its lanes. It reaches main by the kitchen's route (`{kitchen: route}`: a local merge,
a local merge queue, or pull requests with review), one slice at a time.

A hand-in leaves its station as commits, never as files. The cook commits on its station's branch,
`slice/<slice>` (`station new` made it from main), and the hand-in is that branch's head commit. Lanes ran
on a clean copy of that commit, so nothing uncommitted in the station counts.
On the local-merge route, one command lands it, run anywhere in the main checkout:
`bun --no-install --no-env-file {kitchen: jstack path}/cli/jstack.ts integrate <slice>`. Its `station land` step fast-forwards main to the
very commit the test passed, with no merge commit whose tree no test saw, and starts no `git merge` in the main
checkout, which omp's git guard (`bash.gitGuard`) refuses. Like git's fast-forward, it refuses rather than
overwrite an uncommitted change or an untracked file, and a refusal leaves main and every file where they were.

A submodule lands the same way, first. A station's submodule is a worktree of the main checkout's, on its own
`slice/<slice>`, so its commits are already in the main checkout's submodule. `station land` fast-forwards each
submodule's main to the commit the slice's gitlink names, then main, so main's gitlink always names a commit the
main checkout's submodule has. A submodule gets every refusal main gets, and a refusal puts back any submodule
already moved.

1. The independent reviewer checks the station's candidate and writes
   `.scratch/orchestration/lanes/<slice>/review.md`. Put `PASS <commit>`, `By: <reviewer name>` and
   `Command: <check run>` on separate lines, in that order. Use `ISSUES` if the check found a problem or
   `BLOCKED` if it could not finish. For changes to the dashboard's modules, app or UI core, top-level `app/`
   or `core/ui/`, `packages/design/` or `docs/`, test the affected screens, including Verify if affected,
   and save `before.png` and `after.png` beside `review.md`.
2. See what it will do: `jstack integrate <slice> --dry-run`. Add `--keep-open` for a cook still working that
   committed part of its work: it lands what is committed and leaves the cook's window and station. Add
   `--no-rebuild` to leave the chef's display as it is. Without `--push <file>` the landing stays local; to publish,
   have the chef sign the push first: `jstack sign push --remote origin --ref refs/heads/main --commit <slice head>
   --operation <id> --owner <account> --out <file>`, then add `--push <file>`.
   For another kitchen that takes jstack, add
   `--tell <agent> > agent://<agent>`: the note of what landed in jstack and why (the landed commits' subjects)
   is then the only standard output, written only once main is pushed, so nothing is sent for a landing that
   failed. Never write that note by hand.
3. Land it: `jstack integrate <slice>`. In order, it:
   - merges main into `slice/<slice>` in the station if main has moved, and fast-forwards each station submodule
     to the gitlink the merge brings. It refuses a station with uncommitted changes, and a merge that conflicts:
     it aborts the merge and names the files. Both go back to the cook.
   - checks the independent review before running commands. It writes the review result to the trail.
     Missing, stale, self-authored, `ISSUES` and `BLOCKED` reviews stop the landing.
   - runs the card's accepted commands and kitchen.config's `[tests] command` on clean copies of the reviewed
     candidate. A failing command, a `FAIL` line from the suite or a missing suite command stops the landing.
     Use `integrate` for a station opened on a card. `station land` alone refuses it.
   - runs `station land <slice>`, only if the branch is still the commit tested. It refuses (exit 3) a main
     checkout or submodule off main (`not-on-main`), a submodule whose main has commits the slice's does not,
     behind or diverged (`not-current`), and a change in its way (`would-overwrite`, naming the paths): the
     chef's uncommitted work is never overwritten, so tell the chef which paths.
   - when main moved during the checks, merges it in and tries again, up to three tries.
     It requires fresh evidence unless main brought only records (`work/`, `plans/`, `.plans/`) and
     none of the slice's own files. Main still moving after three tries: refused
     (`main-kept-moving`); land it again once main is still.
   - with `--push <file>`, checks the chef's signed push before anything changes, and after landing pushes exactly
     its commit to its remote ref, and each submodule it names. Without it nothing is pushed.
   - rebuilds and restarts the chef's display when the landing changes the display's code (the dashboard
     folder), with kitchen.config's `[display]` `rebuild` command, and says what it did. A failed rebuild is
     an issue (`rebuild-failed`, with the rebuild's last lines); the landing stands. Run the command yourself
     once it is fixed, then look at the display.
   - closes the cook's canvas window once its cook has retired, with its area's frame in the same call when it
     was the last window there, runs `station done <slice>`, which removes the
     submodules' worktrees and branches too, and appends the trail row (`integrate`, the slice, `landed`, the
     commits, the test result) to the newest trail (`--trail <file>` for another). A landing without an
     accepted review or an older review lane's PASS is `untasted`. Every landing is recorded in
     `.scratch/orchestration/landings.jsonl`, which `line-check` reads.
   - commits the card's records, the uncommitted files under `work/orders/` and the trail, by path in one
     `orders: ...` commit, kept local: main's pushed commit is the one the chef signed. Every other uncommitted file stays yours. Then it runs `canvas tidy`.

   A refusal stops before main moves. Once main has moved, a step that fails is an issue: integrate reports
   it, runs the rest and exits 1. A cook still running keeps its window and station (`cook-alive`); run
   `station done <slice>` once it retires. Then `{kitchen: version move}`, once, and
   `{kitchen: the same landing for each second repo that is not a submodule}`.
4. On a refusal, write the trail row by hand: `--phase integrate --decision "land <slice>" --result refused`
   with the reason.

**Stop when** the slice is on main and the trail row is written, with main pushed if you gave a signed `--push`,
or the landing was refused with its reason in the trail. Red on main after a landing: go to `bisect-reds.md` before landing anything else.
