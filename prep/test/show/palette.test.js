// Tiers C and D: if two roles snap to one colour, text vanishes into its ground.
import assert from "node:assert/strict";
import test from "node:test";
import { Cells } from "../../src/show/cells.js";
import { detectTier, palette, to16, to256 } from "../../src/show/palette.js";
import { Writer } from "../../src/show/writer.js";

const ROLES = ["paper", "paperShade", "paperDeep", "gridDot", "ink", "inkSoft", "inkQuiet", "inkFaint"];
const PASTELS = ["rose", "apricot", "lemon", "mint", "sky", "lilac", "sand"];

for (const paper of ["day", "night"]) {
  test(`256 colours, ${paper} paper: no two roles share an index`, () => {
    const P = palette(paper);
    const seen = new Map();
    for (const r of [...ROLES, ...PASTELS]) {
      const i = to256(P[r]);
      assert.ok(!seen.has(i), `${r} and ${seen.get(i)} both snap to ${i}`);
      seen.set(i, r);
    }
  });

  test(`16 colours, ${paper} paper: pastels keep a colour, and ink on them turns black`, () => {
    const P = palette(paper);
    for (const p of PASTELS) {
      assert.notEqual(to16(P[p]), -1, `${p} keeps a colour as a ground`);
      const c = new Cells(1, 1);
      c.clear(P[p], P.onPastel);
      c.put(0, 0, 65, P.onPastel, P[p]);
      assert.match(new Writer("d").frame(c), /\x1b\[0;30;(4\d|10\d)m/, p);
    }
  });
}

test("the hand-picked 256 entries hold", () => {
  const P = palette("night");
  assert.deepEqual([to256(P.lemon), to256(P.apricot), to256(P.mint), to256(P.sky), to256(P.paper)], [229, 223, 151, 153, 235]);
});

test("tiers come from NO_COLOR and colour depth, a forced tier first", () => {
  assert.equal(detectTier({ NO_COLOR: "1", COLORTERM: "truecolor" }), "e");
  assert.equal(detectTier({ COLORTERM: "truecolor" }), "b");
  assert.equal(detectTier({ TERM: "xterm-256color" }), "c");
  assert.equal(detectTier({ TERM: "xterm" }), "d");
  assert.equal(detectTier({ NO_COLOR: "1" }, "b"), "b");
});
