import { expect, test, type Locator } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const apricot = "rgb(251, 209, 162)";
const mint = "rgb(180, 226, 197)";
const lilac = "rgb(203, 190, 232)";

async function expectBar(bar: Locator, colour: string, options?: { pseudo: "before" }) {
  await expect(bar).toBeVisible();
  if (options) await expect(bar).toHaveCSS("content", '""', options);
  await expect(bar).toHaveCSS("width", /^[1-9]/, options);
  await expect(bar).toHaveCSS("height", /^[1-9]/, options);
  await expect(bar).toHaveCSS("background-color", colour, options);
}

test("BOARD-12 menus, cards and slices keep their distinct Sketchbook bars in Board and List", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#board");
  await expect(page.getByRole("link", { name: /^Overview decisions/ })).toBeInViewport({ timeout: 30_000 });

  await test.step("Board shows the menu and card in the lanes and the slice in the card details", async () => {
    const lanes = page.locator(".board-lanes");
    const card = lanes.locator('[data-id="PS-3"]');
    await expectBar(lanes.locator('[data-id="PEX001"] > .board-work-top-bar'), apricot);
    await expectBar(card.locator(".board-head"), mint, { pseudo: "before" });
    await card.locator(".board-title").click();
    const detail = page.getByRole("dialog", { name: "Export a patch as a file" });
    await expectBar(detail.locator('[data-work-link="PS-3-S1"] > .board-work-top-bar'), lilac);
    await page.screenshot({ path: test.info().outputPath("board-bars.png") });
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();
  });

  await test.step("List shows all three bars in the tree and keeps mint on cards without a menu", async () => {
    await page.getByRole("group", { name: "Board layout" }).getByRole("button", { name: "List", exact: true }).click();
    const tree = page.getByRole("list", { name: "Menus, cards and slices" });
    await tree.getByRole("button", { name: "Toggle children of PS-3" }).click();
    const idea = tree.getByRole("link", { name: /^LN-1 / });
    const menu = tree.getByRole("link", { name: /^PEX001 / });
    await expect(idea).toBeVisible();
    await expect(menu).toBeVisible();
    expect((await idea.boundingBox())!.width).toBe((await menu.boundingBox())!.width);
    await idea.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(idea).toBeFocused();
    const bar = (id: string) => tree.locator(`.board-tree-row:has(> [data-work-link="${id}"]) > .board-work-top-bar`);
    await expectBar(bar("PEX001"), apricot);
    for (const id of ["PS-3", "PS-2", "LN-1"]) await expectBar(bar(id), mint);
    await expectBar(bar("PS-3-S1"), lilac);
    await page.screenshot({ path: test.info().outputPath("list-bars.png"), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(idea).toBeVisible();
    await expect(idea.locator("..").getByText("Ideas", { exact: true })).toBeVisible();
    expect(await tree.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
  });
});

test("Menu and Slice use one work dialog, even when the Menu document is missing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#board");
  const menu = page.locator('.board-lanes [data-id="PEX001"]');
  await menu.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Share patches as files");
  await expectBar(dialog.locator(".board-work-header > .board-work-top-bar"), apricot);
  const frame = dialog.getByTitle("PEX001 Menu document").contentFrame();
  await expect(frame.getByRole("heading", { name: "Menu document unavailable" })).toBeVisible();
  await expect(frame.getByText(/Menu PEX001 could not open/)).toBeVisible();
  await frame.getByRole("heading", { name: "Menu document unavailable" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();

  await dialog.getByRole("button", { name: "Cards (1)", exact: true }).click();
  const card = dialog.getByRole("link", { name: /Export a patch as a file/ });
  await card.click();
  await expect(dialog).toHaveAccessibleName("Export a patch as a file");
  const slice = dialog.getByRole("link", { name: /Write the patch as SysEx/ });
  await slice.click();
  await expect(dialog).toHaveAccessibleName("Write the patch as SysEx");
  await expectBar(dialog.locator(".board-work-header > .board-work-top-bar"), lilac);
  await expect(page.locator("dialog[open]")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveAccessibleName("Export a patch as a file");
  await expect(slice).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveAccessibleName("Share patches as files");
  await expect(card).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
});

test("a page on another origin cannot frame the Menu embed", async ({ page, baseURL }) => {
  const document = new URL("/api/menu/PEX001?embed=1", baseURL);
  const foreign = createServer((_request, response) => response.writeHead(200, { "Content-Type": "text/html" })
    .end(`<iframe title="Menu document" src="${document.href}"></iframe>`));
  await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));
  try {
    const refused = page.waitForEvent("console", { predicate: (message) => message.text().includes("frame-ancestors 'self'") });
    await page.goto(`http://127.0.0.1:${(foreign.address() as AddressInfo).port}/`);
    await refused;
  } finally {
    await new Promise<void>((resolve) => foreign.close(() => resolve()));
  }
});
