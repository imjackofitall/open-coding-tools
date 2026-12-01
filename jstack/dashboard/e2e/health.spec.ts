// The Health tab as the chef glances at it on his 2088 x 1680 board, on a throwaway kitchen of its own: this repo's
// display (no sample flag) run by `next dev` on a temporary root with a trail of two waves, a fault log and the
// coordinator's to-do list, so it needs no build and holds with or without e2e/playwright.config.ts. A verdict line
// first, every number measure.ts reports as a card, and what needs the chef, all on the first screen; and the Agents
// page this display wires beside it shows the to-do list's open items.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

const app = path.resolve(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "health-e2e-"));
let server: ChildProcess | undefined;
let url = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const day = 24 * 3_600_000;
  const ts = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString().replace(/\.\d+Z$/, "+00:00");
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
    `${ts(2)}\topen\twave 2\tF3 corrected the brief\tplans/order.md\tdone\t`,
  ]);
  put("work/faults.tsv", [
    "id\tdate\tsource\tcause\tstation\tfault\tchange",
    ...["F1", "F2", "F3"].map((id) => `${id}\t2026-11-01\tchef\tguessed-the-chef\tX1\tguessed what the chef meant\t`),
  ]);
  // measure.ts runs from the kitchen's root as `node jstack/executive-chef/measure.ts`, and reads its git log.
  fs.symlinkSync(path.resolve(app, ".."), path.join(root, "jstack"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: root });
  git("init", "-q");
  git("add", "kitchen.config", "work");
  git("commit", "-qm", "the throwaway kitchen");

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
  await page.screenshot({ path: test.info().outputPath("health.png") });
});

test("the Agents page shows the coordinator's open to-dos from work/todos", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${url}#agents`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agents", { timeout: 90_000 });
  const list = page.locator("section", { has: page.locator("#todos-coordinator") });
  await expect(list).toContainText("Land the health tab", { timeout: 60_000 });
  await expect(list).toContainText("Brief the next wave");
});
