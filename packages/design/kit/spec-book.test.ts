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
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
