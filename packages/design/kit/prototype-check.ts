// What every prototype block must do in a real browser, whatever it prototypes: each size gives the
// frame exactly that window, no link loads anything into the frame, and axe finds no WCAG 2.2 AA or
// best-practice problem in the page or in any frame. A test opens the rendered document and asserts
// there are none:
//
//   await page.goto(pathToFileURL("plan.html").href);
//   assert.deepEqual(await checkPrototypes(page), []);
//
// The prototype's own behaviour (what its buttons do) is its own test's job.

import { createRequire } from "node:module";
import type { Frame, Locator, Page } from "@playwright/test";

const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/** axe's violations in one document, each as `rule: elements`. */
export async function axe(ctx: Page | Frame): Promise<string[]> {
  if ((await ctx.evaluate(() => typeof (window as { axe?: unknown }).axe)) === "undefined") await ctx.addScriptTag({ path: AXE });
  return ctx.evaluate((tags) => (window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe
    .run(document, { runOnly: tags })
    .then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)), TAGS);
}

/** Picks a size and waits for the fresh frame it loads. */
export async function pick(figure: Locator, size: Locator): Promise<Frame> {
  const frame = figure.locator("iframe");
  const loaded = frame.evaluate((f) => new Promise((r) => f.addEventListener("load", r, { once: true })));
  await size.click();
  await loaded;
  return (await (await frame.elementHandle())!.contentFrame())!;
}

/** Every problem with every prototype on the page; empty when they all pass. */
export async function checkPrototypes(page: Page): Promise<string[]> {
  const problems = (await axe(page)).map((v) => `page: ${v}`);
  const figures = page.locator("figure[data-prototype]");
  for (let i = 0; i < (await figures.count()); i++) {
    const figure = figures.nth(i);
    const title = await figure.locator(".proto-name").textContent();
    const sizes = figure.getByRole("radio");
    for (let j = 0; j < (await sizes.count()); j++) {
      const size = sizes.nth(j);
      const name = (await size.textContent())!;
      const where = `${title}, ${name}`;
      const frame = await pick(figure, size);
      const [w, h] = await size.evaluate((el: HTMLElement) => [Number(el.dataset.width), Number(el.dataset.height)]);
      const got = await frame.evaluate(() => [innerWidth, innerHeight]);
      if (got[0] !== w || got[1] !== h) problems.push(`${where}: the window is ${got.join("×")}`);
      problems.push(...(await axe(frame)).map((v) => `${where}: ${v}`));
      // Click every link at once: one that loads anything ends the frame's document, and the URL shows it.
      await frame.evaluate(() => document.querySelectorAll<HTMLElement>("a[href]").forEach((a) => a.click())).catch(() => {});
      if (frame.url() !== "about:srcdoc") problems.push(`${where}: a link loaded ${frame.url()} into the frame`);
    }
  }
  return problems;
}
