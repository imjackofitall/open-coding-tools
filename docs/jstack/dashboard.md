---
title: "The kitchen display: the chef's view of the kitchen"
nav: The kitchen display
summary: Every kitchen runs one local kitchen display, its dashboard, and it opens on the board. The chef reads a page; the executive chef and cooks read the same data as JSON.
order: 4
dog: asleep
---

Every kitchen runs one kitchen display, a dashboard on your own machine. It serves you first and the agents second, and it always opens on [the board](/jstack/board/). The old "now" screen was unreadable as a page of its own, so what it tried to say belongs in the board's sidebar.

The core came from makersketch's dashboard, and jstack copies it into each kitchen unchanged. Each kitchen picks its own modules. Beside the board, jstack's own modules show the cooks, git, the invariants, the trail, the faults and this machine, and an overview tiles them all.

## How a value reaches the page

{% drawing "drawings/jstack/dashboard.svg", "", 1 %}

A module is one folder. Its sources are files read through a zod schema, or commands from an allowlist, run with fixed arguments and never through a shell. One timer per process reads each source once a tick, however many pages and agents are watching. The module's `derive` is pure, sources in and a section out, and skipped when nothing changed. A page only receives the badges and the module it's showing.

Every value comes from its source as it is now. A missing or broken file shows as missing, naming the file, never as zero. If a read fails, the page says Reconnecting, so stale data never passes for live.

{% drawing "drawings/jstack/dashboard.svg", "", 2 %}

Your actions are writes: answer a question, refine a card's words or checks, archive. A module declares each one, and nothing else writes. Every write needs your key, which only the page opened by `dash open` holds, so a cook posting without it gets a 403. Pages update within 200 ms. Restarting the display (`dash start`, as a rebuild after a landing does) never asks you for the key and leaves the board on your canvas as it is, so it may say Read only until you run `dash open --canvas`.

The agents read the same section you do. The page's stream, `/api/stream?module=<id>` on the display's port, sends it as JSON, and a source that couldn't be read names its file there too.

Use Overview for a short list of work in development, what can start next, and completed cards. Links open the original cards. **Needs executive chef** is the triage queue; decisions that are yours still wait for you. Agents can get the same work summary in one JSON response from `GET /api/board` on the local display port.

Open **Dependency map** from the Board to see connected cards once, from completed work to planned successors. Focus on a plan without losing its links to other plans. Under **Factory progress and evidence**, fixture results stay separate from installed proof and do not move cards to Done.

**Verify** reports what the independent verification crew proved. Open a card to see recorded verdicts, command results and evidence references. A producer’s claim is not a verdict. Verify does not ask you to sign off checks. Installed workflow status is separate from fixture and card results.

## Results

The display's Results page, at `/results`, is where the cooks and the executive chef show you what they finished: newest first, a title, a few words and a screenshot each. It refreshes itself every 20 seconds. `jstack results add --title "…" --text "…" --image shot.png` adds one, kept in the kitchen's private `.scratch/results/`.

`dash open --canvas` puts Results in your Your view frame, then the board, at the sizes you set by hand: your terminal 1488 by 1752, Results 1608 by 1704, the board 2088 by 1680, tops aligned, and each cook's window 1028 by 1100 in the row below. It makes a window bigger to reach those sizes, never smaller, so a window you made bigger keeps your size.

## First look

Someone seeing a page for the first time should know within seconds what it is, what it's telling them, and whether they need to do anything. Codes and long tables come after. A page only its builder can read fails, however right its data.

`jstack/dashboard/scripts/first-look.ts` checks it: a 1280 by 800 screenshot of each page, shown to three fresh readers with no tools, marked against the kitchen's records, never the page's own words. A page passes at 3 of 3. It runs in the tastings of every plate that changes the display, and below 3 the verdict is ISSUES. It costs money and minutes, so not on every commit.

## Fast and local

A page answers in 100 ms and new data shows within 2 seconds. Those are its [speed budgets](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/dashboard/budgets.md), measured on the built display.

It's local only: bound to `127.0.0.1`, a built Next.js with its telemetry off, fonts bundled, a `default-src 'self'` policy, and no request out except the allowlisted commands. A gate stops any cook adding an analytics package.

The core and generic modules carry jstack's version and a hash each in `kitchen/jstack.lock`, and `check` refuses a copy that differs, so changes go to jstack first. Setting it up: [start on your repo](/jstack/adopting/).
