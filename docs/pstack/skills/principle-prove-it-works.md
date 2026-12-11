---
title: Prove It Works
nav: prove-it-works
parent: /pstack/skills/
group: principles
summary: Lauren's rule for done. Check the real thing, not a stand-in for it, before you say a task is finished. It's two paragraphs long, and most of jstack's checking grew from it.
order: 4.39
---

This is [`principle-prove-it-works`](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-prove-it-works/SKILL.md), one of pstack's 24 principles. It applies "after completing a task, before declaring done", and the whole skill is two paragraphs.

## What it says

Check every result against the real thing: "run the feature, read the actual value, inspect the diff". A stand-in doesn't count. Lauren names the usual ones: "file mtimes, self-reports, cached output, 'it compiles'". A file changed recently, so it must be right. The agent says it worked. The output was there last time. It built. None of them shows the thing working.

Two lines in it are easy to skim past, and they're the best part.

- **"When a check fails, suspect the observation method before the system."** If the check says it's broken, first make sure the check is looking at the right thing. A stale build or the wrong port fails a check just as well as a real bug.
- **"Script the check when you can."** A script you can run again beats one look. Keep its output where a person can see it, and commit it only when someone has to audit the trail later.

## Where pstack uses it

The agent never reaches for it by itself: the skill turns that off. A playbook names it at the step that needs it, or you name it in your prompt.

- **Refactoring**, step 6: prove the behaviour hasn't changed "on the real artifact, not 'it compiles'". For a bigger reshape, diff the old and new outputs, or replay a recorded baseline against the new code.
- **Hillclimb**: one change, one measurement, keep it or revert it, and "never claim a win from code inspection".
- **Arena**: once the best parts of each attempt are merged into one, that result gets checked like any other work.
- **Steering an agent.** When it claims success because the build passed, her guide says to type one line: "apply prove it works. run the real import flow and show me the written records."

Her guide's page on [verifying and shipping](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/06-verify-and-ship.md) starts from it: "'It compiles' is not evidence." Your job, it says, is to make the real thing checkable, so the agent can do the checking instead of waiting for you.

## What I took

- **A cook never reviews its own work.** Lauren's agent checks its own work against the real thing. I went one step further: [every hand-in goes through the gates and a reviewing cook](/jstack/executive-chef/#gates-and-review) that didn't write it, and the reviewing cook drives the real app. An inconclusive verdict is never a pass.
- **A claim needs a command behind it.** [`status-claim.sh`](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/hooks/status-claim.sh) stops a reply that says "tests passed" or "pushed" when no command this turn could show it.
- **Evidence over claims.** It's one of the five lines at the top of jstack's craft rules: a thing works when a command or a screen shows it working, not when someone says so.
