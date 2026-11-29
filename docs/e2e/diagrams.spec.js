import { expect, test } from "@playwright/test";

// Every diagram on the site, in every scheme and mode, measured the way a reader meets it:
// labels inside their boxes, text big enough to read, text and lines that stand out from what
// they sit on. Each figure is also saved as a picture in test-results/ for a person to look at.

const pages = ["/", "/pstack/", "/pstack/mental-models/", "/pstack/automatic-mode/", "/jstack/", "/jstack/orchestrator/", "/jstack/interface/",
  "/jstack/where-to-cook/", "/jstack/executive-chef/", "/jstack/sous-chef/", "/jstack/diagrams/", "/jstack/dashboard/",
  "/jstack/adopting/", "/kitchens/", "/kitchens/mstack/", "/kitchens/psstack/"];
const looks = ["sketchbook-light", "sketchbook-dark", "classic-light", "classic-dark", "clean-light", "clean-dark",
  "sketchbook-light-phone", "classic-dark-phone"];

for (const look of looks) {
  test(`every diagram reads well in ${look}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const [scheme, mode, phone] = look.split("-");
    // Tall, so a long diagram is captured without the sticky header across it.
    await page.setViewportSize({ width: phone ? 390 : 1440, height: 2000 });
    const problems = [];
    let count = 0;
    for (const url of pages) {
      await page.goto(`${url}?scheme=${scheme}&mode=${mode}`);
      await page.evaluate(() => document.fonts.ready);
      const figures = page.locator("figure.diagram");
      const n = await figures.count();
      for (let i = 0; i < n; i++) {
        const figure = figures.nth(i);
        await figure.scrollIntoViewIfNeeded();
        const found = await figure.evaluate((fig) => {
          const out = [];
          const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 4).map(Number);
          const lum = ([r, g, b]) => {
            const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
          // The colour behind the figure: its own fill, else the page's.
          let ground = getComputedStyle(fig).backgroundColor;
          if (!rgb(ground)[3] && rgb(ground).length === 4) ground = getComputedStyle(document.body).backgroundColor;
          if (rgb(ground).length === 4 && rgb(ground)[3] === 0) ground = getComputedStyle(document.body).backgroundColor;
          const svg = fig.querySelector("svg");
          const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
          for (const label of svg.querySelectorAll("text")) {
            const size = parseFloat(getComputedStyle(label).fontSize) * scale;
            if (label.textContent.trim() && size < 11) out.push(`"${label.textContent.trim()}" renders at ${size.toFixed(1)}px`);
          }
          for (const node of svg.querySelectorAll(".pele-node, g[class*='node']")) {
            const box = node.querySelector(":scope > rect, :scope > path, :scope > polygon, :scope > circle");
            const text = node.querySelector(":scope > text");
            if (!box || !text || !text.textContent.trim()) continue;
            const b = box.getBoundingClientRect(), t = text.getBoundingClientRect();
            if (t.left < b.left - 1 || t.right > b.right + 1 || t.top < b.top - 1 || t.bottom > b.bottom + 1)
              out.push(`label "${text.textContent.trim()}" spills out of its box`);
            const fill = getComputedStyle(box).fill, ink = getComputedStyle(text).fill;
            const under = fill.startsWith("rgb") && rgb(fill)[3] !== 0 ? rgb(fill) : rgb(ground);
            if (ink.startsWith("rgb") && contrast(rgb(ink), under) < 4.5)
              out.push(`label "${text.textContent.trim()}" contrast ${contrast(rgb(ink), under).toFixed(2)} on its box`);
          }
          const edge = svg.querySelector(".pele-edges path, .pele-edge path, path[class*='edge'], line");
          if (edge) {
            const stroke = getComputedStyle(edge).stroke;
            if (stroke.startsWith("rgb") && contrast(rgb(stroke), rgb(ground)) < 3) out.push(`lines contrast ${contrast(rgb(stroke), rgb(ground)).toFixed(2)}`);
          }
          // A line drawn through an SVG filter vanishes when it is straight (its box has no width or
          // height), leaving only its arrowhead.
          for (const line of svg.querySelectorAll("path, line, polyline")) {
            const b = line.getBBox();
            if (getComputedStyle(line).filter !== "none" && (b.width === 0 || b.height === 0)) { out.push("a straight line is filtered away"); break; }
          }
          // A drawing wider than its box can be scrolled to, not cut off; the figure itself never
          // clips, so its frame (Sketchbook's pen line and shadow sit a little outside) stays whole.
          const box = fig.querySelector(".drawing");
          if (svg.getBoundingClientRect().width > box.clientWidth + 1 && getComputedStyle(box).overflowX !== "auto")
            out.push("drawing is wider than its box and cannot be scrolled");
          if (getComputedStyle(fig).overflow !== "visible") out.push("the figure clips its own frame");
          return out;
        });
        problems.push(...found.map((f) => `${url} #${i + 1}: ${f}`));
        // With a margin, so the frame's edges are in the picture.
        const b = await figure.boundingBox();
        await page.screenshot({ path: info.outputPath(`${url.replace(/\//g, "_") || "_"}-${i + 1}.png`),
          clip: { x: Math.max(0, b.x - 12), y: b.y - 12, width: b.width + 24, height: b.height + 24 } });
        count++;
      }
    }
    expect(count).toBeGreaterThan(30);
    expect(problems, problems.join("\n")).toEqual([]);
  });
}
