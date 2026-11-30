# Handover

The order moves to another session: your context is full, or another executive chef takes over.

1. Run a line check first, so the handover says what is true now.
2. Run `handover`. It writes a short, task-only file: the order and its predicate, each slice's state,
   the next step, the lanes still owed, and the trail's path. Nothing about how you felt about it.
3. Read the file back and check each state in it against `station list` and the trail.
4. Write the trail row:
   `--phase handover --decision "hand over <order>" --why "<reason>" --evidence "<handover file path>" --result done`.
5. Open the next executive chef with the orchestrator's open verb, with this skill and the handover file
   as its brief. Its first step is `resume-slice.md` for each slice without a live cook.

**Stop when** the handover file is written, checked and copied, and the next executive chef has it.
