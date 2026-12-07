import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { newSeed, publicOf, signOwner, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { parseMenu } from "../dashboard/modules/board/work-items.ts";
import { prepareSpecCard } from "./spec-card-admission.ts";
import { approveSpecCard } from "./spec-card-owner.ts";

const publish = path.join(import.meta.dirname, "spec-card-publish.ts");
const jstack = path.resolve(import.meta.dirname, "../cli/jstack.ts");
const outcome = "A new reader can find the command that checks this project in README.md.";
const requirement = "REQ-PILOT-001";
const proposal = {
  menu: "MPC001", item: "document-the-check", title: "Document the project check",
  words: "Add the verification command to README.md so a new contributor can run the project check without looking through scripts.",
  checkText: "README names the verification command.",
};
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv, timeout: 5_000 });
  assert.equal(r.status, 0, r.stderr || `${args.join(" ")}: ${r.error}`);
  return r.stdout.trim();
}

function pilot(t: TestContext, keep = false, approved = outcome) {
  const scratch = path.resolve(import.meta.dirname, "../../.scratch");
  if (keep) fs.mkdirSync(scratch, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(keep ? scratch : os.tmpdir(), "spec-card-pilot-")));
  t.after(() => { if (!keep) fs.rmSync(root, { recursive: true, force: true }); });
  const code = path.join(root, "code"), plans = path.join(root, "private-plans");
  for (const dir of [code, plans]) {
    fs.mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main", "--template=");
    git(dir, "config", "user.name", "Pilot checkout owner");
    git(dir, "config", "user.email", "spec-card-pilot@example.test");
    git(dir, "config", "commit.gpgSign", "false");
    git(dir, "config", "core.hooksPath", ".git/hooks");
  }
  const spec = "specifications/project.md";
  const specFile = path.join(code, spec);
  fs.mkdirSync(path.dirname(specFile));
  const specText = (heading: string, text: string) => `# Pilot project\n\n## ${heading}\nRequirement: ${requirement}\n\n${text}\n`;
  fs.writeFileSync(specFile, specText("Verification", approved));
  fs.writeFileSync(path.join(code, "README.md"), "# Pilot project\n");
  fs.writeFileSync(path.join(code, "check"), `#!/bin/sh\nset -eu\ngrep -Fx 'Requirement: ${requirement}' specifications/project.md\n`, { mode: 0o755 });
  git(code, "add", "--", spec, "README.md", "check");
  git(code, "commit", "-qm", "Record the pilot requirement");
  const revision = git(code, "rev-parse", "HEAD");
  fs.mkdirSync(path.join(plans, ".plans/pilot/cards"), { recursive: true });
  fs.mkdirSync(path.join(plans, ".plans/menus"));
  fs.writeFileSync(path.join(plans, ".plans/pilot/README.md"), "---\ntitle: Pilot\nprefix: PIL\n---\n");
  git(plans, "add", "--", ".plans/pilot/README.md");
  git(plans, "commit", "-qm", "Configure the private pilot board");
  const owner = newSeed();
  writeOwnerPublic(code, publicOf(owner)!);
  const checkout = { project: "pilot", code, plans, ref: "refs/heads/main", spec, requirement, check: "grep -Fx 'Run ./check to verify the project.' README.md" };
  const prepared = prepareSpecCard(checkout);
  assert.equal(prepared.revision, revision);
  approveSpecCard(checkout, prepared.digest, ({ checkoutPayload, outcomePayload }) => ({
    checkout: signOwner(owner, "spec-card-checkout", "", sha(checkoutPayload)),
    outcome: signOwner(owner, "spec-card-outcome", "", sha(outcomePayload)),
  }));
  const grantFile = path.join(code, ".git/jstack/spec-card-checkout.json");
  const outcomeFile = path.join(code, ".git/jstack/spec-card-outcome.json");
  const request = path.join(plans, "proposal.json");
  fs.writeFileSync(request, JSON.stringify(proposal));
  const run = () => spawnSync(process.execPath, ["--no-install", "--no-env-file", publish, code, "pilot", request], { cwd: root, env: gitEnv, encoding: "utf8", timeout: 10_000 });
  const board = (...args: string[]) => {
    const result = spawnSync(process.execPath, ["--no-install", "--no-env-file", jstack, "card", ...args, "--kitchen", plans, "--json"], { cwd: root, env: gitEnv, encoding: "utf8", timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout).data;
  };
  return { root, code, plans, specFile, specText, grantFile, outcomeFile, run, board };
}

test("neither owner decision alone can create a card on the private board", (t) => {
  const p = pilot(t);
  for (const file of [p.grantFile, p.outcomeFile]) {
    fs.renameSync(file, `${file}.held`);
    const result = p.run();
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stderr, /grant|checkout|approval|outcome/i);
    assert.deepEqual(p.board("list").cards, []);
    fs.renameSync(`${file}.held`, file);
  }
});

test("a changed signed plans binding is refused", (t) => {
  const p = pilot(t);
  const grant = JSON.parse(fs.readFileSync(p.grantFile, "utf8"));
  grant.payload = JSON.stringify({ ...JSON.parse(grant.payload), plans: p.code });
  fs.writeFileSync(p.grantFile, JSON.stringify(grant));
  const result = p.run();
  assert.equal(result.status, 3, result.stderr || result.stdout);
  assert.match(result.stderr, /signature|signed|owner/i);
  assert.deepEqual(p.board("list").cards, []);
});

test("an expanded requirement does not inherit approval", (t) => {
  const p = pilot(t);
  fs.writeFileSync(p.specFile, p.specText("Verification", `${outcome}\n\nAlso upload the report.`));
  git(p.code, "commit", "-qam", "Expand the requirement");
  const result = p.run();
  assert.equal(result.status, 3, result.stdout || result.stderr);
  assert.match(result.stderr, /requirement|approval|outcome|digest/i);
  assert.deepEqual(p.board("list").cards, []);
});

test("a heading in a comment cannot hide changed requirement text", (t) => {
  const approved = `${outcome}\n\n<!--\n## Notes to author\n\`\`\`\n-->\n\nUse the local test command.\n\n## Other work\n\nKeep the release notes brief.`;
  const p = pilot(t, false, approved);
  const unrelated = approved.replace("Keep the release notes brief", "Credit contributors in the release notes");
  fs.writeFileSync(p.specFile, p.specText("Verification", unrelated));
  git(p.code, "commit", "-qam", "Update an unrelated section");
  const original = p.run();
  assert.equal(original.status, 0, original.stderr || original.stdout);
  fs.writeFileSync(p.specFile, p.specText("Verification", unrelated.replace("local test command", "release upload command")));
  git(p.code, "commit", "-qam", "Change visible outcome after comment");
  const result = p.run();
  assert.equal(result.status, 3, result.stderr || result.stdout);
  assert.match(result.stderr, /requirement|approval|outcome/i);
  assert.deepEqual(p.board("list").cards.map(({ id }: { id: string }) => id), ["PIL-1"]);
});

test("an ignored card path leaves no uncommitted card behind", (t) => {
  const p = pilot(t);
  fs.mkdirSync(path.join(p.plans, ".git/info"), { recursive: true });
  fs.writeFileSync(path.join(p.plans, ".git/info/exclude"), "/.plans/pilot/cards/*.md\n");
  const result = p.run();
  assert.equal(result.status, 3, result.stderr || result.stdout);
  assert.match(result.stderr, /ignores|ignored/i);
  assert.deepEqual(p.board("list").cards, []);
});

test("another card area cannot acquire a colliding ID through the one-area pilot", (t) => {
  const p = pilot(t);
  const other = path.join(p.plans, ".plans/other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "README.md"), "---\ntitle: Other\nprefix: PIL\n---\n");
  p.board("propose", "other", "--title", "Existing card in another area", "--agent", "fixture");
  const result = p.run();
  assert.equal(result.status, 3, result.stderr || result.stdout);
  assert.match(result.stderr, /registered card area/i);
  assert.deepEqual(p.board("list").cards.map(({ id, area }: { id: string; area: string }) => [id, area]), [["PIL-1", "other"]]);
});

test("replay links one proof-committed card after the menu write is interrupted", (t) => {
  const keep = process.env.JSTACK_SPEC_CARD_DEMO === "1";
  const p = pilot(t, keep);
  const menu = ".plans/menus/MPC001-spec-card.md";
  const hook = path.join(p.plans, ".git/hooks/post-commit");
  fs.mkdirSync(path.dirname(hook));
  fs.writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' 'Menu editor interrupted publication' > ${menu}\n`, { mode: 0o700 });
  const interrupted = p.run();
  assert.equal(interrupted.status, 3, interrupted.stderr || interrupted.stdout);
  assert.equal(fs.readFileSync(path.join(p.plans, menu), "utf8").trim(), "Menu editor interrupted publication");
  assert.deepEqual(p.board("list").cards.map(({ id, status }: { id: string; status: string }) => [id, status]), [["PIL-1", "idea"]]);
  fs.unlinkSync(hook);
  fs.unlinkSync(path.join(p.plans, menu));
  fs.writeFileSync(p.specFile, p.specText("Project checks", outcome));
  git(p.code, "commit", "-qam", "Rename the requirement heading only");
  const currentCode = git(p.code, "rev-parse", "HEAD");
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = p.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.card, "PIL-1");
    assert.equal(receipt.menu, menu);
    assert.equal(receipt.created, false);
  }
  const linked = parseMenu(fs.readFileSync(path.join(p.plans, menu), "utf8"), menu);
  assert.ok(!("why" in linked), JSON.stringify(linked));
  assert.deepEqual(linked.cards.map(({ id }) => id), ["PIL-1"]);
  assert.deepEqual(p.board("list").cards.map(({ id }: { id: string }) => id), ["PIL-1"]);
  const receipt = p.board("show", "PIL-1");
  assert.match(receipt.body, /REQ-PILOT-001/);
  assert.deepEqual([receipt.status, receipt.acceptance.length], ["idea", 0]);
  const committed = git(p.plans, "log", "--format=%s%n%b", "--", ".plans/pilot/cards/PIL-1.md");
  assert.match(committed, /^card: PIL-1 proposed\n+Card-Write:/);
  assert.equal(git(p.code, "rev-parse", "HEAD"), currentCode);
  assert.equal(git(p.code, "status", "--porcelain"), "");
  assert.ok(!fs.existsSync(path.join(p.code, ".stations")));
  if (keep) console.log(`SPEC_CARD_PILOT ${p.root}`);
});
