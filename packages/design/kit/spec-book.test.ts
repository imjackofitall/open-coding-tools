// Run: bun test ./packages/design/kit/spec-book.test.ts
// The specifications preview is one file. Its sidebar marks the page being read, whichever way the
// reader got there: a sidebar link, a link inside a page, or the browser's Back button. A page
// opened with no `#` in its address once threw before the marker was wired, so it never moved.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const book = pathToFileURL(path.resolve(import.meta.dirname, "../../../specifications/index.html")).href;

test("DESIGN-4 the sidebar follows the page being read", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(book);
    // A click returns before the browser runs hashchange, so wait for the marker to land.
    const marked = async (href: string) => {
      await page.waitForFunction((h) => document.querySelector(".side a[aria-current]")?.getAttribute("href") === h, href, { timeout: 2000 }).catch(() => {});
      return page.locator(".side a[aria-current]").getAttribute("href");
    };

    await page.click('.side a[href="#spec-lifecycle"]');
    assert.equal(await marked("#spec-lifecycle"), "#spec-lifecycle");
    await page.click('.side a[href="#spec-chiperus-milestones"]');
    assert.equal(await marked("#spec-chiperus-milestones"), "#spec-chiperus-milestones");
    await page.click('#spec-chiperus-milestones a[href^="#spec-lifecycle-"]');
    assert.equal(await marked("#spec-lifecycle"), "#spec-lifecycle");
    await page.goBack();
    assert.equal(await marked("#spec-chiperus-milestones"), "#spec-chiperus-milestones");

    // Skills sub-view: open, filter, jump skill to skill, Back/Forward, and deliberate Back to Sections.
    await page.click('.side [data-open-view="skills"]');
    assert.equal(await page.evaluate(() => document.querySelector('.side [data-view="skills"]')?.hasAttribute("hidden")), false);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.side [data-view="skills"] input[type="search"]')), true);
    await page.fill('.side [data-view="skills"] input[type="search"]', "fast-checks");
    assert.equal(await page.textContent('.side [data-view="skills"] .count'), "1 skill matches");
    await page.click('.side a[href="#spec-skills-fast-checks"]');
    assert.equal(await marked("#spec-skills-fast-checks"), "#spec-skills-fast-checks");
    assert.equal(await page.getAttribute('.side [data-open-view="skills"]', "aria-current"), "true");
    assert.equal(await page.evaluate(() => document.querySelector('.side [data-view="skills"]')?.hasAttribute("hidden")), false);

    // Clear filter with Escape, then navigate via an in-page link and Back/Forward.
    await page.focus('.side [data-view="skills"] input[type="search"]');
    await page.keyboard.press("Escape");
    assert.equal(await page.inputValue('.side [data-view="skills"] input[type="search"]'), "");
    await page.click('.side a[href="#spec-skills-delete-comment"]');
    assert.equal(await marked("#spec-skills-delete-comment"), "#spec-skills-delete-comment");
    await page.goBack();
    assert.equal(await marked("#spec-skills-fast-checks"), "#spec-skills-fast-checks");
    await page.goForward();
    assert.equal(await marked("#spec-skills-delete-comment"), "#spec-skills-delete-comment");

    // Raw SKILL.md toggle shows visible SynthWave '84 code block on Sketchbook paper.
    await page.click('#spec-skills-delete-comment button[data-skill-view="raw"]');
    const rawState = await page.evaluate(() => {
      const raw = document.querySelector("#spec-skills-delete-comment .skill-raw") as HTMLElement;
      const rendered = document.querySelector("#spec-skills-delete-comment .skill-rendered") as HTMLElement;
      const s = getComputedStyle(raw);
      return { rawHidden: raw.hidden, renderedHidden: rendered.hidden, bg: s.backgroundColor, color: s.color };
    });
    assert.deepEqual(rawState, { rawHidden: false, renderedHidden: true, bg: "rgb(38, 35, 53)", color: "rgb(255, 255, 255)" });
    await page.click('#spec-skills-delete-comment button[data-skill-view="rendered"]');

    // Deliberate Back stays in Sections even when the hash jumps to another skill via an in-page breadcrumb link.
    await page.click('.side [data-back-sections]');
    assert.equal(await page.evaluate(() => document.querySelector('.side [data-view="sections"]')?.hasAttribute("hidden")), false);
    await page.click('#spec-skills-delete-comment .spec-breadcrumbs a[href="#spec-skills"]');
    assert.equal(await marked("#spec-skills"), "#spec-skills");
    assert.equal(await page.evaluate(() => document.querySelector('.side [data-view="sections"]')?.hasAttribute("hidden")), false);

    // Phone: Menu opens on the view holding the current page without focusing filter, sets main.inert, closes on pick.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click(".menu");
    const phoneOpen = await page.evaluate(() => ({
      skillsVisible: !document.querySelector('.side [data-view="skills"]')?.hasAttribute("hidden"),
      mainInert: document.querySelector("main")?.inert,
      filterFocused: document.activeElement === document.querySelector('.side [data-view="skills"] input[type="search"]'),
    }));
    assert.deepEqual(phoneOpen, { skillsVisible: true, mainInert: true, filterFocused: false });
    await page.click('.side a[href="#spec-skills-milestones"]');
    assert.equal(await marked("#spec-skills-milestones"), "#spec-skills-milestones");
    assert.equal(await page.evaluate(() => document.querySelector("main")?.inert), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
