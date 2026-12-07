import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const tool = new URL("./checklist.ts", import.meta.url).pathname;
const menus = [
  { id: "Cook", link: ".plans/menus/cook.md", items: ["lease", "seal"] },
  { id: "Delivery", link: ".plans/menus/delivery.md", items: ["lease"] },
];

function render(items: object[], item?: string): string {
  const result = spawnSync(process.execPath, [tool, "-", ...(item ? [item] : [])], {
    input: JSON.stringify({
      title: "Project implementation", owner: "Nothing needs you now.", items,
      menus: menus.map(menu => ({ ...menu, items: menu.items.filter(id => items.some(item => "id" in item && item.id === id)) })),
    }),
    encoding: "utf8", timeout: 5_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const seal = { id: "seal", title: "Retain the hand-in", state: "waiting", needs: [{ id: "lease", proof: "verified" }] };
const unrelated = { id: "display", title: "Preview the screen", state: "running" };

test("a shared card appears once and only installed evidence opens its dependant", () => {
  const lease = { id: "lease", title: "Bind the signed lease", state: "fixture", evidence: "Exact fixture SHA" };
  const waiting = render([lease, seal, unrelated]);
  assert.equal(waiting.match(/Bind the signed lease/g)?.length, 1);
  assert.match(waiting, /Bind the signed lease<br\/>Cook · Delivery · fixture verified/);
  assert.match(waiting, /Retain the hand-in<br\/>Cook · waiting/);
  assert.match(waiting, /Preview the screen<br\/>running/);

  const ready = render([{ ...lease, state: "verified", evidence: "Installed receipt" }, seal, unrelated]);
  assert.match(ready, /\*\*Next:\*\* Retain the hand-in/);
  assert.match(ready, /Preview the screen<br\/>running/);
  const detail = render([lease, seal, unrelated], "lease");
  assert.match(detail, /\[Cook\]\(\.plans\/menus\/cook\.md\).*\[Delivery\]\(\.plans\/menus\/delivery\.md\)/);
  assert.match(detail, /Exact fixture SHA/);
});

test("cycles and missing dependencies do not become ready", () => {
  const lease = { id: "lease", title: "Bind the signed lease", state: "waiting", needs: [{ id: "seal", proof: "fixture" }] };
  assert.match(render([lease, seal], "lease"), /Dependency cycle/);
  assert.match(render([seal], "seal"), /Missing dependency: lease/);
});

test("CHECKLIST-1 a card title and evidence are shown as text rather than embedded HTML", () => {
  const item = { id: "lease", title: "<em>Lease</em>", state: "verified", evidence: "[not a link](https://example.com)" };
  const detail = render([item], "lease");
  assert.match(detail, /&#60;em&#62;Lease&#60;\/em&#62;/);
  assert.match(detail, /&#91;not a link&#93;/);
  assert.doesNotMatch(detail, /<em>|\[not a link\]/);
});
