import { expect, test } from "@playwright/test";
import { contrast, paint } from "./colour.js";

// The About page as a reader sees it: every section is listed on the right, the tangent is its own
// aside, nothing scrolls sideways, and the numbered points (1, 2 and 2a) are each drawn in a
// readable circle in every scheme.

const errors = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
});
test.afterEach(() => expect(errors, "no script errors").toEqual([]));

test("the list on the right links to every section of the About page, in order", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/about/");
  const sections = await page.locator("main h2").evaluateAll((hs) => hs.map((h) => `#${h.id}`));
  const entries = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
  expect(sections.length).toBeGreaterThan(1);
  expect(await entries.evaluateAll((as) => as.map((a) => a.getAttribute("href")))).toEqual(sections);
});

test("the tangent is an aside a screen reader can name, with its Markdown rendered", async ({ page }) => {
  await page.goto("/about/");
  // Markdown left unrendered (or indented into a code block) would have no bold lead-in.
  await expect(page.getByRole("complementary", { name: "Quick tangent" }).locator("strong").first()).toHaveText("Quick tangent.");
});

test("the sidebar lists About me between Start here and Glossary", async ({ page }) => {
  await page.goto("/about/");
  const links = await page.getByRole("navigation", { name: "Sections" }).getByRole("link").allTextContents();
  expect(links.slice(0, 3).map((s) => s.trim())).toEqual(["Start here", "About me, and why", "Glossary"]);
});

for (const scheme of ["sketchbook", "classic", "clean"]) {
  for (const mode of ["light", "dark"]) {
    test(`points 1, 2 and 2a each sit in a readable circle in ${scheme} ${mode}`, async ({ page }, info) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/about/?scheme=${scheme}&mode=${mode}`);
      const items = page.locator("main ol > li");
      await expect(items).toHaveCount(3);
      const marks = [];
      for (let i = 0; i < 3; i++) marks.push(await items.nth(i).evaluate(paint, "::before"));
      // A circle: a filled shape as wide as it is tall, rounded by half, the same size for every point,
      // its number readable on its fill (WCAG AA, 4.5:1), and the sub-point labelled apart from its parent.
      const problems = [];
      marks.forEach((m, i) => {
        if (!m.fill) problems.push(`point ${i + 1} has no filled marker`);
        else {
          if (m.width !== m.height || !(m.radius.endsWith("%") && parseFloat(m.radius) >= 45)) problems.push(`point ${i + 1} is not round: ${m.width} × ${m.height}, ${m.radius}`);
          if (m.width !== marks[0].width) problems.push(`point ${i + 1} is ${m.width} wide, point 1 is ${marks[0].width}`);
          if (contrast(m.ink, m.fill) < 4.5) problems.push(`point ${i + 1}'s number contrast ${contrast(m.ink, m.fill).toFixed(2)} (${m.ink} on ${m.fill})`);
        }
      });
      if (marks[2].label === marks[1].label) problems.push("the sub-point has the same label as its parent");
      expect(problems, problems.join("\n")).toEqual([]);
      // With a margin, so a drawn edge that sits a little outside the list is in the picture.
      await page.locator("main ol").first().scrollIntoViewIfNeeded();
      const b = await page.locator("main ol").first().boundingBox();
      await page.screenshot({ path: info.outputPath(`steps-${scheme}-${mode}.png`),
        clip: { x: Math.max(0, b.x - 12), y: b.y - 12, width: b.width + 24, height: b.height + 24 } });
    });

    test(`the About page fits the width in ${scheme} ${mode}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/about/?scheme=${scheme}&mode=${mode}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}

test("on a phone the About page fits the width", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/about/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("about-phone.png"), fullPage: true });
});
