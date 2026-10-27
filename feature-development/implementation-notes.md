# FD implementation notes

Read this when implementing an FD phase, or when the user asks to add implementation notes ("update the FD with what
you did", "add implementation notes for Phase N"). The planning loop never writes these notes; it only leaves the empty
`#### Implementation notes` placeholder in each phase.

## When notes get written

- During the implementation task, immediately after each phase's code lands (or in tight increments as code lands).
- Or retroactively, when the user asks.

## The template

Once a phase ships, fill in its `#### Implementation notes` block using this template. It is intentionally more verbose
than the Plan block — a reviewer with no session context should be able to reconstruct the change from these notes
alone.

```markdown
#### Implementation notes

##### Files touched

- `path/to/file.ts` — {what changed, in one line. Reference the function or section if non-obvious.}
- `path/to/other.ts` (new) — {what it is and why.}

(No new dependencies / Added dep `foo@1.2`. / No env vars added. / No DB changes.)

##### Deviations from the plan

- **{Heading of the deviation}.** {One short paragraph: what the plan said, what was actually done, why the change was
  made, whether it was reversible. If a deviation should have looped back to the user but didn't, flag that explicitly.}

(Use `_None._` if the implementation matched the plan exactly.)

##### How to test (manual, this session)

1. {Concrete step a reviewer can run.}
2. {Next step.}
3. {What to look for to confirm the phase is good.}

##### Verification status

- V1 — {pass / fail / pending user manual test}.
- V2 — …

##### Follow-ups deferred

- {Anything the implementation surfaced that didn't ship in this phase. If big enough to warrant its own FD, say so.}

(Use `_None._` if nothing was deferred.)
```

Verbosity rule: **Plan blocks stay terse, Implementation notes get verbose.** The notes are the durable record of what
actually happened.

## Decisions made during implementation

If a unilateral decision was made during implementation (e.g. "coalesce horizontal runs in the EPS writer"), append it
to the existing Decisions table with an `(impl)` tag in the Question column so the audit trail captures decisions made
outside the planning loop. Keep the table chronological — implementation decisions go at the bottom.
