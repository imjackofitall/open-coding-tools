// The OCT display on a throwaway kitchen, using real cards, trail rows and measure.ts output.
import { expect as baseExpect, test } from "@playwright/test";

const expect = baseExpect.configure({ timeout: 20_000 });

test("the health tab opens first with a verdict line, at least six numbers with arrows and what needs the chef on one screen", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Health");
  await expect(page.locator(".health-verdict")).toHaveText(/^open-coding-tools (is working|needs you)/);
  expect(await page.locator("[data-metric]").count()).toBeGreaterThanOrEqual(6);
  await expect(page.locator('[data-metric="chef_corrections"]')).toHaveAttribute("data-trend", "better");
  await expect(page.locator(".health-needs")).toBeInViewport({ ratio: 1 });
  // The executive chef's open items only, in progress first, each with its phase; the done one is left out.
  const doing = page.locator(".health-side");
  await expect(doing).toBeInViewport({ ratio: 1 });
  await expect(doing.locator("li")).toHaveText(["Doing Land the health tab Wave 2", "Next Brief the next wave Wave 2"]);
  await page.screenshot({ path: test.info().outputPath("health.png") });
});

test("start to finish compares median hours from the real measurement, not the number of landings", async ({ page }) => {
  await page.goto("/");
  const finish = page.getByRole("region", { name: "Start to finish per task" });
  const hours = finish.getByRole("listitem").filter({ hasText: "Ready to landed" });
  await expect(hours).toContainText("5 h");
  await expect(hours).toContainText("wave 1: 12 h");
  await expect(hours).toContainText("better");
  await expect(finish).toContainText("2 cards landed in wave 2");
});

test("specific asks are visible next to the verdict and before the metrics", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await page.goto("/");
  const ask = page.getByRole("listitem").filter({ hasText: "Review checks that failed after the cook’s pass" });
  await expect(ask).toBeInViewport({ ratio: 1 });
  expect((await ask.boundingBox())!.y).toBeLessThan((await page.getByRole("heading", { name: "Start to finish per task" }).boundingBox())!.y);
});

test("counts are in plain words and the commit range explains why it has no trend", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("1 check failed after the cook’s pass", { exact: true })).toBeVisible();
  await expect(page.getByText("50% of landed cards needed rework", { exact: true })).toBeVisible();
  await expect(page.getByText("No comparison: some commits can’t be attributed.", { exact: true })).toBeVisible();
});

test("Board expands the selected card's look evidence without leaving the card", async ({ page }) => {
  await page.goto("/#board/X-1");
  const card = page.getByRole("dialog", { name: "Task 1" });
  await expect(card.getByRole("heading", { name: "Verification" })).toBeVisible();
  await expect(card.getByText("0 of 1 checks finished")).toBeVisible();
  const evidence = card.getByText("work/faults.tsv", { exact: true });
  await expect(evidence).toBeHidden();
  await card.getByText("The same check", { exact: true }).click();
  await expect(evidence).toBeVisible();
  await expect(card.getByRole("button", { name: "On to Done" })).toBeDisabled();
  await expect(page).toHaveURL(/#board\/X-1$/);
});

test("the sidebar leads with Health, Board and Verify without dropping existing tabs", async ({ page }) => {
  await page.goto("/");
  const names = page.getByRole("navigation", { name: "Modules" }).locator(".name");
  await expect(names).toHaveText(["Health", "Board", "Verify", "Overview", "Trail", "Faults", "Git", "DORA", "Machine"]);
});

test("Health actions fit the paper on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const asks = page.locator(".health-needs li");
  await expect(asks.first()).toBeVisible();
  const right = await page.locator("main .sheet").evaluate((el) => el.getBoundingClientRect().right);
  for (const ask of await asks.all()) {
    const box = (await ask.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(right);
  }
});

test("Board shows the full Before and After comparison without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1600 });
  await page.goto("/#board");
  // The numbers are folded under Work in progress since the approved Board change (89a8f5e); open them first.
  const side = page.getByRole("complementary", { name: "Work in progress" });
  await side.getByText("Today’s numbers", { exact: true }).click();
  const table = side.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "After", exact: true }) });
  await expect(table).toBeVisible();
  const frame = (await side.boundingBox())!;
  const box = (await table.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
});

test("Tab reaches a collapsed Verify check and Enter opens its evidence", async ({ page }) => {
  await page.goto("/#verify");
  const first = page.getByRole("button", { name: /X-2.*The same check/ });
  const next = page.getByRole("button", { name: /X-1.*The same check/ });
  await expect(next).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("combobox", { name: "Card", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  for (const _ of [1, 2, 3]) await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(next).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("k");
  await expect(first).toHaveAttribute("aria-expanded", "true");
});
