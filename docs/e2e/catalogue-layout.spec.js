import { expect, test } from "@playwright/test";
import { desktop, phone } from "./pages.js";

// DESIGN-3 in packages/design/README.md. The catalogue's five-column tables are the widest on the site.
test("DESIGN-3 on a desktop no table on /jstack/scripts/ reaches past its card", async ({ page }) => {
  await page.setViewportSize(desktop);
  const problems = [];
  for (const scheme of ["sketchbook", "classic"]) {
    await page.goto(`/jstack/scripts/?scheme=${scheme}&mode=light`);
    problems.push(...(await page.evaluate(() => {
      const column = document.querySelector("main").getBoundingClientRect();
      return [...document.querySelectorAll("main table")].flatMap((table) => {
        // Sketchbook draws the card around the table; Classic draws the table as its own card.
        const card = table.closest(".sk.table") ?? table, edge = card.getBoundingClientRect().right;
        const name = `table "${table.querySelector("td")?.textContent.slice(0, 30)}"`;
        if (edge > column.right + 1) return [`${name}: its card runs ${Math.round(edge - column.right)}px past the text column`];
        // A cell past the card's edge is fine only inside a box between them that scrolls sideways.
        const scrolls = (cell) => { for (let p = cell.parentElement; p !== card.parentElement; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true; return false; };
        const over = [...table.querySelectorAll("th, td")].find((cell) => cell.getBoundingClientRect().right > edge + 1 && !scrolls(cell));
        return over ? [`${name}: "${over.textContent.trim().slice(0, 30)}" runs past its card`] : [];
      });
    })).map((p) => `${scheme}: ${p}`));
  }
  expect(problems, problems.join("\n")).toEqual([]);
});

test("DESIGN-3 on a phone each verdict and the start of its description are visible without sideways scrolling", async ({ page }) => {
  await page.setViewportSize(phone);
  const problems = [];
  for (const scheme of ["sketchbook", "classic"]) {
    await page.goto(`/jstack/scripts/?scheme=${scheme}&mode=light`);
    const tables = page.locator("main table");
    await expect(tables).toHaveCount(3);
    problems.push(...(await tables.evaluateAll((tables) => tables.flatMap((table) => {
      const left = table.getBoundingClientRect().left + table.clientLeft;
      const right = Math.min(left + table.clientWidth, document.documentElement.clientWidth);
      if (table.tHead.rows[0].cells[1].textContent !== "Verdict") return ["Verdict is not the second column"];
      return [...table.tBodies[0].rows].flatMap(({ cells: [script, verdict, description] }) => {
        const box = verdict.getBoundingClientRect();
        const start = description.getBoundingClientRect().left + parseFloat(getComputedStyle(description).paddingLeft);
        return box.left >= left && box.right <= right + 1 && start < right ? [] : [script.textContent];
      });
    }))).map((problem) => `${scheme}: ${problem}`));
  }
  expect(problems, problems.join("\n")).toEqual([]);
});
