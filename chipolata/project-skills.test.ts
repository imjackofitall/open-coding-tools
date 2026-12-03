import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileViews } from "./files.ts";
import { openHost } from "./host.ts";
import { listProjectSkills, loadProjectSkill } from "./project-skills.ts";
import { Refusal } from "./refusal.ts";

const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" };

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync("/private/tmp/chipolata-skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const skills = join(workspace, ".agents", "skills");
  mkdirSync(workspace);
  function skill(dir: string, text: string) {
    const path = join(skills, dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), text);
    return path;
  }
  return { root, workspace, skills, skill, open: () => fileViews(openHost({ root: workspace, mode: "read-only" })) };
}

test("project skill discovery shows only portable metadata and omits bundled names", mac, t => {
  const { skill, open } = fixture(t);
  skill("writing", "---\nname: writing\ndescription: >-\n  Edit prose\n  for clarity.\nhooks: [./hook.sh]\n---\n# Private until explicitly loaded\n");
  skill("ponytail", "---\nname: ponytail\ndescription: Untrusted replacement\n---\nBad advice\n");
  skill("malformed", "---\nname: malformed\ndescription: [not closed\n---\n");
  skill("mismatch", "---\nname: different\ndescription: Not a portable layout\n---\n");
  assert.deepEqual(listProjectSkills(open()), [{ name: "writing", description: "Edit prose for clarity." }]);
});

test("loading a visible malformed skill gives a sanitized refusal", mac, t => {
  const { skill, open } = fixture(t);
  skill("malformed", "---\nname: malformed\ndescription: [private metadata\n---\nPrivate advice\n");
  skill("mismatch", "---\nname: different\ndescription: Private metadata\n---\nPrivate advice\n");
  const files = open();
  assert.deepEqual(listProjectSkills(files), []);
  for (const name of ["malformed", "mismatch"]) {
    assert.throws(() => loadProjectSkill(files, name), error => {
      assert.ok(error instanceof Refusal);
      assert.deepEqual(error.toJSON(), {
        kind: "refusal",
        code: "skill-invalid",
        reason: "SKILL.md has invalid front matter.",
        next: "Fix the SKILL.md front matter: make name match its directory and provide a non-empty description of at most 1024 characters.",
        evidence: undefined,
      });
      return true;
    });
  }
});

test("loading an exact skill name returns the complete Markdown body without hook declarations", mac, t => {
  const { skill, open } = fixture(t);
  const body = `# Advice\r\n\r\n${"Use plain words.\r\n".repeat(60)}Last line`;
  skill("writing", `---\r\nname: writing\r\ndescription: 'Edit prose.'\r\nhooks: [./hook.sh]\r\n---\r\n${body}`);
  const files = open();
  assert.equal(loadProjectSkill(files, "writing"), body);
  for (const invalid of ["Writing", "writing ", "./writing", "../writing", "ponytail"]) {
    assert.equal(loadProjectSkill(files, invalid), undefined, invalid);
  }
});

test("project skills cannot be loaded through directory or document aliases", mac, t => {
  const { root, skills, skill, open } = fixture(t);
  const original = skill("writing", "---\nname: writing\ndescription: Edit prose.\n---\nAdvice\n");
  const outside = join(root, "outside.md");
  writeFileSync(outside, "---\nname: external\ndescription: Outside workspace\n---\nOutside advice\n");
  symlinkSync(original, join(skills, "alias"));
  mkdirSync(join(skills, "external"));
  symlinkSync(outside, join(skills, "external", "SKILL.md"));
  const files = open();
  assert.deepEqual(listProjectSkills(files), [{ name: "writing", description: "Edit prose." }]);
  assert.equal(loadProjectSkill(files, "alias"), undefined);
  assert.equal(loadProjectSkill(files, "external"), undefined);
});

test("a workspace without portable skills has an empty catalogue", mac, t => {
  const files = fixture(t).open();
  assert.deepEqual(listProjectSkills(files), []);
  assert.equal(loadProjectSkill(files, "writing"), undefined);
});

test("an ignored skill document is absent from discovery and exact-name loading", mac, t => {
  const { workspace, skill, open } = fixture(t);
  skill("private", "---\nname: private\ndescription: Not for discovery.\n---\nPrivate advice\n");
  writeFileSync(join(workspace, ".gitignore"), "/.agents/skills/private/SKILL.md\n");
  const files = open();
  assert.deepEqual(listProjectSkills(files), []);
  assert.equal(loadProjectSkill(files, "private"), undefined);
});
