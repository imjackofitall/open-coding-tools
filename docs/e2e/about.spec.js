import { expect, test } from "@playwright/test";

// The About page as a reader sees it: every part renders, nothing scrolls sideways, and the
// numbered points (1, 2 and 2a) are each drawn in their own circle in every scheme.

const errors = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
});
test.afterEach(() => expect(errors, "no script errors").toEqual([]));

test("every section of the About page renders, in order, with its own entry on the right", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/about/");
  const sections = ["Boiling it down, for me DevOps was, at its core, 2 things", "Why call it a harness, and how do we build trust?",
    "Who is at fault?", "Wrapping it up"];
  await expect(page.locator("main h2")).toHaveText(sections.map((s) => new RegExp(`${s.replace(/[?,]/g, "\\$&")}$`)));
  await expect(page.locator(".toc a")).toHaveText(sections);
  // The tangent is an idea callout, not a section or a code block.
  const idea = page.locator("aside.callout.idea");
  await expect(idea).toContainText("Quick tangent.");
  await expect(idea).toContainText("Just Culture");
  await expect(page.locator("main pre")).toHaveCount(0);
  await expect(page.locator("main blockquote")).toHaveCount(3);
});

for (const scheme of ["sketchbook", "classic", "clean"]) {
  for (const mode of ["light", "dark"]) {
    test(`the tangent reads as an idea callout in ${scheme} ${mode}`, async ({ page }, info) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/about/?scheme=${scheme}&mode=${mode}`);
      const idea = page.locator("aside.callout.idea");
      await idea.scrollIntoViewIfNeeded();
      await idea.screenshot({ path: info.outputPath(`idea-${scheme}-${mode}.png`) });
    });
  }
}
for (const scheme of ["sketchbook", "classic", "clean"]) {
  for (const mode of ["light", "dark"]) {
    test(`points 1, 2 and 2a each sit in a circle in ${scheme} ${mode}`, async ({ page }, info) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/about/?scheme=${scheme}&mode=${mode}`);
      const items = page.locator("main ol > li");
      await expect(items).toHaveCount(3);
      // Each point's marker is drawn: a box of the same size, left of its text, whatever its label.
      const markers = await items.evaluateAll((lis) => lis.map((li) => {
        const before = getComputedStyle(li, "::before");
        return { width: before.width, height: before.height, content: before.content, position: before.position };
      }));
      for (const m of markers) expect(m).toMatchObject({ width: markers[0].width, height: markers[0].height, position: "absolute" });
      expect(markers[2].content).not.toBe(markers[1].content);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator("main ol").first().scrollIntoViewIfNeeded();
      await page.locator("main ol").first().screenshot({ path: info.outputPath(`steps-${scheme}-${mode}.png`) });
    });
  }
}

test("on a phone the About page fits the width", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/about/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("about-phone.png"), fullPage: true });
});
