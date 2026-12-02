import { expect, test } from "@playwright/test";
import { desktop, pages, phone } from "./pages.js";

// Every page as a reader meets it, on a desktop and a phone: code reads as written and stays in its
// column, nothing is drawn over words, the Markdown is rendered, and what does not fit says so.
// Each test walks the whole site and lists every place that fails, so one run shows them all.

async function walk(page, look, size, check) {
  const [scheme, mode] = look.split("-");
  await page.setViewportSize(size);
  const problems = [];
  for (const url of pages) {
    await page.goto(`${url}?scheme=${scheme}&mode=${mode}`);
    await page.evaluate(() => document.fonts.ready);
    problems.push(...(await page.evaluate(check)).map((p) => `${url}: ${p}`));
  }
  return problems;
}
const sizes = { desktop, phone };

for (const look of ["sketchbook-light", "sketchbook-dark", "classic-dark"]) {
  test(`every code block shows its text in ${look}`, async ({ page }) => {
    const problems = await walk(page, look, desktop, () => [...document.querySelectorAll("main pre")].flatMap((pre) => {
      // The point at the middle of the block's first character is drawn by the code, not by the
      // block's own frame or anything over it.
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      let node, at = -1;
      while ((node = walker.nextNode()) && (at = node.data.search(/\S/)) < 0);
      if (!node) return [];
      pre.scrollIntoView({ block: "center" });
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + 1);
      const r = range.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top && node.parentElement.contains(top) ? [] : [`"${node.data.trim().slice(0, 30)}" is covered by ${top?.tagName.toLowerCase()}.${top?.className}`];
    }));
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

for (const look of ["sketchbook-light", "classic-light"]) {
  for (const [name, size] of Object.entries(sizes)) {
    test(`inline code stays inside the text column, ${look} on a ${name}`, async ({ page }) => {
      const problems = await walk(page, look, size, () => {
        const column = document.querySelector("main").getBoundingClientRect();
        // A box that scrolls sideways (a table on a phone, a diagram) may hold wider content.
        const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1) return true; return false; };
        // A wrapped chip's text ends at the column; its own padding and edge, drawn again on each
        // line, may sit just past it.
        const frame = (c) => { const s = getComputedStyle(c); return parseFloat(s.paddingRight) + parseFloat(s.borderRightWidth) + 2; };
        return [...document.querySelectorAll("main :not(pre) > code")].filter((c) => !scrolls(c))
          .filter((c) => [...c.getClientRects()].some((r) => r.right > column.right + frame(c)))
          .map((c) => `"${c.textContent.slice(0, 40)}" runs past the column`);
      });
      expect(problems, problems.join("\n")).toEqual([]);
    });

    test(`code in a table breaks only between words, ${look} on a ${name}`, async ({ page }) => {
      const problems = await walk(page, look, size, () => [...document.querySelectorAll("main td code")].flatMap((code) => {
        const node = code.firstChild;
        if (!node || node.nodeType !== 3) return [];
        const range = document.createRange(), tops = [];
        for (let i = 0; i < node.data.length; i++) { range.setStart(node, i); range.setEnd(node, i + 1); tops.push(range.getBoundingClientRect().top); }
        // A new line that starts inside a word: both characters either side are letters or digits.
        for (let i = 1; i < node.data.length; i++) {
          if (tops[i] - tops[i - 1] > 4 && /[a-z0-9]/i.test(node.data[i - 1]) && /[a-z0-9]/i.test(node.data[i]))
            return [`"${node.data}" breaks inside a word, at "${node.data.slice(0, i)}|${node.data.slice(i)}"`];
        }
        return [];
      }));
      expect(problems, problems.join("\n")).toEqual([]);
    });
  }
}

for (const [name, size] of Object.entries(sizes)) {
  test(`a wrapped code chip is never drawn over the words around it, Sketchbook on a ${name}`, async ({ page }) => {
    const problems = await walk(page, "sketchbook-light", size, () => [...document.querySelectorAll("main :not(pre) > code")].flatMap((code) => {
      const lines = [...code.getClientRects()];
      if (lines.length < 2) return [];
      code.scrollIntoView({ block: "center" });
      const rects = [...code.getClientRects()], box = code.getBoundingClientRect();
      // Every point of the chip's overall box outside its own line boxes is the sentence around it;
      // the chip drawn there is drawn over those words.
      const inside = (x, y) => rects.some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2);
      for (let y = box.top + 2; y < box.bottom - 2; y += 5)
        for (let x = box.left + 2; x < box.right - 2; x += 5)
          if (!inside(x, y) && code.contains(document.elementFromPoint(x, y))) return [`"${code.textContent.slice(0, 40)}" is drawn over the text beside it`];
      return [];
    }));
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

test("no page shows raw Markdown backticks", async ({ page }) => {
  const problems = await walk(page, "classic-light", desktop, () => {
    const main = document.querySelector("main").cloneNode(true);
    for (const el of main.querySelectorAll("pre, code")) el.remove();
    return (main.textContent.match(/`[^`\n]+`/g) || []).map((m) => `${m} is shown as written`);
  });
  expect(problems, problems.join("\n")).toEqual([]);
});

test("every table header row has something in it", async ({ page }) => {
  const problems = await walk(page, "classic-light", desktop, () => [...document.querySelectorAll("main thead tr")]
    .filter((tr) => tr.getClientRects().length && !tr.textContent.trim())
    .map((tr) => `an empty header row above "${tr.closest("table").querySelector("td")?.textContent.slice(0, 30)}"`));
  expect(problems, problems.join("\n")).toEqual([]);
});

for (const look of ["sketchbook-light", "classic-dark"]) {
  test(`on a phone, whatever scrolls sideways says so, ${look}`, async ({ page }) => {
    // Wider means its content reaches past the box's content edge (a frame's shadow drawn just past
    // a code block is not content).
    const problems = await walk(page, look, phone, () => [...document.querySelectorAll("main figure.diagram .drawing, main table, main pre")]
      .filter((box) => {
        const r = box.getBoundingClientRect(), edge = r.left + box.clientLeft + box.clientWidth - parseFloat(getComputedStyle(box).paddingRight);
        return [...box.children].some((c) => c.getBoundingClientRect().right > edge + 1);
      })
      .filter((box) => {
        const hint = box.closest("figure")?.querySelector(".scroll-hint") ?? (box.closest(".sk.table") ?? box).previousElementSibling;
        return !(hint?.matches(".scroll-hint") && hint.getClientRects().length);
      })
      .map((box) => `${box.tagName.toLowerCase()} "${box.textContent.trim().slice(0, 30)}" scrolls with nothing saying so`));
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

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

test("a code block that fits says nothing about scrolling", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/jstack/adopting/?scheme=sketchbook&mode=dark");
  await expect(page.locator("main .scroll-hint:visible")).toHaveCount(0);
});

test("on a desktop the sidebar shows the page you are on", async ({ page }) => {
  const problems = await walk(page, "classic-light", desktop, () => {
    const side = document.querySelector(".side").getBoundingClientRect(), here = document.querySelector(".side [aria-current]");
    if (!here) return ["no sidebar entry for this page"];
    const r = here.getBoundingClientRect();
    return r.top >= side.top && r.bottom <= side.bottom ? [] : [`"${here.textContent}" is out of view in the sidebar`];
  });
  expect(problems, problems.join("\n")).toEqual([]);
});

// On dark paper the highlighted word takes the dark ink of a pastel, so any part of it off the
// highlight is dark on dark: the whole word, ascenders and descenders too, sits on the marker.
test("on Sketchbook's dark paper the highlighted word in a title sits wholly on its marker", async ({ page }) => {
  await page.goto("/?scheme=sketchbook&mode=dark");
  const { word, marker } = await page.locator("h1 .swipe").evaluate((swipe) => {
    const range = document.createRange();
    range.selectNodeContents(swipe);
    const w = range.getBoundingClientRect(), box = swipe.getBoundingClientRect(), mark = getComputedStyle(swipe, "::before");
    return { word: { top: w.top, bottom: w.bottom }, marker: { top: box.top + parseFloat(mark.top), bottom: box.bottom - parseFloat(mark.bottom) } };
  });
  expect(marker.top <= word.top + 2 && marker.bottom >= word.bottom - 2, `word ${JSON.stringify(word)}, marker ${JSON.stringify(marker)}`).toBe(true);
});

test("Sketchbook code shows the characters it was written with, not ligatures", async ({ page }) => {
  await page.goto("/pstack/?scheme=sketchbook&mode=light");
  const ligatures = await page.locator("main code", { hasText: "verify-<app>" }).first().evaluate((c) => getComputedStyle(c).fontVariantLigatures);
  expect(ligatures).toBe("none");
});
