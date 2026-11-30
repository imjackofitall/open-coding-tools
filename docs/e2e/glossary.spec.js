import { expect, test } from "@playwright/test";
import { contrast, paint, rgb } from "./colour.js";

// The glossary as a reader uses it: every term listed on the right, the one being read highlighted
// as the page scrolls, search and source filters that agree with the list, and a link that keeps
// the filter. Screenshots go to test-results/ for a person to look at.

const errors = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
});
test.afterEach(() => expect(errors, "no script errors").toEqual([]));

const desktop = { width: 1440, height: 900 };

test("every term is listed on the right, in the page's order", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  const terms = page.locator(".glossary-terms .term");
  const entries = page.locator(".toc .toc-term a");
  await expect(entries).toHaveCount(await terms.count());
  expect(await terms.count()).toBeGreaterThan(50);
  const termIds = await terms.evaluateAll((els) => els.map((e) => `#${e.id}`));
  const hrefs = await entries.evaluateAll((els) => els.map((a) => a.getAttribute("href")));
  expect(hrefs).toEqual(termIds);
});

test("the highlight follows the term being read, and the list keeps it in view", async ({ page }, info) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  const here = page.locator(".toc a.here");
  await expect(here).toHaveCount(1);
  const first = await here.textContent();

  // The list keeps the highlighted entry in its middle, unless the list is already at its top or bottom.
  const placement = () => page.evaluate(() => {
    const toc = document.querySelector(".toc"), box = toc.getBoundingClientRect();
    const at = document.querySelector(".toc a.here").getBoundingClientRect();
    return {
      visible: at.top >= box.top && at.bottom <= box.bottom,
      offCentre: Math.abs(at.top + at.height / 2 - (box.top + box.height / 2)),
      height: at.height,
      atTop: toc.scrollTop <= 0,
      atBottom: toc.scrollTop >= toc.scrollHeight - toc.clientHeight - 1,
    };
  });
  expect(await placement()).toMatchObject({ visible: true, atTop: true });
  for (const name of ["Executive chef", "Kitchen display", "Pele", "Sous chef", "worker.md"]) {
    const id = await page.locator(".term", { has: page.locator(".term-name", { hasText: new RegExp(`^${name.replace(/[.+]/g, "\\$&")} `) }) }).getAttribute("id");
    await page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: "start" }), id);
    await expect(here).toHaveAttribute("href", `#${id}`);
    const p = await placement();
    expect(p.visible, `${name} visible in the list`).toBe(true);
    expect(p.offCentre <= p.height || p.atTop || p.atBottom, `${name} centred, or the list is at an end: ${JSON.stringify(p)}`).toBe(true);
    if (name === "Kitchen display" || name === "Pele") expect(p.offCentre, `${name} is mid-list, so it sits in the middle`).toBeLessThanOrEqual(p.height);
    if (name === "worker.md") expect(p.atBottom, "the last term leaves the list at its bottom").toBe(true);
  }
  expect(await here.textContent()).not.toBe(first);
  await page.screenshot({ path: info.outputPath("scrolled.png") });
});

test("at the end of the page the last terms still get the highlight", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const last = await page.locator(".glossary-terms .term").last().getAttribute("id");
  await expect(page.locator(".toc a.here")).toHaveAttribute("href", `#${last}`);
  // A term near the end, picked from the list, is the one highlighted, though it cannot reach the top.
  const entry = page.locator(".toc .toc-term a", { hasText: /^TLA\+$/ });
  await entry.click();
  await expect(page.locator(".toc a.here")).toHaveAttribute("href", await entry.getAttribute("href"));
});

test("clicking a term on the right lands it below the header, highlighted", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  const entry = page.locator(".toc .toc-term a", { hasText: /^Pele$/ });
  await entry.click();
  const id = (await entry.getAttribute("href")).slice(1);
  await expect(page.locator(".toc a.here")).toHaveAttribute("href", `#${id}`);
  const { top, header } = await page.evaluate((id) => ({
    top: document.getElementById(id).getBoundingClientRect().top,
    header: document.querySelector(".top").getBoundingClientRect().bottom,
  }), id);
  expect(top, "the term's top is not under the sticky header").toBeGreaterThanOrEqual(header - 1);
});

test("search matches terms, synonyms and kitchen words, and the list on the right agrees", async ({ page }, info) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  const total = await page.locator(".glossary-terms .term").count();
  const search = page.getByRole("searchbox");

  await search.fill("dashboard");                       // a synonym
  await expect(page.locator(".term:not([hidden]) .term-name").first()).toContainText("Kitchen display");
  await search.fill("expo");                            // a kitchen word
  await expect(page.locator(".term:not([hidden]) .term-name", { hasText: "Verification lane" })).toBeVisible();
  await search.fill("zzzz-no-such-term");
  await expect(page.locator(".glossary-count")).toHaveText(`0 of ${total} terms`);
  await expect(page.locator(".toc .toc-term:not([hidden])")).toHaveCount(0);

  await search.fill("chef");
  const shown = await page.locator(".term:not([hidden])").count();
  await expect(page.locator(".glossary-count")).toHaveText(`${shown} of ${total} terms`);
  await expect(page.locator(".toc .toc-term:not([hidden])")).toHaveCount(shown);
  await expect(page).toHaveURL(/\?q=chef/);
  await page.screenshot({ path: info.outputPath("search-chef.png") });

  await search.fill("");
  await expect(page.locator(".toc .toc-term:not([hidden])")).toHaveCount(total);
});

test("source filters hide terms and their entries, and a link keeps the filter", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/");
  await page.getByRole("checkbox", { name: "pstack" }).uncheck();
  await expect(page.locator('.term[data-source="pstack"]:not([hidden])')).toHaveCount(0);
  const ids = await page.locator('.term[data-source="pstack"]').evaluateAll((els) => els.map((e) => e.id));
  for (const id of ids) await expect(page.locator(`.toc a[href="#${id}"]`)).toBeHidden();
  await expect(page).toHaveURL(/source=jstack/);

  await page.reload();
  await expect(page.getByRole("checkbox", { name: "pstack" })).not.toBeChecked();
  await expect(page.locator('.term[data-source="pstack"]:not([hidden])')).toHaveCount(0);
});

for (const scheme of ["sketchbook", "classic", "clean"]) {
  for (const mode of ["light", "dark"]) {
    test(`reads well in ${scheme} ${mode}: no sideways scroll, highlight visible`, async ({ page }, info) => {
      await page.setViewportSize(desktop);
      await page.goto(`/glossary/?scheme=${scheme}&mode=${mode}`);
      const id = await page.evaluate(() => { const t = document.querySelectorAll(".term")[20]; t.scrollIntoView({ block: "start" }); return t.id; });
      await expect(page.locator(".toc a.here")).toHaveAttribute("href", `#${id}`);
      await expect(page.locator(".toc a.here")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`${scheme}-${mode}.png`) });
    });
  }
}

test("on a phone the glossary fits the width and search still works", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/glossary/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("searchbox").fill("station");
  await expect(page.locator(".term:not([hidden])").first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("phone.png"), fullPage: false });
});

test("on an iPad in portrait, where the list on the right is hidden, the A to Z row jumps to terms", async ({ page }, info) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await page.goto("/glossary/");
  await expect(page.locator(".toc")).toBeHidden();
  const letters = page.locator(".glossary-letters a:not([hidden])");
  expect(await letters.count()).toBeGreaterThan(10);
  await page.locator('.glossary-letters a[data-letter="S"]').click();
  const id = (await page.locator('.glossary-letters a[data-letter="S"]').getAttribute("href")).slice(1);
  const { top, header } = await page.evaluate((id) => ({
    top: document.getElementById(id).getBoundingClientRect().top,
    header: document.querySelector(".top").getBoundingClientRect().bottom,
  }), id);
  expect(top).toBeGreaterThanOrEqual(header - 1);
  expect(top).toBeLessThan(300);
  // Filtering drops letters that have no term left.
  await page.getByRole("searchbox").fill("chef");
  const shownLetters = await letters.evaluateAll((els) => els.map((a) => a.dataset.letter));
  const termLetters = await page.locator(".term:not([hidden])").evaluateAll((els) => [...new Set(els.map((t) => t.dataset.letter))]);
  expect(shownLetters).toEqual(termLetters);
  await page.screenshot({ path: info.outputPath("ipad.png") });
});

test("on Sketchbook's dark paper, a picked source, its tick and the highlighted term stay readable on their pastel fill", async ({ page }, info) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/?scheme=sketchbook&mode=dark");
  const badges = { "picked source": page.locator(".glossary-filter .pill:has(input:checked)").first(), "highlighted term": page.locator(".toc a.here") };
  // Readable is WCAG AA, 4.5:1. Light ink carried over from the dark page onto a pastel fill fails it.
  const problems = [];
  for (const [name, badge] of Object.entries(badges)) {
    const { ink, fill } = await badge.evaluate(paint);
    if (!fill) problems.push(`the ${name} has no fill`);
    else if (contrast(ink, fill) < 4.5) problems.push(`the ${name} contrast ${contrast(ink, fill).toFixed(2)} (${ink} on ${fill})`);
  }
  // The tick is a graphic, not text: WCAG's 3:1 for non-text contrast.
  const { fill: pastel } = await badges["picked source"].evaluate(paint);
  const { fill: tick } = await badges["picked source"].getByRole("checkbox").evaluate(paint);
  if (contrast(tick, pastel) < 3) problems.push(`the picked source's tick contrast ${contrast(tick, pastel).toFixed(2)} (${tick} on ${pastel})`);
  expect(problems, problems.join("\n")).toEqual([]);
  // Close up, with a margin for the drawn edges: the filter bar, and the highlighted term.
  for (const [name, badge] of [["filter", page.locator(".glossary-filter")], ["highlight", badges["highlighted term"]]]) {
    await badge.scrollIntoViewIfNeeded();
    const b = await badge.boundingBox();
    await page.screenshot({ path: info.outputPath(`sketchbook-dark-${name}.png`),
      clip: { x: Math.max(0, b.x - 12), y: Math.max(0, b.y - 12), width: b.width + 24, height: b.height + 24 } });
  }
});

test("on Sketchbook's dark paper the search box stays dark", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/glossary/?scheme=sketchbook&mode=dark");
  // What the reader sees behind the search text: the nearest filled box around the search field.
  const fill = await page.getByRole("searchbox").evaluate((el) => {
    for (; el; el = el.parentElement) {
      const bg = getComputedStyle(el).backgroundColor;
      if (!/rgba\(.*, 0\)$/.test(bg)) return bg;
    }
  });
  // A shade of the dark paper: every channel well below a white wash.
  expect(Math.max(...rgb(fill)), fill).toBeLessThan(110);
});
