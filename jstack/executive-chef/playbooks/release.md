# Release

A release is on the chef's sign-off list. You prepare it; the chef runs it.

1. Check every slice in the release has an `integrate` row with result `done` in the trail, and no
   station for it is live (`station list`).
2. Run the kitchen's `check` and `ci-status` on main. Anything not `PASS`: stop and report it.
3. Run the remote verdicts the release needs and no more (`{kitchen: release-only checks}`, such as a
   native check on an OS the kitchen does not own). Each costs what `{kitchen: budgets}` allows.
4. Walk the release checklist (`{kitchen: release checklist}`) and record each item's command and result.
5. Draft the release notes from the trail's `integrate` rows, in `{kitchen: plans path}`.
6. Write the trail row:
   `--phase release --decision "release <version> ready" --why "checklist complete" --evidence "<check and ci-status lines>" --result waiting`.
7. Ask the chef: the version, the notes, the checklist results and the exact command
   (`{kitchen: release command}`) for the chef to run.

**Stop when** the chef has the ready release and its command, or a red item is reported. You never tag,
push or publish.
