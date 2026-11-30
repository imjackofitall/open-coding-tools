// Chipolata shows only the pose that's true (plan §11), one dog, and none where the README says no dog.
import assert from "node:assert/strict";
import test from "node:test";
import { Cells } from "../../src/show/cells.js";
import { DOG_H, drawPose } from "../../src/show/chipolata.js";
import { layout } from "../../src/show/screens.js";
import { runTo } from "./fixture.js";
import { feed, makeShow } from "./drive.js";

/** Which pose is drawn in the dog's corner, found by drawing each pose on the same paper and comparing. */
function poseOnScreen(show) {
  const L = layout(show.cells.w, show.cells.h, show.tier);
  const y = L.groundY - DOG_H;
  const names = ["sitting", "trotting-1", "trotting-2", "sniffing", "ears-flat", "tail-going", "asleep"];
  const hits = names.filter((name) => {
    const c = new Cells(show.cells.w, show.cells.h);
    c.clear(show.P.paper);
    drawPose(c, name, 2, y);
    for (let i = 0; i < c.cp.length; i++) {
      if (c.cp[i] === 32) continue;
      if (c.cp[i] !== show.cells.cp[i] || c.fg[i] !== show.cells.fg[i]) return false;
    }
    return true;
  });
  return hits.length === 1 ? hits[0] : hits.length ? hits.join("|") : null;
}

const ask = (id, text) => ({ type: "ask", id, n: 5, text, choices: [{ value: "r", label: "retry" }], default: "r", reply() {}, at: 99999 });

const STATES = [
  ["a command is running", () => runTo("build"), ["trotting-1", "trotting-2"]],
  ["waiting on a choice", () => runTo("sheet"), ["sitting"]],
  ["prep needs you", () => [...runTo("sheet").slice(0, -1), ask("fix", "Run the fix?")], ["sniffing"]],
  ["a step failed", () => runTo("failed"), ["ears-flat"]],
  ["everything landed", () => runTo("notes"), ["tail-going"]],
  ["nothing to do", () => runTo("plated"), ["asleep"]],
];

for (const [state, events, poses] of STATES) {
  test(`${state}: ${poses.join(" or ")}`, () => {
    const s = makeShow();
    feed(s, events());
    s.draw(3000);
    assert.ok(poses.includes(poseOnScreen(s)), `drew ${poseOnScreen(s)}`);
  });
}

test("two minutes with no key on a choice screen: asleep", () => {
  const s = makeShow();
  feed(s, runTo("sheet"));
  s.draw(125000);
  assert.equal(poseOnScreen(s), "asleep");
});

test("Calm holds trotting-1 still while a command runs", () => {
  const s = makeShow({ calm: true });
  feed(s, runTo("build"));
  for (let ms = 3000; ms < 4000; ms += 250) { s.draw(ms); assert.equal(poseOnScreen(s), "trotting-1"); }
});

test("no dog under 100x30, or in tiers D and E", () => {
  for (const [w, h, tier] of [[80, 24, "b"], [120, 29, "b"], [120, 36, "d"], [120, 36, "e"]]) {
    const s = makeShow({ w, h, tier });
    feed(s, runTo("build"));
    s.draw(3000);
    assert.equal(poseOnScreen(s), null, `${w}x${h} tier ${tier}`);
  }
});
