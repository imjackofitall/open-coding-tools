# Run status

The chef asks where things stand. He wants outcomes, not activity: what landed, what he can see, what's next.
Every claim cites a command run in this turn.

1. Run `git log main --since=<last report> --oneline` and read the trail's `integrate` rows since then: what landed.
2. Run `status` (branch, uncommitted, unlanded, unpushed, last tag per repo) and `ci-status` (local results
   first, then one read of the remote runs within the poll budget).
3. Run `line-check`, and act on what it flags before you report (`SKILL.md`, "The line check").
4. Report, pictures first if the kitchen has a display (`{kitchen: display}`), the board first:
   - **Waiting on him:** his decision or sign-off, one line each, or "nothing needs you". Never a step an agent
     can do: do it before you report.
   - **Landed:** each hand-in since the last report, in plain words: what he can now do or see, and where
     (a page, a command, a screenshot). None landed? Say why, and what you changed about it.
   - **Next:** the slices cooking, each with what it will land and what stands in its way.
   Each line names the command it came from. No card admin, briefs or messages counted as progress.
5. Write the trail row:
   `--phase line-check --decision "status for the chef" --why "chef asked" --evidence "git log main; status; line-check; ci-status" --result done`.

**Stop when** the report is sent and every state in it names its command.
