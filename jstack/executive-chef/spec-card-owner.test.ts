import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { newSeed, publicOf, signOwner, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { admit, admitManaged, managedProject, prepareSpecCard } from "./spec-card-admission.ts";
import { approveSpecCard } from "./spec-card-owner.ts";
import { bind } from "../dashboard/core/cards/binding.testkit.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv, timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr || `${args.join(" ")}: ${result.error}`);
  return result.stdout.trim();
}

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-card-owner-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const code = path.join(root, "code"), plans = path.join(root, "private-plans");
  for (const dir of [code, plans]) {
    fs.mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main", "--template=");
    git(dir, "config", "user.name", "Pilot checkout owner");
    git(dir, "config", "user.email", "spec-card-owner@example.test");
    git(dir, "config", "commit.gpgSign", "false");
  }
  const request = {
    project: "pilot", code, plans, ref: "refs/heads/main", spec: "project.md",
    requirement: "REQ-PILOT-001", check: "grep -Fx 'Run ./check to verify the project.' README.md",
  };
  function commitRequirement(body: string) {
    fs.writeFileSync(path.join(code, request.spec), `# Pilot project\n\n## Verification\nRequirement: ${request.requirement}\n\n${body}\n`);
    git(code, "add", "--", request.spec);
    git(code, "commit", "-qm", "Record the requirement");
    return git(code, "rev-parse", "HEAD");
  }
  const body = "A new reader can find the verification command in README.md.";
  const revision = commitRequirement(body);
  fs.mkdirSync(path.join(plans, ".plans/pilot/cards"), { recursive: true });
  fs.mkdirSync(path.join(plans, ".plans/menus"));
  fs.writeFileSync(path.join(plans, ".plans/pilot/README.md"), "---\ntitle: Pilot\nprefix: PIL\n---\n");
  git(plans, "add", "--", ".plans/pilot/README.md");
  git(plans, "commit", "-qm", "Configure the private pilot board");
  const owner = newSeed();
  writeOwnerPublic(code, publicOf(owner)!);
  const records = ["checkout", "outcome"].map(kind => path.join(code, ".git/jstack", `spec-card-${kind}.json`));
  const sign = ({ checkoutPayload, outcomePayload }: { checkoutPayload: string; outcomePayload: string }) => ({
    checkout: signOwner(owner, "spec-card-checkout", "", sha(checkoutPayload)),
    outcome: signOwner(owner, "spec-card-outcome", "", sha(outcomePayload)),
  });
  return { request, body, revision, records, sign, commitRequirement };
}

test("owner approval is admitted, can be retried, and cannot be replaced by a conflicting scope", t => {
  const { request, body, revision, records, sign } = fixture(t);
  const { code, project, plans, spec, requirement, check } = request;
  const preview = prepareSpecCard(request);
  assert.equal(preview.body, body);
  approveSpecCard(request, preview.digest, sign);
  const expected = { project, plans, spec, revision, requirement, check };
  assert.deepEqual(admit(code, project), expected);
  const signed = records.map(file => fs.readFileSync(file, "utf8"));

  approveSpecCard(request, preview.digest, sign);
  assert.deepEqual(records.map(file => fs.readFileSync(file, "utf8")), signed);

  const conflict = { ...request, check: "test -f README.md" };
  const changed = prepareSpecCard(conflict);
  assert.throws(() => approveSpecCard(conflict, changed.digest, sign), /conflict|already|replace|existing/i);
  assert.deepEqual(admit(code, project), expected);
});

test("cancellation and requirement changes cannot install signed approval records", t => {
  const { request, records, sign, commitRequirement } = fixture(t);
  const preview = prepareSpecCard(request);
  const cancelled = new Error("Owner cancelled approval");
  assert.throws(() => approveSpecCard(request, preview.digest, () => { throw cancelled; }), cancelled);
  assert.deepEqual(records.map(file => fs.existsSync(file)), [false, false]);

  commitRequirement("A new reader can verify the project from the README alone.");
  let signedStalePreview = false;
  assert.throws(() => approveSpecCard(request, preview.digest, prepared => {
    signedStalePreview = true;
    return sign(prepared);
  }), /digest|preview|stale|changed/i);
  assert.equal(signedStalePreview, false);
  assert.deepEqual(records.map(file => fs.existsSync(file)), [false, false]);

  const fresh = prepareSpecCard(request);
  let changedDuringSigning = false;
  assert.throws(() => approveSpecCard(request, fresh.digest, prepared => {
    commitRequirement("A new reader can verify the project and upload a report.");
    changedDuringSigning = true;
    return sign(prepared);
  }), /digest|preview|stale|changed/i);
  assert.equal(changedDuringSigning, true);
  assert.deepEqual(records.map(file => fs.existsSync(file)), [false, false]);
});

test("R-JSTK-18 approve writes no approval record in a bound kitchen and signs nothing, naming the chef's operations", t => {
  const { request, records, sign } = fixture(t);
  const preview = prepareSpecCard(request);
  bind(request.code, "live");
  let signed = false;
  assert.throws(() => approveSpecCard(request, preview.digest, prepared => { signed = true; return sign(prepared); }), (e: { code?: string; message: string }) =>
    e.code === "bound" && /jstack approve spec, sign the binding and its scope with jstack binding sign and jstack binding scope, and set protected destinations with jstack destinations set, from jstack level 1/.test(e.message));
  assert.equal(signed, false);
  assert.deepEqual(records.map(file => fs.existsSync(file)), [false, false]);
});

test("a multiline check is not previewable and a replaced checkout invalidates the grant", (t) => {
  const { request, sign } = fixture(t);
  assert.throws(() => prepareSpecCard({ ...request, check: "true\nSpec: other" }), /single line/i);
  const prepared = prepareSpecCard(request);
  approveSpecCard(request, prepared.digest, sign);
  fs.renameSync(request.plans, `${request.plans}-old`);
  fs.mkdirSync(request.plans);
  git(request.plans, "init", "-q", "-b", "main", "--template=");
  assert.throws(() => admit(request.code, request.project), /approved plans checkout was replaced/i);
});

test("a ref change during record installation rolls back this approval", (t) => {
  const { request, revision, records, sign, commitRequirement } = fixture(t);
  const prepared = prepareSpecCard(request);
  const changed = commitRequirement("The requirement now includes publishing a report.");
  git(request.code, "update-ref", request.ref, revision, changed);
  const script = `
    import fs from "node:fs";
    import { execFileSync } from "node:child_process";
    import { approveSpecCard } from ${JSON.stringify(new URL("./spec-card-owner.ts", import.meta.url).href)};
    const link = fs.linkSync;
    fs.linkSync = (source, target) => {
      link(source, target);
      if (target.endsWith("/spec-card-checkout.json")) {
        execFileSync("git", ${JSON.stringify(["-C", request.code, "update-ref", request.ref, changed, revision])});
      }
    };
    approveSpecCard(${JSON.stringify(request)}, ${JSON.stringify(prepared.digest)}, () => (${JSON.stringify(sign(prepared))}));
  `;
  const result = spawnSync(process.execPath, ["--no-env-file", "-e", script], { env: gitEnv, encoding: "utf8", timeout: 10_000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /scope.*changed/i);
  assert.equal(git(request.code, "rev-parse", request.ref), changed);
  assert.deepEqual(records.map(file => fs.existsSync(file)), [false, false]);
});

test("managed dispatch requires an explicit owner-signed scope and the current pinned outcome", t => {
  const { request, body, records, sign, revision, commitRequirement } = fixture(t);
  const { code, project, plans, requirement, spec } = request;
  const integrationRef = "refs/heads/delivery";
  git(code, "update-ref", integrationRef, revision);
  const managed = { integrationRef, paths: ["README.md"], actions: ["publish", "assign"], checkRevision: revision };
  const input = { ...request, managed };
  const dispatch = (action: "assign" | "land") => admitManaged(code, project, action);

  const pilot = prepareSpecCard(request);
  const [checkout, outcome] = records as [string, string];
  approveSpecCard(request, pilot.digest, sign);
  const pilotOutcome = fs.readFileSync(outcome);
  assert.throws(() => dispatch("assign"), /managed scope/i);
  assert.throws(() => managedProject(code, project), /managed scope/i);
  for (const file of records) fs.unlinkSync(file);

  const preview = prepareSpecCard(input);
  const file = path.join(path.dirname(code), "request.json");
  fs.writeFileSync(file, JSON.stringify(input));
  const cli = spawnSync(process.execPath, [new URL("./spec-card-owner.ts", import.meta.url).pathname, "preview", file], {
    env: gitEnv, encoding: "utf8", timeout: 5_000,
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Integration ref: refs\/heads\/delivery\nPaths: \["README\.md"\]\nActions: publish, assign\nAccepted check revision: [a-f0-9]+\n/);
  assert.notEqual(preview.digest, pilot.digest);
  assert.throws(() => prepareSpecCard({ ...input, managed: { ...managed, paths: ["../outside"] } }), /paths/i);
  assert.throws(() => prepareSpecCard({ ...input, managed: { ...managed, integrationRef: "main" } }), /integration ref/i);
  assert.throws(() => prepareSpecCard({ ...input, managed: { ...managed, checkRevision: "0".repeat(revision.length) } }), /check revision/i);
  approveSpecCard(input, preview.digest, sign);
  assert.deepEqual(dispatch("assign"), {
    code, project, plans, spec, revision, requirement, ...managed, planningRef: request.ref,
    grantDigest: sha(preview.checkoutPayload), requirementDigest: sha(body),
  });
  assert.throws(() => dispatch("land"), /does not permit.*land/i);
  assert.throws(() => admit(code, project), /one-card publication/i);

  assert.deepEqual(managedProject(code, project), { code, project, plans, integrationRef });
  const outcomeBytes = fs.readFileSync(outcome);
  fs.unlinkSync(outcome);
  assert.throws(() => dispatch("assign"), /signed spec-card-outcome/i);
  assert.deepEqual(managedProject(code, project), { code, project, plans, integrationRef });
  fs.writeFileSync(outcome, pilotOutcome);
  assert.throws(() => dispatch("assign"), /different checkout grant/i);
  fs.writeFileSync(outcome, outcomeBytes);
  const checkoutBytes = fs.readFileSync(checkout);
  fs.unlinkSync(checkout);
  assert.throws(() => dispatch("assign"), /signed spec-card-checkout/i);
  assert.throws(() => managedProject(code, project), /signed spec-card-checkout/i);
  fs.writeFileSync(checkout, checkoutBytes);
  git(code, "update-ref", "-d", integrationRef, revision);
  assert.throws(() => dispatch("assign"), /existing integration ref/i);
  git(code, "update-ref", integrationRef, revision);

  commitRequirement("The changed outcome also publishes a report.");
  assert.throws(() => dispatch("assign"), /changed.*fresh outcome approval/i);
});
