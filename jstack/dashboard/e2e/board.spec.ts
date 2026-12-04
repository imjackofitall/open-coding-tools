// The open card as the chef uses it, on the sample kitchen: its frame never scrolls away, and a click on the
// dimmed backdrop closes it as Escape does, handing the keyboard back to the card that opened it.
import { expect, test } from "@playwright/test";

test("BOARD-9 the open card keeps its frame while it scrolls, and a click outside closes it", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("dash.owner", "e2e"));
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
      const scroll = sheet.getByRole("region", { name: "PS-7 details" });
      await scroll.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
      expect(await scroll.evaluate((el) => el.scrollTop), "nothing scrolled").toBeGreaterThan(0);
      expect((await paper.boundingBox())!.y).toBe(top);
      await expect(sheet.getByRole("heading", { name: "Patches load from a shared folder" })).toBeInViewport();
      await expect(sheet.getByRole("button", { name: "Approve idea" })).toBeInViewport();
      await expect(sheet.getByRole("button", { name: "Move to Ready" })).toBeDisabled();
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
      await expect(face.locator(".board-title")).toBeFocused();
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

test("a phone can open the card actions, choose a lane with the keyboard, and escape to the card", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.addInitScript(() => sessionStorage.setItem("dash.owner", "e2e"));
  await page.goto("/#board");
  await page.getByRole("group", { name: "Kanban columns" }).getByRole("button", { name: /^Ideas/ }).click();
  const column = page.locator('.board-lanes [data-id="PS-7"]').getByRole("button", { name: "Move to column: Ideas" });
  await column.press("Enter");
  const menu = page.getByRole("menu", { name: "Move to column" });
  await expect(menu.getByRole("menuitemradio", { name: /^Ideas/ })).toBeFocused();
  await expect(menu.getByRole("menuitemradio", { name: /^Ready/ })).toBeDisabled();
  await expect(menu.getByRole("menuitemradio", { name: /^Done/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(column).toBeFocused();
});

test("a click outside closes the New card form while it is empty, and keeps what is typed in it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Claim the owner controls without writing to the sample kitchen.
  await page.addInitScript(() => sessionStorage.setItem("dash.owner", "e2e"));
  await page.goto("/#board");
  const form = page.locator("dialog.board-sheet");
  const outside = async () => {
    const box = (await form.locator(".board-paper").boundingBox())!;
    await page.mouse.click(box.x / 2, box.y + box.height / 2);
  };

  await page.getByRole("button", { name: "New card" }).click();
  await expect(form).toBeVisible();
  await outside();
  await expect(form).toBeHidden();

  await page.getByRole("button", { name: "New card" }).click();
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

test("a read-only card starts with its three latest events and can show every event", async ({ page }) => {
  await page.goto("/#board/PS-4");
  const history = page.getByRole("region", { name: "Card history" });
  const events = history.getByRole("listitem");
  const latest = [/Claimed a check passes/, /Took it/, /Moved to Ready/];
  await expect(events).toHaveText(latest);
  for (const [n, kind] of ["Verification", "Assignment", "Move"].entries()) {
    await expect(events.nth(n).getByText(kind, { exact: true })).toBeVisible();
  }
  await expect(history.getByText("Created", { exact: true })).toBeHidden();

  const expand = history.getByRole("button", { name: "Show all 4 events" });
  await expand.focus();
  await expand.press("Enter");
  await expect(events).toHaveText([...latest, /Created/]);
  await expect(history.getByRole("heading", { name: /November 2026/ })).toBeVisible();
  const last = events.last();
  const stamp = last.getByText("2026-11-26T09:00:00Z");
  await expect(stamp).toBeHidden();
  await last.getByText("Details", { exact: true }).click();
  await expect(stamp).toBeVisible();

  await history.getByRole("button", { name: "Show latest 3" }).click();
  await expect(events).toHaveText(latest);
  await expect(expand).toBeFocused();
});

test("a card with exactly three events needs no history toggle", async ({ page }) => {
  await page.goto("/#board/PS-2");
  const history = page.getByRole("region", { name: "Card history" });
  await expect(history.getByRole("listitem")).toHaveText([/Suggested a change/, /Moved to Shaping/, /Created/]);
  await expect(history.getByRole("button", { name: /Show all/ })).toHaveCount(0);
});

test("a Card keeps its role, estimate and column label on their lines at desktop and tablet widths", async ({ page }) => {
  await page.goto("/#board");
  for (const width of [1440, 1180, 1024, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const picker = page.getByRole("group", { name: "Kanban columns" });
    if (await picker.isVisible()) await picker.getByRole("button", { name: /^Review/ }).click();
    const face = page.locator('.board-lanes [data-id="PS-5"]');
    await expect(face).toBeVisible();
    const fit = await face.evaluate((card) => {
      const box = card.getBoundingClientRect();
      const role = card.querySelector(".board-who > span:last-child")!;
      const range = document.createRange();
      range.selectNodeContents(role);
      const column = card.querySelector<HTMLElement>(".board-column .board-menu-value")!;
      const estimate = card.querySelector(".board-size")!.getBoundingClientRect();
      return { lines: range.getClientRects().length, columnFits: column.scrollWidth <= column.clientWidth + 1, estimateFits: estimate.right <= box.right };
    });
    expect(fit, `${width}px card`).toEqual({ lines: 1, columnFits: true, estimateFits: true });
  }
});
