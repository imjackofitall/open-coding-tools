// The display as the chef meets it: it loads, keys switch modules, a dropped stream says
// Reconnecting, nothing is asked of another server, and it reads in light, dark and on a phone.
import { expect, test, type Page } from "@playwright/test";

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("loads, switches by key, says Reconnecting, stays local, reads in light, dark and on a phone", async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const away: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith("http") && u.origin !== origin) away.push(r.url());
  });
  const live = page.locator("header .live");
  const h1 = page.getByRole("heading", { level: 1 });

  // The sample kitchen lists board, overview, cooks, git, machine, then ci, which has no module.
  await page.goto("/");
  await expect(h1).toHaveText("Board (sample)");
  await expect(live).toHaveText("Live");

  await test.step("keys switch modules, and a listed module with no code says so", async () => {
    await page.keyboard.press("5");
    await expect(h1).toHaveText("Machine");
    await expect(page.locator("main")).toContainText(/Cores|sysctl/);
    await page.keyboard.press("6");
    await expect(h1).toHaveText("CI");
    await expect(page.locator("main .missing")).toContainText("no module has that id");
    expect(new URL(page.url()).hash).toBe("#ci");
    await page.keyboard.press("1");
    await expect(h1).toHaveText("Board (sample)");
  });

  await test.step("a dropped stream shows Reconnecting, never Live, and recovers", async () => {
    await context.setOffline(true);
    await expect(live).toContainText("Reconnecting");
    await context.setOffline(false);
    await expect(live).toHaveText("Live");
  });

  await test.step("light and dark, desktop and a 390 px phone, with no sideways scrolling", async () => {
    const seen: string[] = [];
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 1280, height: 800 });
      seen.push(await background(page));
      await page.screenshot({ path: test.info().outputPath(`desktop-${colorScheme}.png`) });
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await fits(page), `${colorScheme} phone scrolls sideways`).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`phone-${colorScheme}.png`), fullPage: true });
    }
    expect(seen[0], "dark mode changed nothing").not.toBe(seen[1]);
    // Every module on the phone, with its data in (a wide table must scroll inside its sheet).
    for (const key of ["2", "3", "4", "5", "6"]) {
      await page.keyboard.press(key);
      await expect(page.locator("main .sheet > :not(.empty)").first()).toBeVisible();
      expect(await fits(page), `module ${key} on a phone scrolls sideways`).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`phone-module-${key}.png`), fullPage: true });
    }
    await page.keyboard.press("1");
  });

  expect(away, "requests to another origin").toEqual([]);
});

test("trail time on one line at the board’s size and on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await page.goto("/#trail");
  const times = page.locator("main time");
  // The first sample can arrive after Trail's five-second refresh.
  await expect(times.first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);

  for (const width of [2088, 390]) {
    await page.setViewportSize({ width, height: 1680 });
    const wrapped = await times.evaluateAll((cells) => cells.flatMap((time) => {
      const range = document.createRange();
      range.selectNodeContents(time);
      const lines = new Set(Array.from(range.getClientRects(), (rect) => rect.top));
      return lines.size === 1 ? [] : [time.textContent];
    }));
    expect(wrapped, `${width}px viewport`).toEqual([]);
    expect(await fits(page), `${width}px viewport scrolls sideways`).toBe(true);
  }
});

test("a request from another site is refused before any route runs", async ({ request }) => {
  const r = await request.get("/api/stream?module=machine", { headers: { origin: "http://evil.example" } });
  expect(r.status()).toBe(403);
  expect(await r.json()).toEqual({ ok: false, why: "not from the display" });
});

test("R-PPUI-11 shows a module the kitchen shows alone, and answers 404 for any other", async ({ request }) => {
  expect((await request.get("/embed/board")).status()).toBe(200);
  expect((await request.get("/embed/nope")).status()).toBe(404);
  expect((await request.head("/embed/nope")).status()).toBe(404);
});
