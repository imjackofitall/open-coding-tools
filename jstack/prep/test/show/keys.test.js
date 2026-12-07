// Keys: a misread key answers a question wrongly, or swallows Ctrl-C.
import assert from "node:assert/strict";
import test from "node:test";
import { parseKeys } from "../../src/show/index.js";
import { runTo } from "./fixture.js";
import { feed, makeShow } from "./drive.js";

test("raw input splits into keys, the kitty protocol included", () => {
  assert.deepEqual(parseKeys("q\r\x1b[A\x03").keys, ["q", "enter", "up", "ctrl-c"]);
  assert.deepEqual(parseKeys("\x1b[27u\x1b[99;5u\x1b[13u").keys, ["esc", "ctrl-c", "enter"]);
  assert.deepEqual(parseKeys("\x1b[I\x1b[O").keys, ["focus-in", "focus-out"]);
  assert.equal(parseKeys("\x1b[?997;2n").paper, "day");
  const lone = parseKeys("\x1b");
  assert.deepEqual([lone.keys, lone.rest], [[], "\x1b"], "a lone Esc waits for more bytes");
  assert.deepEqual(parseKeys("é🐕").keys, ["é", "🐕"]);
});

const asked = (choices, extra = {}) => {
  let got;
  const s = makeShow();
  feed(s, runTo("sheet").slice(0, -1));
  s.event({ type: "ask", id: "q", n: 9, text: "?", choices, default: choices?.[0]?.value ?? 3333, reply: (v) => { got = v; }, at: 9999, ...extra }, 1000);
  s.draw(1000);
  const press = (k) => { const a = s.key(k, 1100); if (a?.do === "reply") a.reply(a.value); };
  return { press, got: () => got, s };
};

test("asks: Enter takes the highlighted choice, digits and hotkeys pick, arrows move", () => {
  const yesNo = [{ value: false, label: "no" }, { value: true, label: "yes" }];
  let a = asked(yesNo); a.press("enter"); assert.equal(a.got(), false);
  a = asked(yesNo); a.press("down"); a.press("enter"); assert.equal(a.got(), true);
  a = asked(yesNo); a.press("2"); assert.equal(a.got(), true);
  a = asked(yesNo); a.press("y"); assert.equal(a.got(), true);
  a = asked(yesNo); a.press("a"); assert.equal(a.got(), undefined, "a key no choice has opens About instead");
});

test("asks with no choices: typed text, Enter on nothing takes the default, numbers stay numbers", () => {
  let a = asked(undefined); a.press("enter"); assert.equal(a.got(), 3333);
  a = asked(undefined); for (const k of "3334") a.press(k); a.press("enter"); assert.equal(a.got(), 3334);
  a = asked(undefined, { default: "Ben" }); for (const k of "Bez") a.press(k); a.press("backspace"); a.press("n"); a.press("enter"); assert.equal(a.got(), "Ben");
});

test("q while a command runs asks once; the second q stops it", () => {
  const s = makeShow();
  feed(s, runTo("build"));
  s.draw(2000);
  assert.equal(s.key("q", 2000), null);
  assert.deepEqual(s.key("q", 2100), { do: "interrupt" });
});
