import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { desktop, pages, phone } from "./pages.js";

// Chipolata, jstack's dog, hidden across the docs as small easter eggs. Each egg keeps her rules
// (jstack/mascot/README.md) and none is in the way of reading: decoration only, after the words
// it sits by, never crowding them. Each test walks every view and lists every place that fails.

const svgDir = path.resolve(import.meta.dirname, "../../jstack/mascot/svg");
const poses = ["sitting", "trotting", "sniffing", "asleep", "tail-going", "ears-flat"];
// Each pose's viewBox width and height, to check it is scaled whole.
const boxes = Object.fromEntries(poses.map((pose) => {
  const [, , w, h] = fs.readFileSync(path.join(svgDir, `${pose}.svg`), "utf8").match(/viewBox="([^"]+)"/)[1].split(" ").map(Number);
  return [pose, { w, h }];
}));
// The head is the same in every pose: 30 units tall, drawn at 1.15. Its height is her clear space.
const HEAD = 30 * 1.15;
// The README's palette, all Sketchbook tokens.
const palette = ["#26313D", "#FBD1A2", "#0A0E14", "#FBF9F1", "#76818D", "#A6B0BA", "#F6B8C7", "#E8D9BC", "#E6E1CF", "#A6D3EF", "#F0E49B"];

// What one view shows of the dog: its eggs, the rules of hers they break, and what they put in the way of reading.
function look({ boxes, HEAD, poses }) {
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const imgs = [...document.querySelectorAll("img[src*='/assets/chipolata/']")].filter(shown);
  const drawn = [...document.querySelectorAll("svg > title")].filter((t) => /^Chipolata/.test(t.textContent)).map((t) => t.parentElement).filter(shown);
  const rules = imgs.length + drawn.length > 1 ? [`${imgs.length + drawn.length} dogs in one view`] : [], way = [];
  const main = document.querySelector("main");
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    if (!/\S/.test(node.data) || !shown(node.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) texts.push({ node, r });
  }
  const marks = [...document.querySelectorAll("body *")].filter(shown).filter((el) => {
    if (/^(IMG|svg|HR|INPUT|BUTTON|SELECT|TEXTAREA|VIDEO|CANVAS)$/.test(el.tagName)) return true;
    const s = getComputedStyle(el);
    return ["Top", "Right", "Bottom", "Left"].some((side) => s[`border${side}Style`] !== "none" && parseFloat(s[`border${side}Width`]) > 0);
  });
  const eggs = [];
  for (const dog of imgs) {
    const pose = dog.getAttribute("src").match(/^\/assets\/chipolata\/([a-z-]+)\.svg$/)?.[1];
    if (!poses.includes(pose)) { rules.push(`${dog.getAttribute("src")} is not one of her poses`); continue; }
    eggs.push(pose);
    const r = dog.getBoundingClientRect(), s = getComputedStyle(dog);
    // Decoration: nothing for a screen reader, never a tab stop, no caption.
    if (dog.getAttribute("alt") !== "" || dog.hasAttribute("aria-label") || dog.hasAttribute("title")) rules.push(`${pose}: has words for a screen reader`);
    if (dog.closest("a, button, [tabindex], figure")) rules.push(`${pose}: sits in a link, a tab stop or a figure`);
    // Sizes, never stretched, never recoloured, mirrored or turned.
    if (r.width < 96) rules.push(`${pose}: ${r.width}px wide, under 96px`);
    const { w, h } = boxes[pose];
    if (Math.abs(r.width / r.height - w / h) > 0.01) rules.push(`${pose}: stretched, ${r.width}x${r.height} for a ${w}x${h} drawing`);
    for (const prop of ["transform", "filter", "rotate", "scale"]) if (s[prop] !== "none") rules.push(`${pose}: ${prop} is ${s[prop]}`);
    if (s.opacity !== "1" || s.mixBlendMode !== "normal") rules.push(`${pose}: faded or blended`);
    // Clear space: a head's height on every side holds no words and no other mark.
    const head = HEAD * r.width / w;
    const clear = { left: r.left - head, right: r.right + head, top: r.top - head, bottom: r.bottom + head };
    const hits = (b) => b.width > 0 && b.height > 0 && b.left < clear.right && b.right > clear.left && b.top < clear.bottom && b.bottom > clear.top;
    for (const { node, r: b } of texts) if (hits(b)) rules.push(`${pose}: crowded by "${node.data.trim().slice(0, 30)}"`);
    for (const el of marks) if (el !== dog && !el.contains(dog) && hits(el.getBoundingClientRect())) rules.push(`${pose}: crowded by <${el.tagName.toLowerCase()} class="${el.className.baseVal ?? el.className}">`);
    // Out of the way: every word on the page, save the dog's own line and the foot, ends above it.
    const own = dog.parentElement === main ? null : dog.parentElement;
    for (const { node, r: b } of texts)
      if (main.contains(node) && !node.parentElement.closest(".foot") && !own?.contains(node) && b.bottom > r.top)
        way.push(`${pose}: "${node.data.trim().slice(0, 30)}" comes after the dog`);
  }
  return { eggs, rules, way };
}

// Every view a reader can land on: each page, the 404, and the glossary when a search matches nothing.
async function walk(page, theme, size) {
  const [scheme, mode] = theme.split("-");
  await page.setViewportSize(size);
  const found = { eggs: [], rules: [], way: [] };
  const visit = async (view) => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    const seen = await page.evaluate(look, { boxes, HEAD, poses });
    for (const key in found) found[key].push(...seen[key].map((p) => `${view}: ${p}`));
  };
  for (const url of [...pages, "/404.html"]) {
    await page.goto(`${url}?scheme=${scheme}&mode=${mode}`);
    await visit(url);
    if (url !== "/glossary/") continue;
    await page.getByRole("searchbox").fill("zzzz-no-such-term");
    await visit("/glossary/ (a search that matches nothing)");
  }
  return found;
}

test("at least eight eggs are hidden across the docs", async ({ page }) => {
  const { eggs } = await walk(page, "sketchbook-light", desktop);
  expect(eggs.length, `eggs found:\n${eggs.join("\n")}`).toBeGreaterThanOrEqual(8);
});

for (const [theme, size] of [["sketchbook-light", desktop], ["sketchbook-dark", desktop], ["classic-dark", desktop], ["sketchbook-light", phone]]) {
  const on = `${theme} on a ${size === phone ? "phone" : "desktop"}`;
  test(`every egg keeps her rules, ${on}`, async ({ page }) => {
    const { rules } = await walk(page, theme, size);
    expect(rules, rules.join("\n")).toEqual([]);
  });

  test(`no egg is in the way of reading, ${on}`, async ({ page }) => {
    const { way } = await walk(page, theme, size);
    expect(way, way.join("\n")).toEqual([]);
  });
}

test("on paper every page prints one dog, its own or the sitting one", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  const problems = [];
  for (const url of [...pages, "/404.html"]) {
    await page.goto(url);
    const count = await page.evaluate(() => {
      const shown = (el) => el.getClientRects().length > 0;
      return [...document.querySelectorAll("img[src*='/assets/chipolata/']")].filter(shown).length
        + [...document.querySelectorAll("svg > title")].filter((t) => /^Chipolata/.test(t.textContent) && shown(t.parentElement)).length;
    });
    if (count !== 1) problems.push(`${url}: ${count} dogs on paper`);
  }
  expect(problems, problems.join("\n")).toEqual([]);
});

test("the browser tab shows her favicons", async ({ page, request }) => {
  await page.goto("/");
  const icons = await page.locator("link[rel=icon]").evaluateAll((links) => links.map((l) => l.getAttribute("href")));
  expect(icons).toEqual(["/assets/chipolata/favicon-32.svg", "/assets/chipolata/favicon-16.svg"]);
  for (const href of icons) expect((await request.get(href)).ok(), href).toBe(true);
});

test("the trotting dog trots on hover under three changes a second, and holds still under reduced motion", async ({ page }) => {
  await page.goto("/jstack/executive-chef/");
  const dog = page.locator("main > img.dog[data-pose=trotting]");
  await dog.hover();
  const durations = await dog.evaluate((el) => el.getAnimations().map((a) => a.effect.getComputedTiming().duration));
  expect(durations.length).toBe(1);
  // Two changes a cycle: up at half way, down at the end.
  expect(2 / (durations[0] / 1000)).toBeLessThanOrEqual(3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.mouse.move(0, 0);
  await dog.hover();
  expect(await dog.evaluate((el) => el.getAnimations().length)).toBe(0);
});

test("every pose is served as drawn, in her palette, with no words", async ({ request }) => {
  for (const pose of poses) {
    const source = fs.readFileSync(path.join(svgDir, `${pose}.svg`), "utf8");
    expect(await (await request.get(`/assets/chipolata/${pose}.svg`)).text(), `${pose} served unchanged`).toBe(source);
    const off = [...new Set(source.match(/#[0-9A-Fa-f]{3,8}\b/g))].filter((hex) => !palette.includes(hex.toUpperCase()));
    expect(off, `${pose}: colours off her palette`).toEqual([]);
    expect(source, `${pose}: words in the drawing`).not.toMatch(/<text\b/);
  }
});

test("the Markdown twins leave the eggs out", async ({ page, request }) => {
  const problems = [];
  for (const url of pages) {
    await page.goto(url);
    const twin = await page.locator(".foot a").first().getAttribute("href");
    const md = await (await request.get(twin)).text();
    if (/\/assets\/chipolata\/|\{%\s*dog/.test(md)) problems.push(`${twin} holds a dog`);
  }
  expect(problems, problems.join("\n")).toEqual([]);
});
