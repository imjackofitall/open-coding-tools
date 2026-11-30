# Pause safely

The chef says stop, or the machine must sleep. Everything must be picked up later with nothing lost.

1. Open no new cooks and land nothing more.
2. Tell each cook, through the orchestrator, to stop at its next safe point and commit its work on its
   own slice branch with a message starting `wip:`. Cooks do not land, push or delete anything.
3. Wait for each cook's turn to end (the orchestrator wakes you), then check with
   `git -C <station> status --short` that each station is clean. List any that are not, with their files.
4. Check no knife is still running (land, a lane, a build) and no lock is held (`{kitchen: lock list}`).
5. Leave every station and lease as it is. Resuming is `resume-slice.md`, not a fresh start.
6. Run `handover.md` steps 1 to 3, so the next session knows where each slice stopped.
7. Write the trail row:
   `--phase pause --decision "pause <order>" --why "<reason>" --evidence "station list; handover file" --result done`.

**Stop when** every station is committed or listed as dirty, nothing is running, and the handover file
is written.
