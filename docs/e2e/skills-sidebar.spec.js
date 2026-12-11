import fs from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { desktop, phone } from "./pages.js";

const AXE_SOURCE = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const routed = new WeakSet();

async function axeViolations(page) {
  if (!routed.has(page)) {
    routed.add(page);
    await page.route("**/__axe.js", (route) => route.fulfill({ contentType: "application/javascript", body: AXE_SOURCE }));
  }
  if ((await page.evaluate(() => typeof window.axe)) === "undefined") {
    await page.addScriptTag({ url: "/__axe.js" });
  }
  return page.evaluate((tags) =>
    window.axe.run(document, { runOnly: tags })
      .then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)),
    TAGS);
}

const LOOKS = ["sketchbook-light", "sketchbook-dark", "classic-dark"];

for (const look of LOOKS) {
  const [scheme, mode] = look.split("-");
  const q = `?scheme=${scheme}&mode=${mode}`;

  test(`desktop skills sidebar: drill-in, filter, Escape, navigation and axe (${look})`, async ({ page }) => {
    await page.setViewportSize(desktop);
    await page.goto(`/pstack/${q}`);

    // Non-skill page starts in Sections, with Skills as a single opener (59) and no inline skill links.
    await expect(page.locator('.side [data-view="sections"]')).toBeVisible();
    await expect(page.locator('.side [data-view="skills"]')).toBeHidden();
    await expect(page.locator('.side [data-open-view="skills"] .badge')).toHaveText("59");
    await expect(page.locator('.side [data-view="sections"] a[href*="/pstack/skills/"]')).toHaveCount(0);
    expect(await axeViolations(page)).toEqual([]);

    // Opening Skills swaps to Skills view, focuses filter, shows groups and passes axe.
    await page.click('.side [data-open-view="skills"]');
    await expect(page.locator('.side [data-view="skills"]')).toBeVisible();
    const filter = page.locator('.side [data-view="skills"] input[type="search"]');
    await expect(filter).toBeFocused();
    await expect(page.locator('.side [data-view="skills"] .list h3')).toHaveText(["Router", "Principles", "One job each"]);
    await expect(page.locator('.side [data-view="skills"] .count')).toHaveText("59 skills");
    expect(await axeViolations(page)).toEqual([]);

    // Filtering, mark highlight, empty state, Clear filter and Escape.
    await filter.fill("tdd");
    await expect(page.locator('.side [data-view="skills"] .count')).toHaveText("1 skill matches");
    await expect(page.locator('.side [data-view="skills"] a[data-skill]:not([hidden]) mark')).toHaveText("tdd");
    await expect(page.locator('.side [data-view="skills"] a.overview')).toBeHidden();

    await filter.fill("zzznomatch");
    await expect(page.locator('.side [data-view="skills"] .count')).toHaveText("No skill matches");
    await expect(page.locator('.side [data-view="skills"] .empty-state')).toBeVisible();
    await page.click('.side [data-view="skills"] .empty-state [data-clear-filter]');
    await expect(filter).toHaveValue("");
    await expect(page.locator('.side [data-view="skills"] .count')).toHaveText("59 skills");

    await filter.fill("prove");
    await page.keyboard.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(page.locator('.side [data-view="skills"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator('.side [data-view="sections"]')).toBeVisible();
    await expect(page.locator('.side [data-open-view="skills"]')).toBeFocused();

    // Skill page opens directly in Skills view and stays there across skill-to-skill navigation.
    await page.goto(`/pstack/skills/principle-prove-it-works/${q}`);
    await expect(page.locator('.side [data-view="skills"]')).toBeVisible();
    await expect(page.locator('.side [data-open-view="skills"]')).toHaveAttribute("aria-current", "true");
    await expect(page.locator('.side [data-view="skills"] a[aria-current="page"]')).toHaveAttribute("href", "/pstack/skills/principle-prove-it-works/");
    expect(await axeViolations(page)).toEqual([]);

    await page.click('.side [data-view="skills"] a[href="/pstack/skills/tdd/"]');
    await page.waitForURL("**/pstack/skills/tdd/");
    await expect(page.locator('.side [data-view="skills"]')).toBeVisible();
    await expect(page.locator('.side [data-view="skills"] a[aria-current="page"]')).toHaveAttribute("href", "/pstack/skills/tdd/");
  });

  test(`phone skills menu: right view, inert page, keyboard down, Escape and axe (${look})`, async ({ page }) => {
    await page.setViewportSize(phone);
    await page.goto(`/pstack/skills/principle-prove-it-works/${q}`);

    // Borderless hamburger button on the left.
    const menuStyle = await page.evaluate(() => {
      const m = document.querySelector(".menu");
      const s = getComputedStyle(m);
      return { bw: s.borderTopWidth, left: m.getBoundingClientRect().left };
    });
    expect(menuStyle.bw).toBe("0px");
    expect(menuStyle.left).toBeLessThan(28);

    // Opening menu on a skill page opens Skills view with main.inert and filter unfocused.
    await page.click(".menu");
    await expect(page.locator('.side [data-view="skills"]')).toBeVisible();
    const state = await page.evaluate(() => {
      const filter = document.querySelector('.side [data-view="skills"] input[type="search"]');
      const link = document.querySelector('.side [data-view="skills"] a[data-skill]');
      return {
        mainInert: document.querySelector("main").inert,
        filterFocused: document.activeElement === filter,
        inputFontPx: parseFloat(getComputedStyle(filter).fontSize),
        linkHeight: link.getBoundingClientRect().height,
      };
    });
    expect(state.mainInert).toBe(true);
    expect(state.filterFocused).toBe(false);
    expect(state.inputFontPx).toBeGreaterThanOrEqual(16);
    expect(state.linkHeight).toBeGreaterThanOrEqual(44);
    expect(await axeViolations(page)).toEqual([]);

    // Back to Sections passes axe too; Escape closes menu and clears inert.
    await page.click('.side [data-back-sections]');
    await expect(page.locator('.side [data-view="sections"]')).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(page.locator(".side")).toBeHidden();
    expect(await page.evaluate(() => document.querySelector("main").inert)).toBe(false);
    await expect(page.locator(".menu")).toBeFocused();

    // Opening menu on a non-skill page opens Sections.
    await page.goto(`/pstack/${q}`);
    await page.click(".menu");
    await expect(page.locator('.side [data-view="sections"]')).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("main").inert)).toBe(true);
  });
}
