// The OCT display on a throwaway kitchen, using real cards, trail rows and measure.ts output.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect as baseExpect, test } from "@playwright/test";
import { serialiseCard } from "../core/cards/card";

const expect = baseExpect.configure({ timeout: 20_000 });

const app = path.resolve(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "health-e2e-"));
let server: ChildProcess | undefined;
let url = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const day = 24 * 3_600_000;
  const now = Date.now();
  const ts = (daysAgo: number, hours = 0) => new Date(now - daysAgo * day + hours * 3_600_000).toISOString().replace(/\.\d+Z$/, "+00:00");
  const put = (rel: string, lines: string[]) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), lines.join("\n") + "\n");
  };
  put("kitchen.config", ["[paths.shared]", 'trail = "work/trail"', 'faults = "work/faults.tsv"', 'todos = "work/todos"']);
  put("work/todos/coordinator.json", [
    JSON.stringify({
      name: "coordinator",
      phases: [{ name: "Wave 2", tasks: [{ content: "Land the health tab", status: "in_progress" }, { content: "Brief the next wave", status: "pending" }, { content: "Read the trail", status: "completed" }] }],
    }),
  ]);
  // Wave 1 four days ago with two chef corrections, wave 2 two days ago with one.
  put("work/trail/order.tsv", [
    "ts\tphase\tdecision\twhy\tevidence\tresult\tslice",
    `${ts(4)}\tplan\tone slice, X1\tF1 and F2 corrected the plan\tplans/order.md\tdone\t`,
    `${ts(4, 14)}\tintegrate\tlanded\t\t\tdone\tX1`,
    `${ts(2)}\topen\twave 2\tF3 corrected the brief\tplans/order.md\tdone\t`,
    `${ts(2, 2)}\tlane\tIndependent check\t\t\tISSUES\tX2`,
    `${ts(2, 5)}\tintegrate\tlanded\t\t\tdone\tX2`,
    `${ts(2, 7)}\tintegrate\tlanded\t\t\tdone\tX3`,
    `${ts(2, 8)}\topen\tTry the task again\t\t\tdone\tX3`,
  ]);
  put("work/faults.tsv", [
    "id\tdate\tsource\tcause\tstation\tfault\tchange",
    ...["F1", "F2", "F3"].map((id) => `${id}\t2026-11-01\tchef\tguessed-the-chef\tX1\tguessed what the chef meant\t`),
  ]);
  for (const [n, ready, updated] of [[1, ts(4, 2), ts(4, 14)], [2, ts(2, 1), ts(2, 5)], [3, ts(2, 1), ts(2, 7)]] as const) {
    const id = `X-${n}`;
    put(`.plans/studio/cards/${id}.md`, [serialiseCard({
      id, file: "", title: `Task ${n}`, area: "studio", status: "review", owner: "Ben", agent: "cook-1",
      created: ready, updated, archived: null, priority: null, estimate: null, suggestions: [], body: "",
      log: [{ at: ready, by: "Ben", text: "moved to ready" }],
      acceptance: n === 3 ? [] : [{
        id: "a1", text: "The same check", how: "look", command: null, verified: null,
        claim: { at: updated, by: "cook-1", result: "pass", evidence: "work/faults.tsv", note: null },
      }],
    })]);
  }
  const passed = ".scratch/orchestration/events/X2.json";
  put(passed, ['{"result":"pass"}']);
  fs.utimesSync(path.join(root, passed), new Date(ts(2, 1)), new Date(ts(2, 1)));
  put("src/unattributed.ts", ["export const version = 1;"]);
  // measure.ts runs from the kitchen's root as `node jstack/executive-chef/measure.ts`, and reads its git log.
  fs.symlinkSync(path.resolve(app, ".."), path.join(root, "jstack"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: root });
  git("init", "-q");
  git("add", "kitchen.config", "work");
  git("commit", "-qm", "the throwaway kitchen");
  git("add", "src");
  git("commit", "-qm", "an unattributed change");

  // A free port: the system's pick for a listener closed at once.
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  const env: NodeJS.ProcessEnv = { ...process.env, DASH_ROOT: root, DASH_PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" };
  delete env.NEXT_PUBLIC_DASH_SAMPLE;
  // Its own events folder, never the kitchen this test runs in.
  delete env.COOK_ORCH;
  server = spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(port)], { cwd: app, env, stdio: "ignore", detached: true });
  url = `http://127.0.0.1:${port}/`;
  for (const until = Date.now() + 150_000; Date.now() < until; await new Promise((r) => setTimeout(r, 500))) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
  }
  throw new Error(`next dev did not answer on ${url}`);
});

test.afterAll(() => {
  if (server?.pid) process.kill(-server.pid);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the health tab opens first with a verdict line, at least six numbers with arrows and what needs the chef on one screen", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 2088, height: 1680 });
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Health", { timeout: 90_000 });
  await expect(page.locator(".health-verdict")).toHaveText(/^open-coding-tools (is working|needs you)/, { timeout: 60_000 });
  expect(await page.locator("[data-metric]").count()).toBeGreaterThanOrEqual(6);
  await expect(page.locator('[data-metric="chef_corrections"]')).toHaveAttribute("data-trend", "better");
  await expect(page.locator(".health-needs")).toBeInViewport({ ratio: 1 });
  // The executive chef's open items only, in progress first, each with its phase; the done one is left out.
  const doing = page.locator(".health-side");
  await expect(doing).toBeInViewport({ ratio: 1 });
  await expect(doing.locator("li")).toHaveText(["Doing Land the health tab Wave 2", "Next Brief the next wave Wave 2"]);
  await page.screenshot({ path: test.info().outputPath("health.png") });
});

test("start to finish compares median hours from the real measurement, not the number of landings", async ({ page }) => {
  await page.goto(url);
  const finish = page.getByRole("region", { name: "Start to finish per task" });
  const hours = finish.getByRole("listitem").filter({ hasText: "Ready to landed" });
  await expect(hours).toContainText("5 h");
  await expect(hours).toContainText("wave 1: 12 h");
  await expect(hours).toContainText("better");
  await expect(finish).toContainText("2 cards landed in wave 2");
});

test("specific asks are visible next to the verdict and before the metrics", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1680 });
  await page.goto(url);
  const ask = page.getByRole("listitem").filter({ hasText: "Review checks that failed after the cook’s pass" });
  await expect(ask).toBeInViewport({ ratio: 1 });
  expect((await ask.boundingBox())!.y).toBeLessThan((await page.getByRole("heading", { name: "Start to finish per task" }).boundingBox())!.y);
});

test("counts are in plain words and the commit range explains why it has no trend", async ({ page }) => {
  await page.goto(url);
  await expect(page.getByText("1 check failed after the cook’s pass", { exact: true })).toBeVisible();
  await expect(page.getByText("50% of landed cards needed rework", { exact: true })).toBeVisible();
  await expect(page.getByText("No comparison: some commits can’t be attributed.", { exact: true })).toBeVisible();
});

test("Verify from a card opens that card, not a newer claim with the same check", async ({ page }) => {
  await page.goto(`${url}#board/X-1`);
  await page.getByRole("dialog").getByRole("link", { name: "Verify" }).click();
  await expect(page.getByRole("combobox", { name: "Card", exact: true })).toHaveValue("X-1");
  await page.getByRole("navigation", { name: "Modules" }).getByRole("link", { name: /^Verify/ }).click();
  await expect(page.getByRole("combobox", { name: "Card", exact: true })).toHaveValue("");
});

test("the sidebar leads with Health, Board and Verify without dropping existing tabs", async ({ page }) => {
  await page.goto(url);
  const names = page.getByRole("navigation", { name: "Modules" }).locator(".name");
  await expect(names).toHaveText(["Health", "Board", "Verify", "Overview", "Trail", "Faults", "Git", "DORA", "Machine"]);
});

test("Health actions fit the paper on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  const asks = page.locator(".health-needs li");
  await expect(asks.first()).toBeVisible();
  const right = await page.locator("main .sheet").evaluate((el) => el.getBoundingClientRect().right);
  for (const ask of await asks.all()) {
    const box = (await ask.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(right);
  }
});

test("Board shows the full Before and After comparison without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 2088, height: 1600 });
  await page.goto(`${url}#board`);
  const table = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "After", exact: true }) });
  await expect(table).toBeVisible();
  const side = await page.getByRole("complementary", { name: "In the kitchen" }).boundingBox();
  const box = (await table.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(side!.x + side!.width);
});

test("Tab reaches a collapsed Verify check and Enter opens its evidence", async ({ page }) => {
  await page.goto(`${url}#verify`);
  const first = page.getByRole("button", { name: /X-2.*The same check/ });
  const next = page.getByRole("button", { name: /X-1.*The same check/ });
  await expect(next).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("combobox", { name: "Card", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  for (const _ of [1, 2, 3]) await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(next).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("k");
  await expect(first).toHaveAttribute("aria-expanded", "true");
});
