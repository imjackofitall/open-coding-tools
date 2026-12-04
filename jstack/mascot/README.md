# Chipolata

Chipolata is jstack's dog: a black and tan dachshund who lives under the pass. Long body, short legs, black coat, tan
eyebrows, muzzle, chest and paws, and ears that flop. The kitchen runs over the top of it all day.

## Who Chipolata is

- Always underfoot, never in the way.
- Smells trouble before anyone sees it. If something is burning, the nose goes up first.
- Loyal to the chef, friendly with every cook, keeps an eye on the orders.
- Not a hero. A good dog who notices things.

## The poses

Each pose is a kitchen moment. Use the one that matches what the kitchen is doing, and nothing else.

| Pose | File | Means |
|---|---|---|
| Sitting | `svg/sitting.svg` | The default. Idle, all normal. |
| Trotting | `svg/trotting.svg` | A cook is working. |
| Sniffing, nose up | `svg/sniffing.svg` | Something needs the chef. |
| Asleep in a basket | `svg/asleep.svg` | All quiet. |
| Tail going | `svg/tail-going.svg` | All green, shipped. |
| Ears flat | `svg/ears-flat.svg` | A check has gone red. |
| Avatar | `svg/avatar.svg` | The round badge, for profiles and app icons. |
| Favicon | `svg/favicon-16.svg`, `svg/favicon-32.svg` | Browser tabs. Pixel art so it stays a sausage dog at 16 px. |

The docs site serves these files as they are, from `/assets/chipolata/` (a passthrough copy in `docs/eleventy.config.js`),
so there is no second copy to change.

## The ink

Every pose is drawn in Sketchbook ink, the way the docs draw a rough box: two SVG filters, no extra paths.

- `ink` goes on the group that holds the dog. It wobbles every edge (fractal noise, displacement 3), adds a one-unit
  paper edge, and lays a second pen pass under the dog, offset 2 by 2.5 in ink at 28%, like the shadow on a card.
- `pen` goes on each line drawn on its own: ear edges, the haunch, the mouth, closed eyes, the ground and the marks.
  Finer noise makes the line's weight come and go, like a nib.

Draw new shapes inside the `ink` group and give a lone line `filter="url(#pen)"`.

## In the terminal

`term/` has every full-size pose for the kitchen TUI, 32 columns by 9 lines:

- `*.ans`: truecolor half-blocks (`▀▄`). `cat` one to see it. Needs a terminal with 24-bit colour; where colour is off, show no dog.
- `trotting-1` and `trotting-2` are a two-frame trot. Swap them every 200 ms or so while a cook works.
- `status.ans`: two-row sprites facing into the pane. Sitting, four walking frames, sleeping, then the two refusal poses: ears back and a blink.
- `ChipolataPixels.otf` and `status-pixels.ans`: the same frames with every source pixel retained. The font gives each terminal cell its own colour tile.

The terminal art and both favicons come from the pixel maps in `make.ts`. Edit a map and run
`./jstack/mascot/make.ts`.
To regenerate the colour font, pass the absolute path to `package/dist/opentype.mjs` from `npm pack opentype.js@2.0.0` as the first argument to `make.ts`. The encoder is only needed to build the font, not to run Chipolata.

## Rules

- **Sizes.** Full-body poses no smaller than 96 px wide. The avatar no smaller than 24 px. Below 24 px use a favicon.
- **Clear space.** Leave at least the height of the head clear on every side. Don't crowd it with text or other marks.
- **Never stretched.** Scale it whole. Keep the `viewBox` ratio.
- **Never recoloured off the palette.** Only these, all from Sketchbook:

| Part | Colour | Token |
|---|---|---|
| Coat and line | `#26313D` | ink |
| Tan points | `#FBD1A2` | apricot |
| Eyes and nose | `#0A0E14` | dark paper-deep |
| Eye glints, the edge on dark | `#FBF9F1` | paper |
| Ear edge, wag, sniffs, snores | `#76818D` | ink-quiet |
| Ground line, terminal keyline | `#A6B0BA` | ink-faint |
| Tongue, cheeks | `#F6B8C7` | rose |
| Basket | `#E8D9BC`, `#E6E1CF` | sand, paper-deep |
| Blanket, worried drop | `#A6D3EF` | sky |
| Badge and favicon tile | `#F0E49B` | lemon |

- **Light and dark.** Every pose carries a thin paper edge round the dog. It vanishes on light paper and holds the black
  coat off a dark page. Keep it thin: one unit, never a sticker outline. The terminal art does the same with an
  ink-faint keyline, one pixel. Don't remove either.
- **Faces right**, towards the work. Don't mirror it, rotate it, add a hat or put words in its mouth.
- **One per view.** A page or screen shows one Chipolata, in the pose that's true right now.
