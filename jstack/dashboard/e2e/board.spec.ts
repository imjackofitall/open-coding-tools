// The open card as the chef uses it, on the sample kitchen: its frame never scrolls away, and a click on the
// dimmed backdrop closes it as Escape does, handing the keyboard back to the card that opened it.
import { expect, test } from "@playwright/test";

test("BOARD-9 the open card keeps its frame while it scrolls, and a click outside closes it", async ({ page }) => {
  for (const width of [1440, 1568]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#board");
    const face = page.locator('.board-lanes [data-id="PS-7"]');
    const sheet = page.locator("dialog.board-sheet");
    const paper = sheet.locator(".board-paper");

    await face.locator(".board-title").click();
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(/#board\/PS-7$/);

    await test.step("only the middle scrolls: the frame, the id and title, and Approve stay where they were", async () => {
      const top = (await paper.boundingBox())!.y;
      const scroll = sheet.locator(".board-scroll");
      await scroll.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
      expect(await scroll.evaluate((el) => el.scrollTop), "nothing scrolled").toBeGreaterThan(0);
      expect((await paper.boundingBox())!.y).toBe(top);
      await expect(sheet.getByRole("heading", { name: "Patches load from a shared folder" })).toBeInViewport();
      await expect(sheet.getByRole("button", { name: "Approve: accept the 5 checks and move to Ready" })).toBeInViewport();
    });

    await test.step("a click inside the card leaves it open", async () => {
      await sheet.getByRole("heading", { name: "Patches load from a shared folder" }).click();
      await expect(sheet).toBeVisible();
    });

    await test.step("a click on the backdrop closes it, and the keyboard is back on its card", async () => {
      const box = (await paper.boundingBox())!;
      await page.mouse.click(box.x / 2, box.y + box.height / 2);
      await expect(sheet).toBeHidden();
      await expect(page).toHaveURL(/#board$/);
      await expect(face).toBeFocused();
    });

    await test.step("Escape closes it the same way", async () => {
      await face.press("Enter");
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(face).toBeFocused();
    });
  }
});

test("a click outside closes the New idea form while it is empty, and keeps what is typed in it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The page's controls write only with the owner key; this tab claims one so New idea opens (nothing is written).
  await page.addInitScript(() => sessionStorage.setItem("dash.owner", "e2e"));
  await page.goto("/#board");
  const form = page.locator("dialog.board-sheet");
  const outside = async () => {
    const box = (await form.locator(".board-paper").boundingBox())!;
    await page.mouse.click(box.x / 2, box.y + box.height / 2);
  };

  await page.getByRole("button", { name: "New idea" }).click();
  await expect(form).toBeVisible();
  await outside();
  await expect(form).toBeHidden();

  await page.getByRole("button", { name: "New idea" }).click();
  await form.getByLabel("Title").fill("Half a thought");
  await outside();
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Title")).toHaveValue("Half a thought");
});

test("History opens from the top bar, says what the executive chef changed, and closes on a click outside", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#board");
  const sheet = page.locator("dialog.board-sheet");
  await page.getByRole("button", { name: /^History/ }).click();
  await expect(sheet.getByRole("heading", { name: "History" })).toBeVisible();
  // The sample kitchen is not its own git repo, so its executive chef has changed nothing: said in words.
  await expect(sheet).toContainText("The executive chef has changed nothing on the board yet.");
  await page.screenshot({ path: test.info().outputPath("history-1440.png") });
  const box = (await sheet.locator(".board-paper").boundingBox())!;
  await page.mouse.click(box.x / 2, box.y + box.height / 2);
  await expect(sheet).toBeHidden();
});
