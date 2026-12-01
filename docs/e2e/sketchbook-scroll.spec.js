import { expect, test } from "@playwright/test";

// A long command in a Sketchbook code block scrolls sideways inside its drawn frame (DESIGN-1 in
// packages/design/README.md).

test("DESIGN-1 a long code block scrolled to its far right keeps its surface under the code", async ({ page }) => {
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goto("/jstack/orchestrator/?scheme=sketchbook&mode=light");
  const seen = await page.evaluate(async () => {
    const scroller = (pre) => [pre, ...pre.children].find((el) => getComputedStyle(el).overflowX !== "visible");
    const pre = [...document.querySelectorAll("pre.sk")].find((p) => { const s = scroller(p); return s && s.scrollWidth > s.clientWidth; });
    if (!pre) return null;
    const s = scroller(pre);
    s.scrollLeft = s.scrollWidth;
    await new Promise(requestAnimationFrame);
    // A pseudo-element has no box to measure, so a twin positioned as `.sk::after` is (absolute,
    // inset 0) stands in for where the surface is drawn.
    const twin = document.createElement("div");
    twin.style.cssText = "position:absolute;inset:0";
    pre.append(twin);
    const surface = twin.getBoundingClientRect();
    twin.remove();
    // The code a reader sees: the code's box clipped to the scroller's inside.
    const code = pre.querySelector("code").getBoundingClientRect(), box = s.getBoundingClientRect();
    const left = Math.max(code.left, box.left + s.clientLeft), right = Math.min(code.right, box.left + s.clientLeft + s.clientWidth);
    return { scrolled: s.scrollLeft, surface: [surface.left, surface.right], code: [left, right] };
  });
  expect(seen, "a code block on /jstack/orchestrator/ wider than its frame").not.toBeNull();
  expect(seen.scrolled).toBeGreaterThan(0);
  expect(seen.surface[0], JSON.stringify(seen)).toBeLessThanOrEqual(seen.code[0]);
  expect(seen.surface[1], JSON.stringify(seen)).toBeGreaterThanOrEqual(seen.code[1]);
});

// The orchestrator page has one long command; the adopting page's blocks give the short ones.
test("DESIGN-1 a long code block says it scrolls sideways and a short one does not", async ({ page }) => {
  await page.setViewportSize({ width: 1365, height: 900 });
  const blocks = [];
  for (const path of ["/jstack/orchestrator/", "/jstack/adopting/"]) {
    await page.goto(`${path}?scheme=sketchbook&mode=light`);
    blocks.push(...await page.evaluate((path) => [...document.querySelectorAll("main pre.sk")].map((pre) => {
      const code = pre.querySelector("code"), hint = pre.previousElementSibling;
      return { path, long: code.scrollWidth > code.clientWidth + 1, hint: Boolean(hint?.matches(".scroll-hint") && !hint.hidden) };
    }), path));
  }
  expect(blocks.some((b) => b.long) && blocks.some((b) => !b.long), JSON.stringify(blocks)).toBe(true);
  expect(blocks.filter((b) => b.long !== b.hint), JSON.stringify(blocks)).toEqual([]);
});
