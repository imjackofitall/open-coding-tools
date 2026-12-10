---
name: magazine-feature
description: Make a magazine feature about a repo, an app or one feature of it. Plain HTML and CSS laid out as landscape magazine spreads, built only from real screenshots and true claims, and exported to a PDF to show people. Use when asked to "make a magazine feature for this repo", "a magazine spread about this feature", "a marketing page in magazine style", or "a PDF I can show my friends".
---

# Magazine feature

Make a feature in a future tech magazine about the subject: the repo, or the one feature the user names. It is bold and professional, every picture is a real screenshot and every claim is true. The worked example is `example/index.html` (Play Pen, seven spreads). Open it before you start and copy its shared CSS.

Output, in the repo being featured. Commit nothing:

```
.scratch/<subject>-magazine/
  index.html        the feature
  img/              crops and pictures the page uses, nothing else
  shots/            raw captures
  claims.md         every fact the page states, with its source
  references.md     the editorial references and what each gave the page
  <subject>.pdf     the export
```

## 1. Know the subject

- Read the README, specs and docs for the subject, then the code where they are thin. Find what it is, who uses it, what is built and what is not.
- Write `claims.md` before any layout: one line per fact, with its source (file and line, command output, or a measurement you ran). Numbers come only from measurements or docs. Never invent a number, a quote or a customer.
- Anything not built yet is marked "Coming", or left out.
- The masthead is the product's own name. Don't invent a magazine title, issue number, price or byline.
- A named feature is the subject. The opener still says in one paragraph what the product is.

## 2. Get real pictures

Never draw or mock up UI. Typography, rules and charts of real numbers are fine.

| Subject | How to capture |
|---|---|
| A Mac app running in Play Pen, or any terminal program | Play Pen MCP at `http://127.0.0.1:7357/mcp`: `screenshot` with `{"id": "<pane>", "window": true}` for the whole window, or without `window` for one pane. Run a CLI or TUI in a pane you open with `open_pane`, then screenshot it. |
| A web app or site | Run it, then headless Chrome: `--headless=new --hide-scrollbars --window-size=1440,900 --screenshot=<file> <url>`. |
| An app with its own screenshot tool or API | Use that. |

- **Never run `screencapture`.** It shows the user a Screen Recording prompt.
- Call MCP servers with `fetch` from the eval tool, not `curl` in bash. `curl` can trigger an approval prompt that stalls you.
- Demo work goes in a scratch folder, such as `/tmp/<subject>-demo`. Chipolata only proposes changes to files committed in a git repo, so `git init` and commit the files first. Give demo cooks a small, real task with `send_text` and capture them while they work.
- Never type into a pane you did not open. Close your demo panes when done (`tmux -L play-pen kill-session -t <id>`), and leave the pane the user had selected selected again.
- A state that lasts a moment, such as an animation frame: screenshot in a tight loop (about 100 ms a frame), then pick the frame. Read the source for what each state is called and when it shows.
- Close-ups are crops of captures, made with `magick in.png -crop WxH+X+Y +repage out.png`. Captures are at 2x, so crop in those pixels.
  - `-fuzz 8% -trim +repage` cuts a badge or pill out exactly.
  - `-strip` on a crop whose background must match the page colour. The capture's display profile shifts its colours otherwise.
  - `image-rendering: pixelated` for pixel art scaled up.
- Delete every file in `img/` the page does not use.

## 3. Plan the spreads

Six to eight landscape spreads, 1440 by 900. One subject per spread. This order works:

1. **Cover.** The product name huge, a one-sentence headline, four short facts, a tilted hero screenshot and a round sticker.
2. **Opener.** "Meet <product>.", a standfirst, two columns of body copy with a drop cap, and the biggest clean screenshot with a caption.
3. **How it works.** An enlarged, annotated close-up (handwritten notes on leader lines), and the product's own terms defined.
4. **Numbers.** Measured facts on coloured cards, and one bar chart comparing a real number to something the reader knows.
5. **The craft detail.** The thing that makes it special, shown full size, then one frame of each state.
6. **Integration or durability.** The API or tool list, with a real request and its real reply.
7. **Back page.** A spec sheet table, a "Coming" box for unbuilt work, and a colophon that says how the pictures were made.

A fact may appear twice at most, such as a cover line and the spec sheet.

Before layout, look at two or three editorial references: the product's own website if it has one, Mobbin's editorial style collection, Wallpaper*, Kinfolk or Wired. Write in `references.md` what each one gives the page.

## 4. Write it

Follow the repo's writing rules. Where there are `unslop` and `speak-clearly` skills, apply them. Then:

- Headlines are short whole sentences that state a fact: "Quit Play Pen. Your agents keep working." The second line may be outlined.
- No slogans, aphorisms, metaphors, "not just X, but Y", forced threes, em or en dashes, curly quotes or arrows. Write "1 to 4 ms", not "1–4 ms".
- Use the product's own names for things, one name per thing, every time.
- Captions read "Figure N", then what the picture shows. They must be true of that exact capture.
- Use the language and spelling of the repo's docs.

## 5. Build it

Start from `example/index.html` and keep its shared CSS. Replace the spreads.

- **Scale.** `html { font-size: calc(100vw / 144) }`, every size in rem, and `.spread { position: relative; width: 144rem; height: 90rem; overflow: hidden }` with absolute positions inside. The page then keeps its layout at any width with no horizontal scroll.
- **Print.** In `@media print`: `html { font-size: 10px }`, `@page { size: 1440px 900px; margin: 0 }` and `.spread { break-after: page }`.
- **Fonts.** Use the repo's design system if it has one. Otherwise copy this skill's `assets/fonts.css` and `assets/fonts/` into the output folder and link them: Bricolage Grotesque for display, Karla for captions, JetBrains Mono for labels, Caveat for handwritten notes, and `ui-serif` for reading copy.
- **Colour.** Sample the product's own UI (`magick x.png -format '%[pixel:p{X,Y}]' info:`) and add one accent. Alternate dark spreads with paper ones.
- **Outlined text.** Use `color: transparent; -webkit-text-stroke: .16rem var(--stroke)` and set `--stroke` per spread. Never `currentColor`, because it is transparent there too.
- **Class names.** Scope them to their spread (`.quit .col-r`). Bare names like `.l`, `.r` or `.term` collide with shared classes such as folios.
- **Marks for the check.** Mark an element that is meant to bleed off its spread with `data-bleed`, and one that is meant to overlap another with `data-overlap-ok`.
- **Chrome's PDF.** It prints blurred box shadows and blended grain as grey boxes, and rasterises 3D transforms at low resolution. In print, hide the grain, set `box-shadow: none !important`, swap the 3D tilt for a 2D `rotate()`, and give images 1px outlines.

## 6. Check it

Set `C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`, `SKILL` to this skill's folder and `D` to the output folder. Run these after the last edit:

```sh
mkdir -p /tmp/mag
"$C" --headless=new --disable-gpu --hide-scrollbars --window-size=1440,900 --virtual-time-budget=3000 --screenshot=/tmp/mag/view.png "file://$D/index.html"
# Full length is spreads x 900, plus 1 px a border between spreads.
"$C" --headless=new --disable-gpu --hide-scrollbars --window-size=1440,6306 --virtual-time-budget=3000 --screenshot=/tmp/mag/full.png "file://$D/index.html"
"$C" --headless=new --disable-gpu --allow-file-access-from-files --window-size=1440,900 --virtual-time-budget=6000 \
  --dump-dom "file://$SKILL/scripts/check.html?$D/index.html" 2>/dev/null | sed -n '/<pre id="out">/,/<\/pre>/p'
"$C" --headless=new --disable-gpu --no-pdf-header-footer --virtual-time-budget=5000 --print-to-pdf="$D/<subject>.pdf" "file://$D/index.html"
swift "$SKILL/scripts/pdf-pages.swift" "$D/<subject>.pdf" /tmp/mag
```

1. Look at the 1440 by 900 view, and at each spread cropped from the full-length capture.
2. The check must say "no problems found". It reports horizontal scroll, failed images and fonts, clipping, overflow and overlaps.
3. Look at every PDF page image. Print bugs only show there.
4. Fix and repeat until all three are clean. Then `open "$D/<subject>.pdf"` for the user and delete `/tmp/mag`.

## 7. Report

Three short lines: what you made and where, the checks you ran and their results, and anything left out or marked "Coming".
