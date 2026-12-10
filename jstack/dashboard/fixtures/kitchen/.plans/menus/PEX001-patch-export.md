---
key: PEX001
title: Share patches as files
summary: Let musicians share patches without installing the studio.
approvals: { description: true, implementation: true }
cards:
  - id: PS-3
    title: Export a patch as a file
    slices:
      - id: PS-3-S1
        title: Write the patch as SysEx
        phase: Export
  - id: PS-8
    title: "Milestone: one real patch shared in the studio"
    dependsOn: [PS-3]
    slices:
      - id: PS-8-S1
        title: Share one exported patch through the real folder
        phase: Milestone
---

## Implementation

Write the current patch to a SysEx file from the studio's Export button.
