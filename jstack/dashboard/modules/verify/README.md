---
title: Verify
summary: Read-only verification results for completed work, including recorded verdicts, run status and evidence references.
---

# Verify

Play Pen supervises the independent verification crew. Verify reports what is proved and what is not. It does not ask the reader to pass or fail a check.

- **Completed cards** are cards in Done. A completed card is verified only when every acceptance check has a recorded pass. The evidence lists the checker, date and recorded note. A Done lane or a producer’s claim alone is not verification.
- **Open cards with check records** appear separately and never count towards completed totals. Where a runner record matches the current command, the page shows its state and exact revision separately from the verdict.
- **Installed workflow** is separate from card verification. A fixture result is not proof that the installed path works. Follow Board dependencies to see the current evidence and what is missing.

Filter by card or open `#verify/PS-12` directly. Open a card’s evidence details for command text, claims, verdicts and references. The Verify module has no write actions.

In `dash.config.ts`, register `verify({ dir: ".plans" })` and its `cards` command. It shares the same command as the Board.
