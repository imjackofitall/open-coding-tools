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
  // The button scrolls the lanes into view on the next frame, and a scroll closes an open menu: let it land first.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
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

test("R-PPUI-16 a card's history opens in place from its named control, every event newest first", async ({ page }) => {
  await page.goto("/#board/PS-4");
  const history = page.getByRole("region", { name: "Card history" });
  const events = history.getByRole("listitem");
  await expect(events).toHaveCount(0);
  const open = history.getByRole("button", { name: "Show history, 4 events" });
  await open.focus();
  await open.press("Enter");
  await expect(events).toHaveText([/Claimed a check passes/, /Took it/, /Moved to Ready/, /Created/]);
  await expect(events.locator(".board-meta b")).toHaveText(["Verification", "Assignment", "Move", "Created"]);
  await expect(history.getByRole("heading", { name: /November 2026/ })).toHaveText([/30 November/, /29 November/, /26 November/]);
  // The exact time is in the hover: never a third level.
  await expect(events.last().locator('[data-tip="2026-11-26T09:00:00Z"]')).toBeVisible();
  await expect(history.locator("details")).toHaveCount(0);
  await history.getByRole("button", { name: "Hide history" }).click();
  await expect(events).toHaveCount(0);
});

test("a Card keeps its role, estimate and column label on their lines at desktop and tablet widths", async ({ page }) => {
  // The estimate shows only with Compact off.
  await page.addInitScript(() => localStorage.setItem("dash.board.3", JSON.stringify({ compact: false })));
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

// The sample kitchen's cards each carry one priority: PS-4 P0, PS-3 P1, PS-5 P2 (in Review, the widest state) and PS-1
// P3; PS-7's words only propose P2, and PS-2's open as UD-12's do, on a line that only proposes P0.
const PRIORITIZED = ["PS-4", "PS-3", "PS-5", "PS-1"];

test("R-PPUI-14 a priority badge wears its Sketchbook colour, on the face and in the open card", async ({ page }) => {
  await page.goto("/#board");
  // P0 rose, P1 apricot, P2 lemon and P3 fog: Sketchbook's pastels, as packages/design paints .priority-badge.
  const paint = await Promise.all(PRIORITIZED.map((id) =>
    page.locator(`.board-lanes [data-id="${id}"] .priority-badge`).evaluate((el) => `${el.textContent} ${getComputedStyle(el).backgroundColor}`)));
  expect(paint).toEqual(["Urgent rgb(246, 184, 199)", "High rgb(251, 209, 162)", "Medium rgb(240, 228, 155)", "Low rgb(220, 225, 230)"]);
  await page.locator('.board-lanes [data-id="PS-7"] .board-title').click();
  await expect(page.locator("dialog.board-sheet header .priority-badge")).toHaveAccessibleName("Proposed priority P2: Medium");
});

test("R-PPUI-14 a proposed priority shows the same badge, outlined", async ({ page }) => {
  await page.goto("/#board");
  const badge = page.locator('.board-lanes [data-id="PS-2"] .priority-badge');
  // Outlined: the card's own paper inside an edge in the badge's colour, its icon in that colour too. Sketchbook's
  // light paper is #FBF9F1 and its Urgent ink #A52B47 (packages/design/css).
  expect(await badge.evaluate((el) => {
    const s = getComputedStyle(el), icon = getComputedStyle(el.querySelector("svg")!);
    return `${el.textContent} fill ${s.backgroundColor}, edge ${s.borderTopStyle} ${s.borderTopColor}, icon ${icon.color}`;
  })).toBe("Urgent fill rgb(251, 249, 241), edge solid rgb(165, 43, 71), icon rgb(165, 43, 71)");
  await expect(badge).toHaveAccessibleName("Proposed priority P0: Urgent");
});

// Play Pen shows the Board alone at /embed/board, in a 1440×900 window less its 248 pt sidebar.
const PANE = { width: 1440 - 248, height: 900 };

test("R-PPUI-14 the id, badge and state share one line at Play Pen's pane size, for every priority", async ({ page }) => {
  await page.setViewportSize(PANE);
  await page.goto("/embed/board");
  const lines = await Promise.all(PRIORITIZED.map((id) => page.locator(`.board-lanes [data-id="${id}"] .board-head`).evaluate((head) => {
    const below = head.querySelector(".board-column")!.getBoundingClientRect().top - head.querySelector(".board-id")!.getBoundingClientRect().top;
    return `${head.querySelector(".priority-badge")!.textContent} ${below < 4 ? "one line" : "wraps"}`;
  })));
  expect(lines).toEqual(["Urgent one line", "High one line", "Medium one line", "Low one line"]);
});

test("R-PPUI-15 a face says what the card is for in one line when Compact, two when not", async ({ page }) => {
  await page.setViewportSize(PANE);
  const about = page.locator('.board-lanes [data-id="PS-7"] .board-about');
  const lines = () => about.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  await page.goto("/embed/board");
  await expect(about).toHaveText(/^Friends keep patches in one shared folder/);
  expect(await lines(), "Compact, as a first visit opens").toBe(1);
  await page.evaluate(() => localStorage.setItem("dash.board.3", JSON.stringify({ compact: false })));
  await page.reload();
  expect(await lines(), "Compact off").toBe(2);
});

// Regression pin: base skipped PS-2's proposal line too. On the real page, both the face and the opened card's lead
// pass it by, as UD-12's do.
test("regression pin: PS-2's face and opened card skip its proposal line", async ({ page }) => {
  await page.goto("/#board");
  const card = page.locator('.board-lanes [data-id="PS-2"]');
  await expect(card.locator(".board-about")).toHaveText(/^The board is the first thing I open in the morning\./);
  await card.locator(".board-title").click();
  await expect(page.locator("dialog.board-sheet .board-brief")).toHaveText(/^The board is the first thing I open in the morning\./);
});

test("R-PPUI-14 the opened card's header badge has its colour and its word", async ({ page }) => {
  await page.setViewportSize(PANE);
  await page.goto("/embed/board#board/PS-4");
  const badge = page.locator("dialog.board-sheet header").getByRole("button", { name: "Priority: Urgent" }).locator(".priority-badge");
  expect(await badge.evaluate((el) => `${el.textContent} ${getComputedStyle(el).backgroundColor}`)).toBe("Urgent rgb(246, 184, 199)");
});

test("R-PPUI-14 the badge opens the priorities, on a face and in the open card, and only the owner may choose", async ({ page }) => {
  await page.setViewportSize(PANE);
  const words = ["Urgent", "High", "Medium", "Low", "No priority"];
  const menu = page.getByRole("menu", { name: "Priority" });
  await page.goto("/embed/board");
  // LN-1 has no priority: its face shows the faint mark, and it opens the same menu, refused while read only.
  await page.locator('.board-lanes [data-id="LN-1"]').getByRole("button", { name: "Priority: No priority" }).click();
  await expect(menu.getByRole("menuitemradio")).toHaveText(words.map((word) => `${word}Read only`));
  await page.keyboard.press("Escape");

  await page.evaluate(() => sessionStorage.setItem("dash.owner", "e2e"));
  await page.goto("/embed/board#board/PS-4");
  await page.reload();
  await page.locator("dialog.board-sheet header").getByRole("button", { name: "Priority: Urgent" }).click();
  await expect(menu.getByRole("menuitemradio")).toHaveText(words);
  await expect(menu.getByRole("menuitemradio", { name: "Urgent" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.locator("svg")).toHaveCount(5);
  // Choosing another priority sends one write naming it; choosing the one the card has sends none.
  const sent: unknown[] = [];
  await page.route("**/api/write", (route) => (sent.push(route.request().postDataJSON()), route.fulfill({ json: { ok: true } })));
  await menu.getByRole("menuitemradio", { name: "Urgent" }).click();
  await page.locator("dialog.board-sheet header").getByRole("button", { name: "Priority: Urgent" }).click();
  await menu.getByRole("menuitemradio", { name: "High" }).click();
  await expect.poll(() => sent).toEqual([expect.objectContaining({ module: "board", action: "priority", input: expect.objectContaining({ priority: "P1" }) })]);
});

// PS-8 is shaped as this kitchen's UD-15: Problem, Outcome and Scope, its own list of slices and a line proposing
// P0; five checks, one Ben looks at, one naming its requirement; held by a named cook, blocked by PS-3, on a menu.
test("R-PPUI-16 an opened card at Play Pen's pane size shows its description, checks and context fields, with evidence and history one named click away", async ({ page }) => {
  await page.setViewportSize(PANE);
  await page.addInitScript(() => sessionStorage.setItem("dash.owner", "e2e"));
  await page.goto("/embed/board#board/PS-8");
  const card = page.getByRole("dialog", { name: "Milestone: one real patch shared in the studio" });
  const description = card.getByRole("region", { name: "Description" });
  const details = card.getByRole("complementary", { name: "Details" });
  const field = (term: string) => details.locator("dt", { hasText: term }).locator("xpath=following-sibling::dd");

  await test.step("the header has the ID, the badge in its colour with its word, and the state", async () => {
    await expect(card.locator("header .board-id")).toHaveText("PS-8");
    await expect(card.locator("header .priority-badge")).toHaveAccessibleName("Proposed priority P0: Urgent");
    await expect(card.getByRole("button", { name: "Move to column: Doing" })).toBeVisible();
  });

  await test.step("the description is shown, in Problem, Outcome and Scope, without the proposal or its own slices", async () => {
    await expect(description.getByRole("heading", { level: 4 })).toHaveText(["Problem", "Outcome", "Scope"]);
    await expect(description).toContainText("a friend opens the shared folder and plays the patch Ben exported");
    await expect(description).not.toContainText(/Proposed priority|Share one exported patch/);
    await expect(card.locator("details")).toHaveCount(0);
  });

  await test.step("the context fields sit beside it, the ones that matter in view and the rest under Show more", async () => {
    expect((await details.boundingBox())!.x).toBeGreaterThan((await description.boundingBox())!.x + (await description.boundingBox())!.width);
    await expect(field("Who has it")).toHaveText("cook-shared-patch");
    await expect(field("Blocked by")).toHaveText(/^PS-3Ready/);
    await expect(field("Done when")).toHaveText("0 of 5 checks passed");
    await expect(field("Menu")).toBeHidden();
    await details.getByRole("button", { name: "Show more" }).click();
    await expect(field("Menu")).toHaveText(/^PEX001/);
  });

  await test.step("each check is one line in plain words, its evidence and command one named click away", async () => {
    const first = card.locator(".board-verification-checks > li").first();
    await expect(first.locator("strong")).toHaveText("The studio opens the shared folder with the real account R-PEX-3 core");
    await expect(first).toContainText("Checked automatically · No evidence yet");
    const command = first.locator(".board-check-command");
    await expect(command).toBeHidden();
    await first.getByRole("button", { name: "Show evidence and command" }).click();
    await expect(command).toHaveText("npm test -- shared-folder --account real --timeout 120000 --reporter verbose");
  });

  await test.step("the slice names who works it, and history opens from its control", async () => {
    await expect(card.locator('[data-work-link="PS-8-S1"]')).toContainText("cook-shared-patch · Not started");
    await card.getByRole("button", { name: "Show history, 3 events" }).click();
    await expect(card.getByRole("region", { name: "Card history" }).getByRole("listitem").first()).toContainText("Took the card");
    await page.screenshot({ path: test.info().outputPath("ps-8-pane.png") });
  });

  await test.step("a pane under 900 px puts the context fields under the title, and nothing scrolls sideways", async () => {
    await page.setViewportSize({ width: 860, height: 900 });
    const scroll = card.getByRole("region", { name: "PS-8 details" });
    expect((await details.boundingBox())!.y + (await details.boundingBox())!.height).toBeLessThanOrEqual((await description.boundingBox())!.y);
    expect(await scroll.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("ps-8-narrow.png") });
  });
});
