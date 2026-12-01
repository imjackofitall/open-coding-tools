# Run status

The chef asks where things stand. Every claim cites a command run in this turn.

1. Run `status` (branch, uncommitted, unlanded, unpushed, last tag per repo).
2. Run `station list` (each station's lease, heartbeat age, commits ahead of main, dirty files).
3. Run `ci-status` (local results first, then one read of the remote runs within the poll budget).
4. Read each cook's state through the orchestrator's read-back.
5. Read the order's trail for its last rows.
6. Report, pictures first if the kitchen has a display (`{kitchen: display}`), the board first. Open with
   whether anything waits on the chef and what, or say "nothing needs you". Then, per card and its slices,
   its state, its lanes and what it waits on. Each line names the command it came from.
7. Write the trail row:
   `--phase line-check --decision "status for the chef" --why "chef asked" --evidence "status; station list; ci-status" --result done`.

**Stop when** the report is sent and every state in it names its command. Status changes nothing.
