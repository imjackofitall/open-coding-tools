---
title: "Prep's artist brief"
nav: "House style: Prep's artist brief"
summary: The look and voice every Prep screen is reviewed against. Pencil on dark paper, quiet working screens, Chipolata in the pose that's true, and nothing borrowed from the demoscene. The show is frozen; the working screens are open.
order: 13
---

Prep is the setup of open-coding-tools. `prep/prep` copies jstack into a repo, wires the gates, builds the kitchen display and starts it, one real command at a time, drawn in the Sketchbook's pencil on dark paper with Chipolata under the pass. A TUI designer reviews its screens against this page. The detail is in `plans/setup-tui-plan.md`, `jstack/mascot/README.md` and `packages/design/`. If this page and the plan disagree, fix both in the same change.

The show is frozen until `prep --plain --yes` passes the fence test on a fresh Mac: the intro, the finish and its ticker, and their words. A finding there gets written down, not fixed. The working screens drawn by `render` in `prep/src/show/screens.js` are open. A change that needs a rule changed is a proposal for Ben, not a fix.

`node prep/src/show/demo.js` plays a made-up run through the real screens and touches nothing. Look at each at 120x36 and 80x24, on day paper (`--paper=day`), in Calm (`--motion=calm`), at each colour tier (`--tier=c`, `d`, `e`) and failing (`--fail=7`). The show's tests are `node --test 'prep/test/show/*.test.js'`.

## The voice

No demoscene, warez, cracktro or Hackers words or looks. They were inspiration for timing and craft, nothing more: no greets, no "presents", no leetspeak, no skulls, matrix rain, scanlines or fake typing. What the show kept from that world is already dressed as a kitchen: the rail of tickets, the ticker, the steel `PREP`. That scene is someone else's culture worn as a costume, and it fights the pencil and paper.

A working screen shows the step's name, one plain sentence and at most one choice, with the safe default picked. Sentence case; capitals are for the show. Jokes only at tools, never at a person. A missing value reads `unknown`, never 0. No fake progress: a dot moves on a fact, never a timer. Australian spelling, no em dashes.

## The look

Every colour is a Sketchbook token, except the intro's neon. Night paper by default, day when the terminal reports a light theme. Text is ink at 4.5:1 on paper; a pastel is a tag, with dark ink on it. Rose means failed or missing, apricot a warning, mint done. Every state also has a word or a glyph, `✓`, `✗`, `missing`, down to `NO_COLOR`.

The terminal's own font for output, the half-block face only for `PREP`, a step's title and the kitchen's name. A 72-column text column, the dot grid behind it, no boxes, and output as one live line until you press `o` or a step fails.

Chipolata sits bottom right, one per view, in the pose that's true: sitting on a choice, trotting while a command runs, sniffing when Prep needs you, ears flat on a failure, tail going at the finish, asleep with nothing to do. Never recoloured, stretched or mirrored, no hat, no speech bubble, and no dog under 100x30. Art changes go in `jstack/mascot/make.ts`.

## Motion and cost

One clock at a time: 30 fps for the intro, 12 for Live, 4 for Calm. Output holds still and effects paint round it. A key reaches the screen within 50 ms. Two gentle things at most on a working screen, the breathing dot and the dog, and a failure is said in words, never shaken or flashed. Nothing flashes more than three times a second. A command quiet for 20 s says so. Prep runs while npm builds, so it stays under 2% of one core, 64 KB/s to the terminal and 80 MB, with no dependencies.

A finding is one line: the screen, paper, tier and size, the rule it breaks, what's wrong, and the screenshot.
