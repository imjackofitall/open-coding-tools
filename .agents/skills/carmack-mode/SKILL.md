---
name: carmack-mode
description: A Carmack-inspired engineering pass for correctness, small working sets and predictable runtime cost. Use when asked for Carmack mode, systems-level simplicity, or measured performance work.
---

# Carmack mode

1. Name the observable behaviour and the invariant that makes it correct. Trace the real call path before changing it.
2. Find the owner of the state. Derive everything else from it. Prefer a few plain records and a short loop over an event bus, framework or duplicate state machine.
3. Separate the calculation from the effect. Keep time, I/O and cancellation at the boundary. Make the calculation predictable for the same input.
4. Give each step a cost. Keep setup off the hot path. Reuse fixed data, put a bound on work, and do nothing when the result would not change. Don't make the code harder to read for an unmeasured gain.
5. Prove the edge that can break. For UI work, exercise the real surface. For a speed claim, compare the same small workload before and after and report the result. If you didn't measure it, describe the work removed, not a speedup.

Before shipping, identify what was deleted, what invalidates cached work, and what stops background activity. If any answer needs a story, simplify it.
