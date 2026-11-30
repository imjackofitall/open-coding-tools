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

The docs site uses a copy of the sitting pose at `docs/src/assets/jstack/chipolata-sitting.svg`. These files are the
source: change them here, then copy.

## In the terminal

`term/` has every pose for the kitchen TUI, about 24 columns wide:

- `*.ans`: truecolor half-blocks (`▀▄`). `cat` one to see it. Needs a terminal with 24-bit colour.
- `*.txt`: plain ASCII, for anywhere colour is off.
- `trotting-1` and `trotting-2` are a two-frame trot. Swap them every 200 ms or so while a cook works.

The half-block art and both favicons come from the pixel maps in `make.py`. Edit a map and run
`python3 jstack/mascot/make.py`. The ASCII is drawn by hand.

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
| Eye glints, dark keyline | `#FBF9F1` | paper |
| Ear edge, wag, sniffs, snores | `#76818D` | ink-quiet |
| Ground line | `#A6B0BA` | ink-faint |
| Tongue, cheeks | `#F6B8C7` | rose |
| Basket | `#E8D9BC`, `#E6E1CF` | sand, paper-deep |
| Blanket, worried drop | `#A6D3EF` | sky |
| Badge and favicon tile | `#F0E49B` | lemon |

- **Light and dark.** Every pose carries a paper keyline round the dog. It vanishes on light paper and holds the black
  coat off a dark page. Don't remove it.
- **Faces right**, towards the work. Don't mirror it, rotate it, add a hat or put words in its mouth.
- **One per view.** A page or screen shows one Chipolata, in the pose that's true right now.
