// The OCT display on a throwaway kitchen, using real cards, trail rows and measure.ts output.
import { expect as baseExpect, test, type Page } from "@playwright/test";

const expect = baseExpect.configure({ timeout: 20_000 });

async function openHealth(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview");
  const region = page.getByRole("region", { name: "Health", exact: true });
  await region.locator("summary").filter({ hasText: /^open-coding-tools(?: is working|: \d+ items? needs? the executive chef)/ }).click();
  await expect(region.locator(".health-verdict")).toBeVisible();
}

test("Overview opens first and exposes the Health verdict, measures and executive chef’s work", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await openHealth(page);
  await expect(page.locator(".health-verdict")).toHaveText(/^open-coding-tools(?: is working|: \d+ items? needs? the executive chef)/);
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
  await openHealth(page);
  const finish = page.getByRole("region", { name: "Start to finish per task" });
  const hours = finish.getByRole("listitem").filter({ hasText: "Ready to landed" });
  await expect(hours).toContainText("5 h");
  await expect(hours).toContainText("wave 1: 12 h");
  await expect(hours).toContainText("better");
  await expect(finish).toContainText("2 cards landed in wave 2");
});

test("specific asks are visible next to the verdict and before the metrics", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await openHealth(page);
  const ask = page.getByRole("listitem").filter({ hasText: "Review checks that failed after the cook’s pass" });
  await expect(ask).toBeInViewport({ ratio: 1 });
  expect((await ask.boundingBox())!.y).toBeLessThan((await page.getByRole("heading", { name: "Start to finish per task" }).boundingBox())!.y);
});

test("counts are in plain words and the commit range explains why it has no trend", async ({ page }) => {
  await openHealth(page);
  await expect(page.getByText("1 check failed after the cook’s pass", { exact: true })).toBeVisible();
  await expect(page.getByText("50% of landed cards needed rework", { exact: true })).toBeVisible();
  await expect(page.getByText("No comparison: some commits can’t be attributed.", { exact: true })).toBeVisible();
});

test("Board opens the selected card's look evidence in place, from its named control", async ({ page }) => {
  await page.goto("/#board/X-1");
  const card = page.getByRole("dialog", { name: "Task 1" });
  await expect(card.getByRole("heading", { name: "Done when" })).toBeVisible();
  await expect(card.getByText("0 of 1 checks passed")).toBeVisible();
  const evidence = card.getByText(".plans/faults.tsv", { exact: true });
  await expect(evidence).toBeHidden();
  await card.getByRole("button", { name: "Show evidence" }).click();
  await expect(evidence).toBeVisible();
  await card.getByRole("button", { name: /Move to column/ }).click();
  await expect(card.getByRole("menuitemradio", { name: /^Done/ })).toBeDisabled();
  await expect(page).toHaveURL(/#board\/X-1$/);
});

test("BOARD-14 the open column picker is drawn above the card's scrolling details", async ({ page }) => {
  for (const width of [824, 390]) {
    await page.setViewportSize({ width, height: 884 });
    await page.goto("/#board/X-1");
    const card = page.getByRole("dialog", { name: "Task 1" });
    const column = card.getByRole("button", { name: /Move to column/ });
    await column.click();
    const menu = card.getByRole("menu", { name: "Move to column" });
    await expect(menu.getByRole("menuitemradio")).toHaveCount(5);
    const details = (await card.getByRole("region", { name: "X-1 details" }).boundingBox())!;
    const hits = await menu.evaluate((popup, details) => {
      const box = popup.getBoundingClientRect();
      const top = Math.max(box.top, details.y);
      const bottom = Math.min(box.bottom, details.y + details.height);
      const left = Math.max(box.left, details.x);
      const right = Math.min(box.right, details.x + details.width);
      if (bottom <= top || right <= left) return [];
      return [0.2, 0.5, 0.8].map((t) => popup.contains(document.elementFromPoint((left + right) / 2, top + (bottom - top) * t)));
    }, details);
    expect(hits, `at ${width}px, the overlapping menu receives pointer input instead of the card body`).toEqual([true, true, true]);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(column).toBeFocused();
  }
});

test("tile column choices receive pointer input on a short phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 576 });
  await page.goto("/#board");
  await page.getByRole("group", { name: "Kanban columns" }).getByRole("button", { name: /^Review/ }).click();
  const tile = page.locator('[data-id="X-1"]');
  const column = tile.getByRole("button", { name: /Move to column/ });
  await column.click();
  await expect(tile.getByRole("menuitemradio")).toHaveCount(5);
  const ideas = tile.getByRole("menuitemradio", { name: /^Ideas/ });
  await ideas.scrollIntoViewIfNeeded();
  expect(await ideas.evaluate((option) => {
    const { x, y, width, height } = option.getBoundingClientRect();
    return option.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await page.keyboard.press("Escape");
  await expect(column).toBeFocused();
});

test("R-PPUI-13 an opened card leads with its first prose paragraph, not its menu link", async ({ page }) => {
  await page.goto("/#board/X-1");
  const card = page.getByRole("dialog", { name: "Task 1" });
  await expect(card.locator(".board-brief")).toHaveText("Select a sound without changing its saved program ID.");
});

test("R-PPUI-13 an opened card shows the rest of its description without a click", async ({ page }) => {
  await page.goto("/#board/X-1");
  const description = page.getByRole("dialog", { name: "Task 1" }).getByRole("region", { name: "Description" });
  await expect(description.getByText("The host uses the existing choice order.")).toBeVisible();
});

test("a feature card's checks are in view on a phone, under its first paragraph", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#board/X-1");
  await expect(page.getByRole("dialog", { name: "Task 1" }).getByRole("heading", { name: "Done when" })).toBeInViewport();
});

test("a report's issue stays under its heading in the open description, however short", async ({ page }) => {
  await page.goto("/#board/X-3");
  const description = page.getByRole("dialog").getByRole("region", { name: "Description" });
  await expect(description).toContainText(/Issue\s*Saving drops the last note\.\s*Proposed fix\s*Restore the original settings\./);
});

test("a report's screenshot shows in the open description", async ({ page }) => {
  await page.goto("/#board/X-2");
  await expect(page.getByRole("dialog").getByRole("region", { name: "Description" }).getByRole("img", { name: "Report screenshot" })).toBeVisible();
});

test("the rail and phone drawer share configured shortcuts and old Health links open Overview", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 540 });
  await page.goto("/#health");
  await expect(page).toHaveURL(/#overview$/);
  const nav = page.getByRole("navigation", { name: "Modules" });
  const rows = nav.getByRole("link");
  await expect(rows.locator(".name")).toHaveText(["Overview", "Board", "Verify", "Trail", "Faults", "Git", "DORA", "Machine"]);
  await expect(rows.locator(".key")).toHaveText(["1", "2", "3", "5", "6", "7", "8", "9"]);
  expect((await nav.boundingBox())!.y + (await nav.boundingBox())!.height).toBeCloseTo(540, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  const opener = page.getByRole("button", { name: "Modules", exact: true });
  await expect(nav).toBeHidden();
  await opener.click();
  await expect(rows.locator(".key")).toHaveText(["1", "2", "3", "5", "6", "7", "8", "9"]);
  const search = nav.getByRole("searchbox", { name: "Search modules" });
  await expect(search).toBeFocused();
  await page.keyboard.press("2");
  await expect(search).toHaveValue("2");
  await expect(page).toHaveURL(/#overview$/);
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(nav).toBeHidden();
  await page.keyboard.press("4");
  await expect(page).toHaveURL(/#overview$/);
  await page.keyboard.press("5");
  await expect(page).toHaveURL(/#trail$/);
});

test("Health actions fit the paper on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHealth(page);
  const asks = page.locator(".health-needs li");
  await expect(asks.first()).toBeVisible();
  const right = await page.locator("main .sheet").evaluate((el) => el.getBoundingClientRect().right);
  for (const ask of await asks.all()) {
    const box = (await ask.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(right);
  }
});

test("Overview activity shows the full Before and After comparison without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1600 });
  await page.goto("/#overview");
  await page.getByText("Kitchen activity and modules", { exact: true }).click();
  const side = page.getByRole("region", { name: "Cook activity" });
  await side.getByText("Today’s numbers", { exact: true }).click();
  const table = side.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "After", exact: true }) });
  await expect(table).toBeVisible();
  const frame = (await side.boundingBox())!;
  const box = (await table.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
});

test("Verify distinguishes a reported pass from an independent verdict without asking for one", async ({ page }) => {
  await page.goto("/#verify/X-1");
  await expect(page.getByRole("heading", { name: "Open card verification" })).toBeVisible();
  const records = page.locator(".verify-open");
  await expect(records.getByText("The same check", { exact: true })).toBeVisible();
  await expect(records.getByText("No verdict recorded", { exact: true })).toBeVisible();
  await expect(records.getByText(/Reported pass by cook-1/)).toBeVisible();
  await expect(records.getByText(".plans/faults.tsv", { exact: true })).toBeVisible();
  await expect(records.getByRole("link", { name: "Open card X-1" })).toHaveAttribute("href", "#board/X-1");
  await expect(page.getByRole("button", { name: /^(Pass|Fail)(?: |$)/ })).toHaveCount(0);
});

test("phone Verify can filter by card without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/#verify");
  const card = page.getByRole("combobox", { name: "Card", exact: true });
  await expect(page.getByRole("heading", { name: "0 of 0 completed cards verified" })).toBeVisible();
  await expect(page.getByText("Open cards with check records (3)", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open card X-1" })).toBeHidden();
  await expect(card).toBeVisible();
  await card.selectOption("X-1");
  await expect(page).toHaveURL(/#verify\/X-1$/);
  await expect(page.getByRole("link", { name: "Open card X-1" })).toBeVisible();
  await expect(page.locator(".verify-open").getByText(/^Task 2:/)).toHaveCount(0);
  const pane = page.locator('main[data-module="verify"] .scroll-pane-body');
  expect(await pane.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false);
});

test("the Menu shows one title and copies its ID without leaving the modal", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(baseURL!).origin });
  await page.goto("/#board/MEX001");
  const title = "Share patches as files";
  const dialog = page.getByRole("dialog", { name: title });
  const document = dialog.getByTitle("MEX001 Menu document").contentFrame();
  const copy = dialog.getByRole("button", { name: "Copy menu ID MEX001" });
  await expect(document.getByRole("heading", { name: title })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: title })).toHaveCount(0);
  await expect(document.getByRole("button", { name: /Copy menu ID/ })).toHaveCount(0);
  await expect(document.getByText("Approved", { exact: true }).first()).toBeVisible();
  await expect(document.getByRole("tab", { name: "Description, approved" })).toBeInViewport();
  await copy.press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("MEX001");
  await document.getByRole("tab", { name: "Implementation, approved" }).click();
  await expect(document.getByText("Write the patch as a SysEx file.")).toBeVisible();
});

test("An Overview decision opens the pending Implementation, and the Board asks for none", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Choose how to route audio" });
  const frame = dialog.getByTitle("MEX002 Menu document").contentFrame();
  const implementation = frame.getByRole("tab", { name: "Implementation, not approved" });
  await page.goto("/#board");
  await expect(page.getByRole("region", { name: "Needs executive chef" })).toHaveCount(0);
  await page.goto("/#overview");
  const decision = page.getByRole("link", { name: /Choose how to route audio.*Approve implementation plan/ });
  await decision.click();
  await expect(implementation).toHaveAttribute("aria-selected", "true");
  await expect(frame.getByText("Write the patch as a SysEx file.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(decision).toBeFocused();
  await page.goto("/#board/MEX002");
  await expect(frame.getByRole("tab", { name: "Description, approved" })).toHaveAttribute("aria-selected", "true");
});

test("phone Overview still moves through one decision at a time", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#overview");
  const waiting = page.getByRole("region", { name: "Needs executive chef", exact: true });
  const decision = waiting.locator('.board-decision-card a[href^="#board/"]');
  await expect(decision).toHaveCount(1);
  await expect(decision).toBeVisible();
  const first = (await decision.getAttribute("href"))!;
  await waiting.getByRole("button", { name: "Next decision" }).click();
  await expect(decision).toHaveCount(1);
  await expect(decision).toBeVisible();
  await expect(decision).not.toHaveAttribute("href", first);
  await waiting.getByRole("button", { name: "Previous decision" }).click();
  await expect(decision).toHaveCount(1);
  await expect(decision).toHaveAttribute("href", first);
});

test("phone command bar keeps the search between actions and board controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#board");
  const toolbar = page.getByRole("toolbar", { name: "Find, filter and view the board" });
  const positions = await Promise.all([
    toolbar.getByRole("button", { name: "New card" }),
    toolbar.getByRole("searchbox"),
    toolbar.getByText("Filters", { exact: true }),
    toolbar.getByText("View", { exact: true }),
    toolbar.getByRole("button", { name: /^Done/ }),
    page.getByRole("group", { name: "Kanban columns" }),
  ].map(async (control) => { await expect(control).toBeVisible(); return (await control.boundingBox())!.y; }));
  expect(positions[0]).toBeLessThan(positions[1]!);
  expect(positions[1]).toBeLessThan(positions[2]!);
  expect(positions.slice(2, 5)).toEqual(Array(3).fill(positions[2]));
  expect(positions[4]).toBeLessThan(positions[5]!);
  // The Board's own bar runs edge to edge: the shell's phone padding is for other modules.
  await expect(page.locator('main[data-module="board"]')).toHaveCSS("padding-top", "0px");
  const search = toolbar.getByRole("searchbox");
  await search.fill("X-1");
  const results = page.getByRole("list", { name: "Search results" });
  await expect(results).toBeVisible();
  const done = toolbar.getByRole("button", { name: /^Done/ });
  const next = (await done.getAttribute("aria-pressed")) === "true" ? "false" : "true";
  await done.click();
  await expect(done).toHaveAttribute("aria-pressed", next);
  await expect(results).toBeHidden();
  await search.click();
  await results.getByRole("link", { name: /Task 1/ }).click();
  await expect(page.getByRole("dialog", { name: "Task 1" })).toBeVisible();
});

test("BOARD-13 View choices apply without closing the options on an inside click", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#board");
  const toolbar = page.getByRole("toolbar", { name: "Find, filter and view the board" });
  const view = toolbar.getByText("View", { exact: true });
  const layouts = toolbar.getByRole("group", { name: "Board layout" });
  const list = layouts.getByRole("button", { name: "List", exact: true });
  const steps = () => page.evaluate(() => history.length);
  const before = await steps();
  await view.click();
  await list.press("Enter");
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Menus, cards and slices" })).toBeVisible();
  expect(await steps(), "Kanban and List add nothing to Back").toBe(before);
  const compact = toolbar.getByRole("button", { name: "Compact" });
  await compact.click();
  await expect(compact).toHaveAttribute("aria-pressed", "false");
  await compact.press("Escape");
  await expect(view).toBeFocused();
  await view.click();
  await layouts.getByRole("button", { name: "Dependency map", exact: true }).click();
  await expect(page).toHaveURL(/#board\/dependencies$/);
  await expect(page.getByRole("region", { name: "Dependency map", exact: true })).toBeVisible();
  await expect(toolbar).toBeVisible();
  // The map draws every connected card: Filters, Sort and Compact are for the lanes and the list.
  await expect(toolbar.getByText("Filters", { exact: true })).toHaveCount(0);
  await expect(compact).toHaveCount(0);
  expect(await steps(), "the map is a place Back leaves").toBe(before + 1);
  await list.click();
  await expect(page).toHaveURL(/#board$/);
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Menus, cards and slices" })).toBeVisible();
  const kanban = layouts.getByRole("button", { name: "Kanban", exact: true });
  await kanban.click();
  await expect(kanban).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Kanban columns" })).toBeVisible();
  expect(await steps()).toBe(before + 1);
});
