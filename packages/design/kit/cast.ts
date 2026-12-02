// The cast: the kitchen's people and things, drawn the way every drawing on the site draws them, for
// diagrams to place by name. The people are docs/drawings/jstack/cast.svg's (copy a character from
// there, never draw a new one); the things are drawn here. Each look is drawn about its own origin,
// 84 wide and from y -56 (the top of a hat) to y 64 (the shoulders), so any look fits the same slot.
// Lines and fills only: a look holds no text, so it can sit in a `wob` group and wobble with the pen.

const FACE = `<circle class="ln f-paper" cx="0" cy="4" r="17"/>
<ellipse class="f-knife" cx="-10" cy="10" rx="3.2" ry="2"/><ellipse class="f-knife" cx="10" cy="10" rx="3.2" ry="2"/>
<circle class="f-ink" cx="-6" cy="3" r="1.9"/><circle class="f-ink" cx="6" cy="3" r="1.9"/>
<path class="ln" d="M-5,10 Q0,14.5 5,10"/>`;
const body = (fill: string) => `<path class="ln ${fill}" d="M-34,64 C-34,40 -22,30 0,30 C22,30 34,40 34,64 Z"/>`;
const tallHat = `<path class="ln f-paper" d="M-16,-19 C-28,-22 -30,-44 -18,-47 C-17,-62 1,-64 5,-54 C14,-64 32,-55 24,-42 C32,-36 28,-20 16,-19 Z"/>
<path class="ln" d="M-6,-20 C-7,-30 -5,-38 -2,-43 M6,-20 C7,-30 6,-36 4,-40"/>
<path class="ln f-paper" d="M-15,-9 L-15,-20 L15,-20 L15,-9 Z"/>`;

export const LOOKS = {
  /** The executive chef: purple jacket, the tallest hat, a clipboard. */
  "executive-chef": `${body("f-coord")}
<path class="on-ln" d="M-10,31 L0,40 L10,31"/>
${FACE}
${tallHat}
<g transform="rotate(-8 6 52)">
<rect class="ln f-shade" x="-12" y="30" width="36" height="46" rx="4"/>
<rect class="ln f-paper" x="-8" y="36" width="28" height="36" rx="1.5"/>
<rect class="ln f-metal" x="-1" y="26" width="14" height="8" rx="2"/>
<path class="ln" style="stroke-width:1.2px" d="M-4,45 L-1,48 L4,42 M8,45 L16,45 M-4,56 L-1,59 L4,53 M8,56 L16,56 M8,66 L16,66"/>
</g>`,
  /** The chef: blue double-breasted jacket. */
  chef: `${body("f-chef")}
<path class="on-ln" d="M-10,31 L0,40 L10,31"/>
<circle class="f-on" cx="-7" cy="45" r="1.7"/><circle class="f-on" cx="7" cy="45" r="1.7"/><circle class="f-on" cx="-7" cy="55" r="1.7"/><circle class="f-on" cx="7" cy="55" r="1.7"/>
${FACE}
<path class="ln f-paper" d="M-15,-19 C-27,-20 -29,-38 -17,-40 C-15,-53 1,-55 5,-46 C13,-55 30,-47 23,-36 C31,-31 27,-19 15,-19 Z"/>
<path class="ln" d="M-6,-20 C-7,-28 -5,-33 -2,-36 M6,-20 C7,-27 6,-31 4,-34"/>
<path class="ln f-paper" d="M-15,-9 L-15,-20 L15,-20 L15,-9 Z"/>`,
  /** A cook, the agent on a card: tan jacket, a short hat. */
  cook: `${body("f-cook")}
${FACE}
<path class="ln f-paper" d="M-15,-14 C-25,-16 -25,-32 -14,-32 C-11,-42 9,-42 12,-32 C24,-33 25,-16 15,-14 Z"/>
<path class="ln f-paper" d="M-15,-9 L-15,-17 L15,-17 L15,-9 Z"/>`,
  /** A sealed session: a terminal window with a padlock on it. */
  session: `<rect class="ln f-paper" x="-40" y="-30" width="80" height="64" rx="6"/>
<path class="ln f-shade" d="M-40,-17 L-40,-24 Q-40,-30 -34,-30 L34,-30 Q40,-30 40,-24 L40,-17 Z"/>
<circle class="f-ink" cx="-32" cy="-23.5" r="1.8"/><circle class="f-ink" cx="-26" cy="-23.5" r="1.8"/><circle class="f-ink" cx="-20" cy="-23.5" r="1.8"/>
<path class="ln" d="M-30,-6 L-22,0 L-30,6"/><path class="ln" d="M-16,8 L-4,8"/>
<path class="ln" d="M13,30 L13,22 C13,9 33,9 33,22 L33,30"/>
<rect class="ln f-metal" x="6" y="28" width="34" height="28" rx="4"/>
<circle class="f-ink" cx="23" cy="39" r="3.2"/><path class="ln" d="M23,41 L23,48"/>`,
  /** An audit: a magnifier over a page. */
  audit: `<path class="ln f-paper" d="M-32,-40 L10,-40 L24,-26 L24,44 L-32,44 Z"/>
<path class="ln" d="M10,-40 L10,-26 L24,-26"/>
<path class="ln soft" d="M-22,-22 L2,-22 M-22,-10 L14,-10 M-22,2 L-2,2"/>
<path class="ln" style="stroke-width:7px" d="M20,38 L38,58"/>
<circle class="ln f-paper" cx="6" cy="24" r="20"/>
<circle class="f-layer2" style="opacity:.55" cx="6" cy="24" r="15"/>`,
  /** A screen showing health: a pulse line and one red fault. */
  screen: `<path class="ln f-shade" d="M-34,-32 L-30,-42 L-6,-42 L-2,-32"/>
<rect class="ln f-paper" x="-42" y="-32" width="84" height="60" rx="6"/>
<path class="ln" d="M-32,-2 L-18,-2 L-12,-14 L-4,12 L2,-2 L12,-2"/>
<circle class="f-fault" cx="27" cy="-2" r="7"/>
<path class="ln" d="M-10,28 L-14,46 M10,28 L14,46"/><path class="ln" d="M-26,48 L26,48"/>`,
  /** The board: a sheet with three columns and cards in them. */
  board: `<rect class="ln f-paper" x="-42" y="-34" width="84" height="66" rx="5"/>
<path class="ln soft" d="M-14,-26 L-14,26 M14,-26 L14,26"/>
<rect class="ln f-chef" x="-37" y="-24" width="19" height="11" rx="2"/><rect class="ln f-cook" x="-37" y="-8" width="19" height="11" rx="2"/>
<rect class="ln f-coord" x="-9" y="-24" width="19" height="11" rx="2"/>
<rect class="ln f-check" x="19" y="-24" width="19" height="11" rx="2"/><rect class="ln f-check" x="19" y="-8" width="19" height="11" rx="2"/><rect class="ln f-check" x="19" y="8" width="19" height="11" rx="2"/>
<path class="ln" d="M-10,32 L-16,48 M10,32 L16,48"/>`,
  /** Your Mac: a laptop showing a no-entry sign, because it refuses the save. */
  mac: `<path class="ln f-paper" d="M-34,-32 L34,-32 Q38,-32 38,-28 L38,22 L-38,22 L-38,-28 Q-38,-32 -34,-32 Z"/>
<path class="ln f-shade" d="M-42,22 L42,22 L44,31 Q44,34 41,34 L-41,34 Q-44,34 -44,31 Z"/>
<circle class="f-fault" cx="0" cy="-5" r="15"/>
<path class="on-ln" style="stroke:var(--art-paper);stroke-width:4px" d="M-8,-5 L8,-5"/>`,
} as const;

export type Look = keyof typeof LOOKS;
export const isLook = (s: unknown): s is Look => typeof s === "string" && s in LOOKS;
