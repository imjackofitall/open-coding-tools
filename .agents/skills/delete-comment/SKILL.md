---
name: delete-comment
description: >-
  Audit code comments in a codebase or directory, delete tautologies and stale text, track excuses
  as issues, move non-obvious decisions into decision records, and enforce a comment ban with a
  decreasing baseline. Use when auditing or removing comments, cleaning up comment clutter, or
  setting up a comment lint rule.
---

# Delete comments

Audit every prose comment in the chosen scope. Delete noise and stale text, track hacks as issues, move real decisions into decision records, and block new comments with a lint rule.

## Scope and count

1. Confirm the target scope: a file, a directory, or the whole codebase. Skip generated files, vendored code, and lock files.
2. Separate machine directives from prose comments. Keep mandatory directives that a compiler, runtime, or licence policy requires, such as shebangs, build tags, or licence headers.
3. Inspect linter and type-checker suppressions, such as `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `nolint`, and `#[allow(...)]`, as candidate excuses rather than exempt directives.
4. Count every prose comment and comment line in scope before editing. Estimate how many lines of code you will shed by deleting every prose comment in scope. Count full comment lines apart from trailing inline comments that leave the code line intact.

## Categorise every comment

Read the surrounding code for each comment before acting. Assign one category and take its action.

| Category | Meaning | Action |
|---|---|---|
| Tautology | Repeats what the code already shows. | Delete the comment. |
| Stale | Describes old behaviour, removed code, or moved paths that no longer match the code. | Delete the comment. |
| Excuse | Justifies a hack, workaround, suppressed check, or broken invariant that lets bad code survive and spread. | Delete the comment and file an issue to fix the hack. |
| Decision record | Explains a non-obvious constraint, tradeoff, or external requirement that a reader cannot read from the code alone. | Move the rationale into a decision record, then delete the comment. |

Keep public API doc comments only where a published contract or toolchain requires them. Cut any tautology, stale detail, or excuse inside them.

## Execute by category

- **Tautology and stale.** Delete the comment and any blank line left behind. Never rewrite a tautology into a shorter comment.
- **Excuse.** File an issue in the repository's issue tracker or fault log naming the file, symbol, hack, and proper fix. When a pass produces several external issues, show the proposed list to the user before creating them. Delete the comment only after the hack is tracked.
- **Decision record.** Find where the repository stores decision records, such as `specifications/<area>/decisions/` or `docs/adr/`, and match its naming and front matter. Group related comments about one mechanism into one decision record instead of writing tiny duplicate files. If deleting a warning at a hazardous call site would hide a trap, ask the user before keeping a single reference to the decision record ID.
- **Work in batches.** When a scope is too large for one change, finish whole files or subdirectories in one pass so each touched file reaches zero prose comments.

## Ban comments with a decreasing baseline

After the first pass, add a lint check that bans prose comments in the target scope. Use a baseline so remaining files can clear over several changes.

1. Use the repository's existing linter or check command before adding a new tool.
2. Store a baseline file listing only the remaining files that still hold prose comments, with each file's current count.
3. Enforce three rules in the check:
   - Any file outside the baseline must have zero prose comments. New files fail if they add a comment.
   - Any file in the baseline fails if its prose comment count rises above its recorded baseline.
   - When a change deletes comments from a listed file, lower its recorded baseline in the same change. Remove the file from the baseline once its count reaches zero.
4. Exempt mandatory machine directives in the rule, and do not exempt linter suppressions.
5. Prove the rule works: confirm it fails when you add a comment to a clean file and passes after you remove that comment.

On later runs of `/delete-comment`, pick the next files from the baseline, run the same audit and actions, and lower or remove their baseline entries until the baseline file is empty, then delete it.

## Verify and report

Run the smallest check that confirms the touched files compile and pass their tests, plus the comment lint check.

Report the result in plain numbers:

- Scope audited and files cleared in this pass.
- Comment counts by category: tautology, stale, excuse, and decision record.
- Issues filed or proposed for excuses, with file and symbol.
- Decision records added or updated.
- Lint rule location and remaining baseline count.
- Lines deleted in this pass, and estimated total lines shed once you delete all remaining comments in scope.
