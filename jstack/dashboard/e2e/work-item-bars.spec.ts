import { expect, test, type Locator } from "@playwright/test";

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
  await expect(page.getByRole("heading", { name: /^Waiting on you/ })).toBeInViewport({ timeout: 30_000 });

  await test.step("Board shows the menu and card in the lanes and the slice in the card details", async () => {
    const lanes = page.locator(".board-lanes");
    const card = lanes.locator('[data-id="PS-3"]');
    await expectBar(lanes.locator('[data-id="PEX001"] > .board-work-top-bar'), apricot);
    await expectBar(card.locator(".board-head"), mint, { pseudo: "before" });
    await card.locator(".board-title").click();
    const inspector = page.getByRole("complementary", { name: "Export a patch as a file" });
    await expectBar(inspector.locator('[data-work-link="PS-3-S1"] > .board-work-top-bar'), lilac);
    await page.screenshot({ path: test.info().outputPath("board-bars.png") });
    await inspector.getByRole("button", { name: "Close details" }).click();
  });

  await test.step("List shows all three bars in the tree and keeps mint on cards without a menu", async () => {
    await page.getByRole("button", { name: "List", exact: true }).click();
    const tree = page.getByRole("list", { name: "Menus, cards and slices" });
    await tree.getByRole("button", { name: "Toggle children of PS-3" }).click();
    const bar = (id: string) => tree.locator(`.board-tree-row:has(> [data-work-link="${id}"]) > .board-work-top-bar`);
    await expectBar(bar("PEX001"), apricot);
    await expectBar(bar("PS-3"), mint);
    await expectBar(bar("PS-3-S1"), lilac);
    for (const id of ["PS-2", "LN-1"]) {
      const cell = page.locator(".board-list").getByRole("cell", { name: id, exact: true });
      await expect(cell).toBeVisible();
      await expect(cell).toHaveCSS("border-top", `5px solid ${mint}`);
    }
    await page.screenshot({ path: test.info().outputPath("list-bars.png"), fullPage: true });
  });
});
