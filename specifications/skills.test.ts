// Run: bun test ./specifications/skills.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { frontMatter } from "../packages/design/kit/header.ts";
import { discoverSkills, renderSkillsCatalogue, renderSkillSheet, skillsSidebarView } from "./skills.ts";

const repo = path.resolve(import.meta.dirname, "..");

test("discoverSkills reads the explicit skill manifest, flags manual-only and bundles", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-skills-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));

  const write = (rel: string, content: string) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };

  write(".agents/skills/plain/SKILL.md", "---\nname: plain\ndescription: Manual prompt without H1.\ndisable-model-invocation: true\n---\n\nJust body text.\n");
  write(".agents/skills/excluded/SKILL.md", "---\nname: excluded\ndescription: Not listed.\n---\n\n# Excluded\n");
  write("jstack/executive-chef/SKILL.md", "---\nname: executive-chef\ndescription: Chef skill.\n---\n\n# Executive chef\n\n## Playbooks\n\nRun them.\n");
  write("jstack/executive-chef/playbooks/release.md", "# Release\n");
  write("jstack/executive-chef/ignore.ts", "export const x = 1;\n");

  const skills = discoverSkills(dir, path.join(dir, "specifications"), [
    ".agents/skills/plain/SKILL.md",
    "jstack/executive-chef/SKILL.md",
  ]);
  assert.equal(skills.length, 2);
  assert.equal(skills.some((s) => s.name === "excluded"), false);

  const plain = skills.find((s) => s.name === "plain")!;
  assert.equal(plain.title, "plain");
  assert.equal(plain.hasH1, false);
  assert.equal(plain.manualOnly, true);
  assert.match(plain.stripped, /Just body text\./);

  const chef = skills.find((s) => s.name === "executive-chef")!;
  assert.deepEqual(chef.bundle.map((b) => b.name), ["SKILL.md", "playbooks/"]);

  const catalogue = renderSkillsCatalogue(skills);
  assert.ok(catalogue.includes('href="#spec-skills-plain"'));
  assert.ok(catalogue.includes("Manual only"));
  assert.ok(!catalogue.includes("Repo skills"));

  const plainSheet = renderSkillSheet(plain, {
    indexId: "spec-README",
    ownerId: "spec-skills",
    ownerTitle: "Skills",
    rewriteLinks: (h) => h,
  });
  assert.equal(plainSheet.nav, false);
  assert.ok(plainSheet.html.includes('data-nav-owner="spec-skills"'));
  assert.ok(plainSheet.html.includes("Bundle files"));
  assert.ok(plainSheet.html.includes("Raw SKILL.md"));

  const view = skillsSidebarView(skills, "spec-skills", "Skills");
  assert.equal(view.overviewHref, "#spec-skills");
  assert.deepEqual(view.groups.map((g) => g.name), ["Shipped jstack skills"]);
  assert.equal(view.groups[0].items.every((i) => i.tag === undefined), true);
});

test("skills/README.md manifest lists shipped jstack skills without magazine-feature or duplicates", () => {
  const { data } = frontMatter(fs.readFileSync(path.join(repo, "specifications/skills/README.md"), "utf8"));
  const manifest = Array.isArray(data.skills) ? data.skills.map(String) : [];
  const skills = discoverSkills(repo, path.join(repo, "specifications"), manifest);
  assert.ok(skills.some((s) => s.relPath === ".agents/skills/delete-comment/SKILL.md"));
  assert.ok(skills.some((s) => s.relPath === "jstack/executive-chef/SKILL.md"));
  assert.equal(skills.some((s) => s.name === "magazine-feature"), false);
  assert.equal(new Set(skills.map((s) => s.name)).size, skills.length);
  assert.equal(new Set(skills.map((s) => s.id)).size, skills.length);
});
