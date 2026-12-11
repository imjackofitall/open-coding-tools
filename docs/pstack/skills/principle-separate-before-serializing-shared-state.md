---
title: principle-separate-before-serializing-shared-state
nav: separate-before-serializing-shared-state
parent: /pstack/skills/
group: principles
summary: Not written yet. Lauren's own description and the source are below.
order: 4.41
---

> Apply when concurrent actors might write to the same file, branch, key, or state object. Eliminate the sharing first; serialize structurally only when one shared writer is a real invariant.

Source: [`pstack/skills/principle-separate-before-serializing-shared-state`](https://github.com/cursor/plugins/tree/main/pstack/skills/principle-separate-before-serializing-shared-state)
