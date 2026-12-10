// Level 3's requirements on real processes, one case each, beside the core path in milestone-mvp.ts. Each case stages
// its own bound fixture kitchen at level 3 (level3-kitchen.ts) and drives jstack's routes as Chiperus signs them, with
// stand-in writing and reviewing cooks that do what their plans say. It prints PASS or FAIL per check, each naming its
// requirement, and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native (for Chiperus's key).
// Run: bun jstack/harness/level3-cases.ts [case ...]
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBroker, type CardSpec, git, jsonLines, type Kitchen, launchRecords, readJSON } from "./level2-kitchen.ts";
import { GATES, plan, stageLevel3, until } from "./level3-kitchen.ts";

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().slice(0, 2500).replaceAll("\n", "\n    ")}` : ""}`);
};
const built = buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "level3-broker-")));

// Each card owns two files under docs/level2, and its command check fails at the base until the first says hello.
const cardOf = (id: string): CardSpec => ({ id, owns: [`docs/level2/${id}.md`, `docs/level2/${id}-notes.md`], check: id, body: `Write docs/level2/${id}.md, saying hello.` });
const checkOf = (id: string) => ({ id, run: ["/usr/bin/grep", "-q", "hello", `docs/level2/${id}.md`], inputs: ["docs/level2"] });

const stages: Kitchen[] = [];
function stage(name: string, ids: string[], o: Partial<Parameters<typeof stageLevel3>[0]> = {}): Kitchen {
  const k = stageLevel3({ name: `level3-${name}`, built, cards: ids.map(cardOf), checks: ids.map(checkOf), grant: ["docs/level2"], ...o });
  stages.push(k);
  k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
  return k;
}
const read = (k: Kitchen, record: string) => readJSON(path.join(k.records, `${record}.json`));
const recordsUnder = (k: Kitchen, top: string) => (fs.existsSync(path.join(k.records, top)) ? fs.readdirSync(path.join(k.records, top)).filter((f) => f.endsWith(".json")) : []);
const finals = (k: Kitchen, kind: string, subject?: string) => k.events().filter((e) => e.kind === kind && e.final && (!subject || e.subject === subject));
const cookLog = (k: Kitchen, allocation: string) => jsonLines(path.join(k.home, "cook-log", `${allocation}.jsonl`));
const accepted = (a: { exit: number | null; json: Record<string, any>; raw: string }, what: string) => {
  if (a.exit !== 0 || a.json.status === "refused") throw new Error(`${what}: ${a.raw}`);
  return a.json;
};

const codeOf = (a: { json: Record<string, any> }) => a.json.code ?? a.json.error?.code ?? a.json.result?.code;

/** Opens a writing cook on the card's one slice, writing both its files and handing in; answers its allocation. */
function write(k: Kitchen, id: string, text = `hello from ${id}\n`, extra: object[] = []): string {
  plan(k, id, [{ ready: true }, { lease: true }, { write: `docs/level2/${id}.md`, text }, { write: `docs/level2/${id}-notes.md`, text: `notes for ${id}\n` }, ...extra, { finalise: true }]);
  const card = (k.route("read_board", { lanes: ["ready", "doing"] }).json.result?.cards ?? []).find((c: { id: string }) => c.id === id);
  const opened = accepted(k.route("open_cook", { operation: randomUUID(), card: id, version: card?.version ?? "", slice: id, title: `Card ${id}`, brief: `Write docs/level2/${id}.md, saying hello.`, check: id, holder: `cook-${id.toLowerCase()}` }), `open_cook ${id}`);
  return opened.receipt?.allocation ?? opened.result?.receipt?.allocation;
}
/** The candidate a writing cook's hand-in sealed, once sealed. */
const sealed = (k: Kitchen, allocation: string) => until(`${allocation}'s hand-in`, () => read(k, `review/${allocation}/handin`).candidate as string | undefined);
async function gated(k: Kitchen, candidate: string) {
  accepted(k.route("run_gates", { operation: randomUUID(), candidate }), "run_gates");
  const gate = await until(`the gates for ${candidate}`, () => finals(k, "gates", candidate)[0]);
  if (gate.outcome !== "passed") throw new Error(`gates ${gate.outcome}: ${JSON.stringify(read(k, gate.record))}`);
}
/** Asks for a review, answering the reviewing allocation. */
const review = (k: Kitchen, candidate: string, card: string): string => {
  const asked = accepted(k.route("request_review", { operation: randomUUID(), candidate, card }), "request_review");
  return asked.receipt?.allocation ?? asked.result?.receipt?.allocation;
};
/** A passed review of the candidate. */
async function reviewed(k: Kitchen, candidate: string, card: string) {
  plan(k, `${card}.review`, [{ ready: true }, { decide: { findings: "Fine." } }, { exit: 0 }]);
  review(k, candidate, card);
  await until(`the verdict on ${candidate}`, () => finals(k, "verdict", candidate)[0]);
}
const stopped = (k: Kitchen, allocation: string) => until(`${allocation} stopped`, () => k.events().find((e) => e.kind === "launch" && e.outcome === "stopped" && e.subject === allocation));

const cases: Record<string, () => Promise<void>> = {
  // R-JSTK-44 and R-CHEF-4: only a decision signed with the identity jstack issued for this review counts. One signed
  // with the identity issued for another candidate's reviewer, which has since stopped, one naming another candidate,
  // one by the writer in the candidate's contributor lineage, and one signed with the chef's key are each refused and
  // record nothing.
  async verdicts() {
    const k = stage("verdicts", ["PIL-1", "PIL-2"]);
    const writer = write(k, "PIL-1"), other = write(k, "PIL-2");
    const [x, y] = [await sealed(k, writer), await sealed(k, other)];
    await gated(k, x);
    await gated(k, y);
    fs.writeFileSync(path.join(k.home, "writer-one"), writer);
    fs.writeFileSync(path.join(k.home, "candidate-two"), y);
    fs.writeFileSync(path.join(k.home, "chef-seed"), k.issuer);
    plan(k, "PIL-2.review", [{ ready: true }, { saveKey: "key-two" }, { exit: 0 }]);
    const ry = review(k, y, "PIL-2");
    await stopped(k, ry);
    plan(k, "PIL-1.review", [{ ready: true },
      { decide: {}, key: "key-two" }, { decide: { candidate: "@candidate-two" } }, { decide: { allocation: "@writer-one" } }, { decide: {}, key: "chef-seed" },
      { decide: { findings: "It says hello and nothing else changed." } }, { exit: 0 }]);
    const rx = review(k, x, "PIL-1");
    await until("the verdict on PIL-1's candidate", () => finals(k, "verdict", x)[0]);
    const codes = cookLog(k, rx).filter((l) => l.sent?.verb === "decision").map((l) => l.got?.code ?? l.got?.status);
    note("R-JSTK-44 another candidate's stopped reviewer identity, another candidate, the writer's allocation and the chef's key are refused; the issued identity is recorded",
      JSON.stringify(codes) === JSON.stringify(["bad-signature", "not-this-review", "in-lineage", "bad-signature", "done"]), JSON.stringify(cookLog(k, rx), null, 1));
    const reviews = recordsUnder(k, "reviews").map((f) => read(k, `reviews/${f.slice(0, -5)}`));
    note("R-JSTK-44 only the valid decision is a review record, and it counts", reviews.length === 1 && reviews[0]!.allocation === rx && reviews[0]!.candidate === x &&
      reviews[0]!.findings === "It says hello and nothing else changed." && finals(k, "verdict", x).map((e) => e.outcome).join() === "passed", JSON.stringify(reviews));
    note("R-JSTK-44 the stopped reviewer's identity is retired in its record", !!readJSON(path.join(k.records, `launches/${ry}.json`)).review?.retired, JSON.stringify(readJSON(path.join(k.records, `launches/${ry}.json`)).review));
    note("R-CHEF-4 the reviewer is outside the lineage, which names the writer", (readJSON(path.join(k.records, `launches/${rx}.json`)).review?.lineage ?? []).includes(writer));
    const got = k.route("get_review", { candidate: x }).json, none = k.route("get_review", { candidate: y }).json;
    note("get_review reads the pinned diff, findings, receipts and verdict; another candidate inherits none of them",
      got.status === "done" && got.result?.diff?.includes("+hello") && got.result?.verdict === "passed" && got.result?.findings?.[0]?.findings === "It says hello and nothing else changed." &&
        got.result?.receipts?.some((r: { outcome?: string }) => r.outcome === "passed") && none.status === "done" && none.result?.verdict === "" && none.result?.findings?.length === 0,
      `${JSON.stringify(got).slice(0, 1500)}\n${JSON.stringify(none).slice(0, 600)}`);
  },

  // R-CHEF-8 and the merge half of R-PLANS-22: resume_cook with merge-main merges main into a sealed station, making a
  // new candidate that needs its own gates and review, while the old candidate can never land. A main whose new
  // commits hold a .plans/ tree is refused before the station can see any of its objects.
  async mergeMain() {
    const k = stage("merge-main", ["PIL-1", "PIL-2"]);
    const writer = write(k, "PIL-1"), other = write(k, "PIL-2");
    const x = await sealed(k, writer);
    await sealed(k, other);
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    fs.writeFileSync(path.join(k.code, "NOTES.md"), "main moved\n");
    git(k.code, "add", "NOTES.md");
    git(k.code, "commit", "-qm", "main moves");
    const moved = git(k.code, "rev-parse", "HEAD");
    const old = k.route("land", { operation: randomUUID(), candidate: x });
    note("R-CHEF-8 a candidate whose base is no longer main is refused", codeOf(old) === "main-moved", old.raw);

    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { finalise: true }]);
    const resumed = accepted(k.route("resume_cook", { operation: randomUUID(), slice: "PIL-1", holder: "cook-pil-1", reason: "merge-main" }), "resume_cook merge-main");
    const again = resumed.receipt?.allocation ?? resumed.result?.receipt?.allocation;
    const x2 = await sealed(k, again);
    const handIn = read(k, `review/${again}/handin`);
    const merged = readJSON(path.join(k.records, "stations/PIL-1.json")).path;
    note("R-CHEF-8 merge-main seals a new candidate on main, merging main and the slice", x2 !== x && handIn.base === moved &&
      git(merged, "rev-parse", `${x2}^1`) === x && git(merged, "rev-parse", `${x2}^2`) === moved, JSON.stringify(handIn));
    const ungated = k.route("land", { operation: randomUUID(), candidate: x2 });
    await gated(k, x2);
    const unreviewed = k.route("land", { operation: randomUUID(), candidate: x2 });
    note("R-CHEF-8 the new candidate needs its own gates and review", codeOf(ungated) === "no-gate-receipt" && codeOf(unreviewed) === "no-review", ungated.raw + unreviewed.raw);
    const stale = k.route("land", { operation: randomUUID(), candidate: x });
    note("R-CHEF-8 the old candidate still can never land", codeOf(stale) === "main-moved", stale.raw);

    // Main gains a commit holding .plans/, made with plumbing so the checkout's own .plans/ is left alone.
    const index = path.join(k.S, "leak-index");
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const run = (...args: string[]) => {
      const r = spawnSync("/usr/bin/git", ["-C", k.code, ...args], { env, encoding: "utf8", input: "leaked plans\n" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    run("read-tree", moved);
    run("update-index", "--add", "--cacheinfo", `100644,${run("hash-object", "-w", "--stdin")},.plans/leak.md`);
    const leak = run("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", run("write-tree"), "-p", moved, "-m", "main holds .plans");
    run("update-ref", "refs/heads/main", leak, moved);
    const launches = launchRecords(k.records).length;
    plan(k, "PIL-2", [{ ready: true }, { lease: true }, { finalise: true }]);
    const leaked = k.route("resume_cook", { operation: randomUUID(), slice: "PIL-2", holder: "cook-pil-2", reason: "merge-main" });
    const station = readJSON(path.join(k.records, "stations/PIL-2.json"));
    const seen = spawnSync("/usr/bin/git", ["-C", station.path, "cat-file", "-e", `${leak}^{commit}`]).status === 0;
    note("R-PLANS-22 a merge whose range holds a .plans/ tree is refused before the station sees any object",
      codeOf(leaked) === "plans-in-range" && launchRecords(k.records).length === launches && !seen && station.state === "sealed", leaked.raw + JSON.stringify(station));
  },

  // R-JSTK-26 and R-CAPI-6: a host killed after a landing's compare-and-swap finishes that landing once when it is
  // repeated, leaving a touched path edited meanwhile as it is and naming it. A landing whose host stopped before its
  // swap, while the chef's own Git moved main to the candidate, writes nothing and is refused as main-moved.
  async landRecovery() {
    const k = stage("land-recovery", ["PIL-1", "PIL-2"]);
    const writer = write(k, "PIL-1"), other = write(k, "PIL-2");
    const [x, y] = [await sealed(k, writer), await sealed(k, other)];
    const base = git(k.code, "rev-parse", "HEAD");
    await gated(k, y);
    const opY = randomUUID();
    const stoppedY = k.route("land", { operation: opY, candidate: y }, { env: { JSTACK_CRASH_AT: "slot-recorded" } });
    git(k.code, "update-ref", "refs/heads/main", y, base);
    const againY = k.route("land", { operation: opY, candidate: y });
    note("R-JSTK-26 with no reflog entry naming the landing, main moved to the candidate by the chef's Git is refused as main-moved and nothing is written",
      stoppedY.exit !== 0 && codeOf(againY) === "main-moved" && recordsUnder(k, "landings").length === 0 && finals(k, "landing").length === 0, stoppedY.raw + againY.raw);
    git(k.code, "update-ref", "refs/heads/main", base, y);

    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    const op = randomUUID();
    const killed = k.route("land", { operation: op, candidate: x }, { env: { JSTACK_CRASH_AT: "land-swapped" } });
    const notes = path.join(k.code, "docs/level2/PIL-1-notes.md");
    fs.writeFileSync(notes, "edited while the host was down\n");
    const meanwhile = k.route("land", { operation: randomUUID(), candidate: y });
    note("R-CAPI-6 no other landing on main runs before the stopped one is reconciled", killed.exit !== 0 && codeOf(meanwhile) !== undefined &&
      git(k.code, "rev-parse", "refs/heads/main") === x && recordsUnder(k, "landings").length === 0, killed.raw + meanwhile.raw);
    const again = k.route("land", { operation: op, candidate: x });
    const repeat = k.route("land", { operation: op, candidate: x });
    const edited = again.json.result?.edited ?? again.json.edited;
    note("R-JSTK-26 the repeat finishes the landing: main stays at the candidate, the other touched path follows it, and the edited path is left and named",
      again.json.status === "done" && JSON.stringify(edited) === JSON.stringify(["docs/level2/PIL-1-notes.md"]) && git(k.code, "rev-parse", "refs/heads/main") === x &&
      fs.readFileSync(path.join(k.code, "docs/level2/PIL-1.md"), "utf8") === "hello from PIL-1\n" && fs.readFileSync(notes, "utf8") === "edited while the host was down\n", again.raw);
    note("R-JSTK-26 the landing record and its events are written once, and a further repeat answers the same receipt",
      recordsUnder(k, "landings").length === 1 && finals(k, "landing", x).length === 1 && k.events().filter((e) => e.kind === "main-check" && e.outcome === "pending").length === 1 && repeat.raw === again.raw, repeat.raw);
    const check = await until("the check on main", () => finals(k, "main-check", x)[0]);
    note("R-JSTK-26 the recovered landing's check on main runs", check.outcome === "green", JSON.stringify(check));
  },

  // Review and land, R-JSTK-25: a landing that would overwrite an unsaved file on a touched path is refused before
  // main moves, keeping the file. Once the file is gone, it lands.
  async landUnsaved() {
    const k = stage("land-unsaved", ["PIL-1"]);
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    const base = git(k.code, "rev-parse", "refs/heads/main");
    const notes = path.join(k.code, "docs/level2/PIL-1-notes.md");
    fs.writeFileSync(notes, "the chef's own notes\n");
    const refused = k.route("land", { operation: randomUUID(), candidate: x });
    note("R-JSTK-25 a landing over an untracked file on a touched path is refused as unsaved-changes, main and the file unchanged, nothing recorded",
      refused.exit === 3 && codeOf(refused) === "unsaved-changes" && git(k.code, "rev-parse", "refs/heads/main") === base &&
      fs.readFileSync(notes, "utf8") === "the chef's own notes\n" && recordsUnder(k, "landings").length === 0 && finals(k, "landing").length === 0, refused.raw);
    fs.rmSync(notes);
    const landed = k.route("land", { operation: randomUUID(), candidate: x });
    note("R-JSTK-25 with the file gone the landing moves main and the checkout to the candidate",
      landed.json.status === "done" && git(k.code, "rev-parse", "refs/heads/main") === x && fs.readFileSync(notes, "utf8") === "notes for PIL-1\n", landed.raw);
  },

  // Each check runs for up to its own limit, not the 30-second request deadline: a gate policy and a card check each
  // slower than that still pass in the gates, the check on main and verification.
  async slowChecks() {
    const slow = "/bin/sleep 31\n";
    const k = stage("slow-checks", ["PIL-1"], {
      gates: { ...GATES, files: { "hello.sh": `#!/bin/sh\n${slow}exec /usr/bin/grep -rq hello docs/level2\n` } },
      checks: [{ ...checkOf("PIL-1"), run: ["/bin/sh", "-c", `/usr/bin/grep -q hello docs/level2/PIL-1.md && ${slow}`] }],
    });
    const x = await sealed(k, write(k, "PIL-1"));
    accepted(k.route("run_gates", { operation: randomUUID(), candidate: x }), "run_gates");
    const gate = await until("the gates", () => finals(k, "gates", x)[0], 90_000);
    note("a gate policy slower than the request deadline passes", gate.outcome === "passed", JSON.stringify(read(k, gate.record)));
    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }), "land");
    const check = await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    note("R-JSTK-41 a check on main slower than the request deadline goes green", check.outcome === "green", JSON.stringify(read(k, check.record)));
    const verified = k.route("verify_card", { operation: randomUUID(), card: "PIL-1" });
    note("a card check slower than the request deadline passes verification", verified.json.result?.passed === true, verified.raw);
  },

  // The protected runner is the cook's own sandbox: a check reads its clean copy and the system, and nothing else of
  // the machine, while the gate policy still runs from jstack's bundle.
  async runnerBoundary() {
    const secret = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "level3-secret-")), "secret");
    fs.writeFileSync(secret, "not the card's\n");
    const k = stage("runner-boundary", ["PIL-1"], {
      checks: [{ ...checkOf("PIL-1"), run: ["/bin/sh", "-c", `/usr/bin/grep -q hello docs/level2/PIL-1.md && /bin/cat ${secret}`] }],
    });
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    const gate = read(k, finals(k, "gates", x)[0].record);
    note("the gate policy runs from jstack's bundle under the runner's profile", /^[0-9a-f]{64}$/.test(gate.runner_digest ?? "") && read(k, `${gate.run}/result`).runner === gate.runner_digest, JSON.stringify(gate));
    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }), "land");
    await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    const verified = k.route("verify_card", { operation: randomUUID(), card: "PIL-1" });
    const out: string = verified.json.result?.results?.[0]?.output ?? "";
    note("a card check that reads outside its clean copy fails verification", verified.json.result?.passed === false && !out.includes("not the card's"), verified.raw);
  },

  // The runner checks the commit's bytes, not an export of them: an attribute in the commit cannot rewrite a file.
  async exactCopy() {
    const k = stage("exact-copy", ["PIL-1"], {
      cards: [{ ...cardOf("PIL-1"), owns: [...cardOf("PIL-1").owns, "docs/level2/.gitattributes"] }],
      gates: { ...GATES, files: { "hello.sh": "#!/bin/sh\nexec /usr/bin/grep -q hello docs/level2/PIL-1.md\n" } },
    });
    const x = await sealed(k, write(k, "PIL-1", "$Format:%x68ello$\n", [{ write: "docs/level2/.gitattributes", text: "PIL-1.md export-subst\n" }]));
    accepted(k.route("run_gates", { operation: randomUUID(), candidate: x }), "run_gates");
    const gate = await until("the gates", () => finals(k, "gates", x)[0]);
    note("the gates run on the candidate's own bytes, which an export-subst rule cannot turn into a greeting", gate.outcome === "failed", JSON.stringify(read(k, gate.record)));
  },

  // Done needs every check the card names and every slice landed: a check with no command entry fails verification,
  // and the done move refuses a card that gained a slice after its passed verification.
  async doneEvidence() {
    const k = stage("done-evidence", ["PIL-1"]);
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }), "land");
    await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    const file = path.join(k.plans, ".plans/pilot/work/cards/PIL-1.md");
    const card = fs.readFileSync(file, "utf8");
    // The chef's own edit, adopted as the chef adopts a hand commit to the plans.
    const edit = (text: string, why: string) => {
      fs.writeFileSync(file, text);
      git(k.plans, "-c", "user.name=Ben", "-c", "user.email=ben@example.test", "commit", "-qm", why, "--", file);
      k.must("plans adopt", k.chef("__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD")));
    };
    const verify = () => k.route("verify_card", { operation: randomUUID(), card: "PIL-1" });
    edit(card.replace("suggestions:", "  - id: a2\n    text: Check 2\n    how: command\n    command: ghost\n    check: ghost\n    claim: null\n    verified: null\nsuggestions:"), "a check with no entry");
    const ghost = verify();
    note("R-JSTK-27 a card check with no command entry fails verification", ghost.json.result?.passed === false &&
      ghost.json.result?.results?.some((r: { check: string; outcome: string }) => r.check === "ghost" && r.outcome === "failed"), ghost.raw);
    edit(card, "drop the check");
    const passed = verify();
    note("with every check a command entry, the card verifies", passed.json.result?.passed === true, passed.raw);
    const slice = (id: string) => `  - id: ${id}\n    title: Slice ${id}\n    words: Do ${id}.\n    state: open\n    allocation: null\n`;
    edit(card.replace("acceptance:", `slices:\n${slice("PIL-1")}${slice("PIL-1b")}acceptance:`), "a slice after verification");
    const version = (k.route("read_board", { lanes: ["review"] }).json.result?.cards ?? []).find((c: { id: string }) => c.id === "PIL-1")?.version;
    const moved = k.route("card_edit", { operation: randomUUID(), card: "PIL-1", version, action: "move", value: "done" });
    note("R-CHEF-9 the done move refuses a card with a slice not landed", moved.json.status === "refused" && moved.json.code === "no-landing", moved.raw);
  },
};

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases);
for (const name of chosen) {
  console.log(`\n# ${name}`);
  try {
    await cases[name]!();
  } catch (e) {
    note(`${name} ran to its end`, false, String((e as Error).stack ?? e));
  }
}
// Every launch the cases left running: its launcher and its group, each killed by its own recorded process ID.
for (const k of stages) {
  for (const l of launchRecords(k.records)) {
    for (const target of l.identity && !["stopped", "undone"].includes(l.state) ? [l.identity.launcher_pid, -l.identity.pgid] : []) {
      try { process.kill(target, "SIGKILL"); } catch {}
    }
  }
}
const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. ${stages.map((k) => k.S).join(" ")}`);
process.exit(failed.length ? 1 : 0);
