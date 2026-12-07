# Prep's artist brief

The look and voice every Prep screen is reviewed against: paper and ink, pastels, type, drawing, Chipolata, motion, the five effect rules, flashing and budgets, each with why it holds and how to check it. The show is frozen. The working screens are open to refinement.

Prep is the setup of open-coding-tools. `jstack/prep/prep` copies jstack into a repo, wires the gates, builds the kitchen display and starts it, one real command at a time. It's drawn in the Sketchbook's pencil on dark paper, with Chipolata under the pass.

This is the brief a TUI designer reviews Prep's screens against. The rules come from `.plans/menus/MPT001-setup-tui-plan.md` (§5, §6, §11 to §16), `jstack/mascot/README.md` and the Sketchbook in `packages/design/`. The plan has the build detail. If this brief and the plan disagree, fix both in the same change.

## Frozen and open

The show is frozen until `prep --plain --yes` passes the fence test (plan §18, test 4) on a fresh Mac. Nothing new goes into it before then. A finding on a frozen screen gets written down, not fixed.

| Frozen: the show | Open: the working screens |
|---|---|
| The intro: the full cut, the short cut, Calm's pencil draw, the 3D Chipolata and the wipe (`intro.js`, `chip3d.js`) | The top row: `PREP`, the kitchen, a dot a step, `build · 7 of 10` |
| The finish: `READY FOR SERVICE` or `ALREADY PLATED`, the logo draw-in and the ticker (the `notes` and `plated` screens) | The checks |
| Sound, which isn't built | The run sheet (`Ready`) and its dry run |
| The words of the run-down, the thanks and the ticker (plan §6.1 to §6.3, `words.js`) | A step running, asking, failed or stopped |
| | The tape (`o`), the keys card (`?`) and the About screen's layout (`a`) |
| | Where Chipolata sits on a working screen |

Every screen after the intro is drawn by `render` in `jstack/prep/src/show/screens.js`. Refinement works inside the rules below. A change that needs a rule changed is a proposal for Ben, not a fix.

## How to look at it

`jstack/prep/src/show/demo.js` plays a made-up run through the real screens. Nothing runs and no repo is touched. Look at each screen at 120x36, then at 80x24, where the margins shrink, the title is one bold line and there's no dog.

```sh
bun jstack/prep/src/show/demo.js                         # night paper, truecolour, Live, the intro first
bun jstack/prep/src/show/demo.js --intro=none --fail=7   # straight to the working screens; step 7 fails
bun jstack/prep/src/show/demo.js --paper=day
bun jstack/prep/src/show/demo.js --motion=calm
bun jstack/prep/src/show/demo.js --tier=c                # 256 colours; d is 16 colours, e is NO_COLOR
bun jstack/prep/src/show/demo.js --speed=0.5             # half speed, to watch the motion
```

Screenshot with the terminal's own tool (Cmd-Shift-4 on macOS). Name each shot by screen, paper, tier and size, such as `failed-night-b-120x36.png`. Review in Ghostty, iTerm2 and nodeterm, the three terminals the budgets are measured in.

The checks below use these commands, run from the repo root:

```sh
# The show's own tests: flashing, output holding still, Calm, poses, one dog, the 256 table
bun test jstack/prep/test/show

# Contrast of each ink on each paper (text needs 4.5)
bun -e 'import("./jstack/prep/src/show/palette.js").then(({ palette, contrast }) => { for (const p of ["night", "day"]) { const P = palette(p); for (const k of ["ink", "inkSoft", "inkQuiet", "inkFaint"]) console.log(p, k, contrast(P[k], P.paper).toFixed(2)); } })'

# Every colour is a Sketchbook token: prints only the intro's five neon colours
for h in $(sed -n '/^export const DAY/,/^export const NEON/p' jstack/prep/src/show/palette.js | rg -o '0x[0-9a-f]{6}' | sort -u | sed 's/0x//'); do rg -qi "#$h" packages/design/css || echo "not in Sketchbook: #$h"; done

# The voice: prints nothing
rg -n -i -w 'demoscene|cracktro|cracktros|warez|greets|greetz|presents|elite|leet|crew|scroller|hackers' jstack/prep/src .plans/menus/MPT001-setup-tui-plan.md
```

## The voice

**No demoscene, warez, cracktro or Hackers vocabulary or styling.** The look research (`.scratch/orchestration/tui/look.md`) studied Hackers (1995), cracktros and the demoscene. They were inspiration only, for timing and craft. None of their words, names, jokes or looks reach a screen, the ticker, a doc or a commit message.

So: no greets, no "presents", no crew or handle names, no leetspeak, no "elite", no "hack the planet". No NFO boxes, skulls, matrix rain, green phosphor, scanlines, glitch text or fake typing. What the show kept from that world is already dressed as a kitchen: the rail of tickets, the ticker, the steel `PREP`. A new idea from the same place gets the same treatment or stays out.

Why: Prep sets up a kitchen for service. The scene's look is someone else's culture worn as a costume, it ties a setup tool to cracked software, and it fights the pencil and paper.

Check: the voice command prints nothing. Then read every line on every screen and in `jstack/prep/src/show/words.js` as Ben would say it.

| Rule | Why | Check |
|---|---|---|
| Kitchen words: service, hand-in, station, chef, 86 | They're jstack's words, used across the docs and the display | Read each screen |
| A working screen shows the step's name, one plain sentence and at most one choice, with the safe default picked (`▸`) | One thing a screen. You know what's happening without reading a log | The demo, each step |
| Working screens use sentence case. The show uses capitals and short lines in Live, sentence case in Calm | Capitals are for the show. They shout on a working screen | `--motion=calm`, the finish |
| Jokes only at tools, never at a person | Plan §19 | Read `words.js` |
| A missing value reads `unknown` (`UNKNOWN` in the show), never 0 | A 0 is a fact that isn't true | `rg -n -i unknown jstack/prep/src/show/words.js` |
| No fake progress: no percentage, no bar, no dot on a timer. A dot moves on a fact: an exit code, a line `dash` prints, a file that now exists | The screen says only what's true | `--speed=0.5`: a dot fills when its step's command ends, never before |
| Australian spelling, plain words, no em dashes | House style (`jstack/craft.md`) | `rg -n '\x{2014}' jstack/prep/src/show` prints nothing |

## Paper and ink

The Sketchbook tokens (`packages/design/css/sketchbook.css`, `sketchbook-docs.css`), copied into `jstack/prep/src/show/palette.js`:

| Token | Night | Day | Use |
|---|---|---|---|
| paper | `#1C2430` | `#FBF9F1` | the background |
| paper-shade | `#323E41` | `#F1EDDF` | the tape's background |
| paper-deep | `#0A0E14` | `#E6E1CF` | the intro's static and opening paper |
| grid-dot | `#273140` | `#E9EDF2` | `·` every 4 columns and 2 rows |
| ink | `#FBF9F1` | `#26313D` | lines, text, command output |
| ink-soft | `#C4CFD3` | `#616D7A` | hand notes |
| ink-quiet | `#A6B0BA` | `#76818D` | times, counts |
| ink-faint | `#5A6672` | `#A6B0BA` | rules, static, to-do dots. Never text |

Pastels, with dark ink `#26313D` on them: rose `#F6B8C7`, apricot `#FBD1A2`, lemon `#F0E49B`, mint `#B4E2C5`, sky `#A6D3EF`, lilac `#CBBEE8` and sand `#E8D9BC`.

| Rule | Why | Check |
|---|---|---|
| Every colour is a Sketchbook token, except the intro's neon | One look across the docs, the display and Prep. A colour that's wrong is fixed in `packages/design`, never around it | The token command prints the five neon colours and nothing else |
| Night paper by default. Day when the terminal reports a light theme (mode 2031) or with `--paper=day` | Prep is drawn on dark paper. It still has to read in a light terminal | The demo with and without `--paper=day` |
| Still text is ink and its shades. On working screens a pastel is a tag: a pastel ground with dark ink on it | Pastel letters on day paper fall under 1.6:1 | Each tag in the demo on day paper |
| Pastel letters only on night paper: the ticker, the failed `✗`. On day paper the ticker is ink | Same reason | `--paper=day`, the finish |
| Rose means failed or missing. Apricot means a warning or too old. Mint means done, in the intro's rail. Lemon, sky, lilac and sand carry no state | One meaning a colour, so a glance is enough | `--fail=7`, the checks |
| Neon is for the intro only: red, green and blue copies of `PREP` slide together in the full cut, then fade back to ink within a second | Neon on paper shouts. The working screens are quiet | `rg -n -i neon jstack/prep/src/show/screens.js` prints nothing |
| Never colour alone. Every state has a word or a glyph in every tier: `✓`, `✗`, `missing`, `too old` | Colour-blind readers, 16 colours and `NO_COLOR` lose the colour | `--tier=e --fail=7` |
| Text keeps 4.5:1 on paper. Static and the dot grid stay within 3 levels of paper | WCAG 1.4.3. The paper's texture never competes with the words | The contrast command |

**Tiers** are picked from `NO_COLOR` and colour depth, never from the terminal's name. B is truecolour, all of the above. C is 256 colours through a hand-picked table (lemon 229, apricot 223, mint 151, sky 153). D is 16 colours, with no dog. E is `NO_COLOR`: ink only, bold and reverse for state, `✗` for a failed dot, no grid and no dog. Check with `--tier=c`, `d` and `e`, and the palette tests.

## Type

| Rule | Why | Check |
|---|---|---|
| Mono is the terminal's own font, for every command and every line of output | It's the user's terminal. Prep never picks a font | Nothing to set |
| The display face (`face.js`, half-blocks) is for `PREP` (5 rows), a step's title (3 rows) and the kitchen's name. Never for output | Output has to stay exact and copyable | No command, path or output line in half-blocks |
| Under 100x30 and in tier E the title is one bold line | The face needs room it doesn't have there | The demo at 80x24, and `--tier=e` |
| The text column is 72 columns at most | A line you can read in one go | The demo in a window 200 wide |

## Drawing

| Rule | Why | Check |
|---|---|---|
| The paper carries the dot grid on every screen but tier E | It's the Sketchbook's paper | Look behind the text |
| Working screens draw no boxes: text, a row of dots and the tape's paper-shade ground | Boxes are noise around one thing a screen | Every working screen |
| The parts sit where plan §5 puts them: the top row on row 1, the title, the sentence, two notes at most (warnings first with an apricot `!`), the live line, the hints two rows from the bottom, Chipolata bottom right | Every screen reads the same way, so only the step changes | The demo, step to step |
| Output is one live line until you press `o` or a step fails | The run is the story, the log isn't | Step 7 in the demo |

## Chipolata

Chipolata, Chip for short, is jstack's dog, a black and tan dachshund who waits where cooks hand in their work. The art is in `jstack/mascot/term/*.ans`, 32 columns by 9 rows, bottom right beside the text column.

| Pose | When in Prep |
|---|---|
| Sitting | waiting on a choice |
| Trotting, two frames swapped every 400 ms | a command is running |
| Sniffing, nose up | Prep needs you: a fix to run, a tool to install, a credential |
| Ears flat | a step failed |
| Tail going | the finish: everything landed |
| Asleep in a basket | nothing to do, or 2 minutes with no key on a choice screen |

| Rule | Why | Check |
|---|---|---|
| One per view, in the pose that's true right now | The pose carries the state. A wrong pose lies | The poses tests; `--fail=7` shows ears flat |
| Never recoloured off the palette, never stretched, never mirrored (it faces right, towards the work). No hat, no words in its mouth, no speech bubble | It's one dog across the docs, the display and Prep | Each pose in the demo |
| Keep the one-pixel ink-faint keyline, and the head's height clear around it | The keyline holds the black coat off dark paper. Crowded, it stops reading as a dog | Look on night paper |
| No dog on the tape, under 100x30, or in tiers D and E | No room, or not enough colour to draw it | The demo at 80x24, `--tier=d`, `o` |
| Calm holds `trotting-1` still while a command runs | Calm never moves the dog | `--motion=calm` |
| The 3D Chipolata is in the intro only, and gone before the flat one trots in | One per view | The chip3d tests |
| Art changes go in the pixel maps in `jstack/mascot/make.ts` (then `bun jstack/mascot/make.ts`), never in `jstack/prep/` | The mascot folder is the source | `git diff --stat jstack/mascot` beside any art change |

## Motion

One clock at a time:

| Level | When | Clock | Allows |
|---|---|---|---|
| Show | the intro | 30 fps | everything in plan §6 |
| Live | the default | 12 fps | the breathing dot, Chipolata's trot, the finish's 700 ms logo draw-in and its ticker |
| Calm | `c`, `--motion=calm`, macOS reduced motion | 4 fps | the dot breathes every 4 s, Chipolata holds still, the logo is drawn at once, the ticker is one flat row at 4 letters a second |

Losing focus caps the clock at 6 fps. Over SSH there's no intro and Live is capped at 6 fps. If writing a frame takes longer than one interval, the clock halves until writes catch up. Calm is never blank: the dot still breathes.

Why: Prep runs beside a build. Motion that costs a core or pulls the eye from the output is in the way. Check: the Calm tests (at most 4 frames a second, no transition longer than 150 ms, something moves every second), then `--motion=calm` by eye.

## The five effect rules

1. **Output holds still.** A cell holding a command's output, a command line, a path or a choice is held (`cells.js`), and effects paint round it. Why: you read and copy it, and it's the truth of the run. Check: test 9 in `jstack/prep/test/show/motion.test.js`.
2. **Effects never hold back output or a key.** Output paints first. 500 install lines arriving at once land in one frame. A key reaches the screen within 50 ms, and any key in the intro reaches the first screen within 150 ms. Why: Prep is a tool before it's a show. Check: the intro tests, and the tape (`o`) keeping up during step 7 in the demo.
3. **Two gentle things at most on a working screen,** far apart: the breathing dot and Chipolata. A failure is said in words, a rose `✗` and a rose dot. It has no effect of its own: no shake, no flash, no wash of colour. Why: a quiet screen makes the one thing that changes easy to see. Check: `--fail=7`, where only the dot and the dog move.
4. **Contrast floor.** Text keeps 4.5:1 on paper. Static and the dot grid stay within 3 levels of paper. Check: the contrast command.
5. **Stillness is a signal.** A command quiet for 20 s says so on its live line: `nothing new for 20 s · …`. Why: otherwise a stuck build and a slow one look the same. Check: `liveLine` in `screens.js`, and a real step 7, which goes quiet long enough to see it.

## Flashing

No area changes luminance more than three times in any one second (WCAG 2.3.1). An area is about 40x15 cells, at 8.5x17 px a cell. A frame limiter enforces it.

Why: flashing can set off a seizure, and no effect is worth that. Check: test 8 in `motion.test.js` slides the window over every frame of every effect at every motion level, on night and day paper.

## Budgets

| Measure | Budget |
|---|---|
| shim to first frame | 150 ms |
| key to screen | 50 ms |
| Prep's CPU, Live, while a command runs or on a choice | under 2 % of one core |
| Prep's CPU, Calm | under 1 % |
| bytes written to the terminal | under 64 KB/s in Live, 8 KB/s in Calm |
| memory | 80 MB resident |
| Show motion | the intro, 11.76 s at most, never over SSH |
| dependencies | none: `node:` imports only |

Why: Prep runs while the install and build run. It mustn't slow the build or the machine. Bytes follow the cells that change, not the frame rate, so an effect's cost is the cells it changes each frame.

Check: `prep check` is planned (plan §15) and not built yet. Today the chip3d tests hold the opening under 64 KB in every second after the first paint. A proposed effect says how many cells it changes a frame.

## Writing a finding

One finding a line: the screen, paper, tier and size, the rule it breaks (by its heading here), what's wrong, and the screenshot. A fix goes into the working screens, or into `packages/design` when the fault is the Sketchbook's own. Findings on the show are kept for when the freeze lifts.
