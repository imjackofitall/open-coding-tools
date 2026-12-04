import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { GET } from "./route";

const designKit = fileURLToPath(new URL("../../../../../../packages/design/kit/page.ts", import.meta.url));
const { renderPage } = await import(/* @vite-ignore */ designKit) as { renderPage: (source: string, options: { base: string }) => string };
const kitchen = vi.hoisted(() => ({ root: "" }));
vi.mock("../../../kitchen", async () => {
  // Vitest calls the configuration mock before initialising static imports.
  const { MENU_COMMAND, menuCommand } = await import("../../../../modules/board/work-items");
  return {
    commands: { [MENU_COMMAND]: menuCommand("plans") },
    config: { repo: kitchen, modules: ["board"] },
  };
});

const folder = () => path.join(kitchen.root, "plans", "menus");
const put = (name: string, text: string) => writeFile(path.join(folder(), name), text);
const request = (id: string, query = "") => GET(
  new Request(`http://localhost/api/menu/${encodeURIComponent(id)}${query}`),
  { params: Promise.resolve({ id }) },
);

beforeEach(async () => {
  kitchen.root = await mkdtemp(path.join(tmpdir(), "dashboard-menu-"));
  await mkdir(folder(), { recursive: true });
});
afterEach(async () => rm(kitchen.root, { recursive: true, force: true }));

const menu = (description: boolean, implementation: boolean) => `---
key: MEX001
title: Share patches as files
approvals: { description: ${description}, implementation: ${implementation} }
---

Let musicians share an exported patch.

## Implementation

Write the patch as a SysEx file.
`;

test.each([
  { description: true, implementation: true, label: "approved" },
  { description: true, implementation: false, label: "not approved" },
  { description: false, implementation: false, label: "locked" },
])("the same Menu tabs are served when Implementation is $label", async ({ description, implementation, label }) => {
  const source = menu(description, implementation);
  const rendered = renderPage(source, { base: folder() });
  await Promise.all([put("MEX001-export.md", source), put("MEX001-export.html", rendered)]);

  const [standalone, embedded] = await Promise.all([request("MEX001"), request("MEX001", "?embed=1")]);
  expect(standalone.status).toBe(200);
  expect(embedded.status).toBe(200);
  expect(await standalone.text()).toBe(rendered);
  const document = await embedded.text();
  expect(document).toContain("Let musicians share an exported patch.");
  expect(document).toContain(`aria-label="Description, ${description ? "approved" : "not approved"}"`);
  expect(document).toContain(`aria-label="Implementation, ${label}"`);
  expect(document.includes("Write the patch as a SysEx file.")).toBe(description);
});

test("only the embedded document can be framed, by its own origin without its origin privileges", async () => {
  const source = menu(true, true);
  await Promise.all([put("MEX001-export.md", source), put("MEX001-export.html", "<!doctype html><title>Menu</title>")]);
  const [standalone, embedded] = await Promise.all([request("MEX001"), request("MEX001", "?embed=1")]);
  expect(standalone.headers.get("Content-Security-Policy")).toMatch(/(?:^|; )frame-ancestors 'none'$/);
  const policy = embedded.headers.get("Content-Security-Policy");
  expect(policy).toMatch(/(?:^|; )frame-ancestors 'self'$/);
  expect(policy).toMatch(/(?:^|; )sandbox allow-scripts;/);
});

test("an embedded Menu with no literal rendered sibling names the missing document", async () => {
  await Promise.all([
    put("MEX001-export.md", menu(true, true)),
    put("MEX001-other.html", "<title>Wrong sibling</title>"),
  ]);
  const [standalone, embedded] = await Promise.all([request("MEX001"), request("MEX001", "?embed=1")]);
  expect(standalone.status).toBe(404);
  expect(embedded.status).toBe(404);
  const page = await embedded.text();
  expect(page).toContain("Menu MEX001 could not open");
  expect(page).not.toContain("Wrong sibling");
});
