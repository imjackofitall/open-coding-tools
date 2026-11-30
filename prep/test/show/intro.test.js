// Phase 3: any key at any frame of the intro reaches the first screen within 150 ms; Esc goes at once.
import assert from "node:assert/strict";
import test from "node:test";
import { CUTS, pickCut } from "../../src/show/intro.js";
import { runTo } from "./fixture.js";
import { feed, makeShow } from "./drive.js";

for (const cut of ["full", "short", "calm"]) {
  test(`${cut} cut: a key at any frame reaches the first screen within 150 ms`, () => {
    for (let at = 0; at < CUTS[cut].end; at += 1000 / 30) {
      for (const key of ["x", "esc"]) {
        const s = makeShow({ cut, calm: cut === "calm" });
        feed(s, runTo("sheet"));
        s.draw(at);
        s.key(key, at);
        const by = key === "esc" ? at : at + 150;
        assert.equal(s.draw(by), "sheet", `${key} at ${Math.round(at)} ms still shows the intro at ${Math.round(by)} ms`);
      }
    }
  });
}

test("the cut: over SSH none, Calm the pencil draw, a new jstack version the full cut, else the short one", () => {
  assert.equal(pickCut({ ssh: true, firstForVersion: true }), "none");
  assert.equal(pickCut({ calm: true, firstForVersion: true }), "calm");
  assert.equal(pickCut({ firstForVersion: true }), "full");
  assert.equal(pickCut({ firstForVersion: false }), "short");
  assert.equal(pickCut({ flag: "full", calm: true }), "calm");
  assert.equal(pickCut({ flag: "none" }), "none");
});
