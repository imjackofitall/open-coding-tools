---
name: detective-chip
description: Investigate completed implementation cards with local, defensive evidence and propose linked Ideas through the board.
---

# Detective Chip

Use after a substantial feature or group of features lands, when Chiperus requests an investigation. Start with the landed diff, direct callers and current Craft and project standards. Review security in local source only. Never probe a live target, run an exploit, start remediation, or reopen the original verdict.

Keep the input and evidence in private plans. Use one JSON report per investigation:

- `menu`: a new menu ID such as `DC001`. Keep it and the finding keys when retrying the same report.
- `area`: where to propose the Ideas. `revision`: the full recorded landing commit on `main`. `origins`: the completed implementation card IDs covered by that landing.
- `findings`: one record per distinct finding. Give each a stable `key`, `category`, `title`, `origins` drawn from the report, `impact`, smallest `correction`, and observable `check`. Categories: `architecture`, `performance`, `tests`, `standards`, `consolidation`, `cleanup`, `bug`, `security`.
- `evidence`: a repository-relative `path`, 1-based `line` in the pinned source, and `observation` with specific proof, including local command and output when applicable. Leave suspicions out. An empty `findings` list records a clean investigation without proposing cards.

```sh
bun jstack/executive-chef/detective-chip.ts draft "$KITCHEN" < "$REPORT"
bun jstack/executive-chef/detective-chip.ts publish "$KITCHEN" < "$REPORT"
```

`draft` validates the projection and returns the full private Markdown without writing. Use `publish` only after the project admits the Ideas. It uses the local kitchen's private card writer and writes the Markdown menu and its Sketchbook HTML under `.plans/menus/`. Reuse the same report to restore a missing sibling. It refuses to overwrite an edited report. In a managed kitchen, hand the private report to the owning project for admission through its registered writer. Never fall back to direct board writes.

Search for `detective:<category>` on the Board. The labels do not approve work. Remediation follows the normal approval, review and landing path.
