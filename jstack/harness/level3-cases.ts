// Level 3's requirements on real processes, one case each, beside the core path in milestone-mvp.ts. Each case stages
// its own bound fixture kitchen at level 3 (level3-kitchen.ts) and drives jstack's routes as Chiperus signs them, with
// stand-in writing and reviewing cooks that do what their plans say. It prints PASS or FAIL per check, each naming its
// requirement, and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, the Nodeterm canvas (run from a Nodeterm terminal), `cargo build --offline` in chipolata/native (for Chiperus's key).
// Run: bun jstack/harness/level3-cases.ts [case ...]
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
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
/** The runs a kitchen's running/ lists, each with its job, folder and process groups. */
const running = (k: Kitchen): Record<string, any>[] => {
  const dir = path.join(k.records, "running");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJSON(path.join(dir, f))) : [];
};
/** Each file in a run's folder, by name, with the SHA-256 of its bytes. */
const folderFiles = (k: Kitchen, run: string): Record<string, string> =>
  Object.fromEntries(fs.readdirSync(path.join(k.records, run)).sort().map((f) => [f, createHash("sha256").update(fs.readFileSync(path.join(k.records, run, f))).digest("hex")]));
/** The runs of the check on main on commit, each its run.json. */
const mainRuns = (k: Kitchen, commit: string): Record<string, any>[] => {
  const dir = path.join(k.records, "runs/main-check");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((d) => readJSON(path.join(dir, d, "run.json"))).filter((r) => r.commit === commit) : [];
};
const interrupted = (k: Kitchen, commit: string) => {
  const runs = mainRuns(k, commit).map((r) => r.run);
  return k.events().filter((e) => e.kind === "run" && e.outcome === "interrupted" && runs.includes(e.subject));
};
/** One host call, read_board, with env. */
const poke = (k: Kitchen, env: Record<string, string> = {}) => k.route("read_board", { lanes: ["review"] }, { env });
/** Waits for the nth run of the check on main on commit to start and its host, killed at its named point, to be gone. */
async function killedRun(k: Kitchen, commit: string, n: number) {
  const index = await until(`run ${n} of the check on main`, () =>
    mainRuns(k, commit).length === n && running(k).find((i) => i.job === "main-check" && mainRuns(k, commit).some((r) => r.run === i.run)));
  await until(`run ${n}'s host gone`, () => {
    try {
      process.kill(index.group, 0);
      return false;
    } catch {
      return true;
    }
  });
}
/** Each run names the one before it, the first none. */
const chained = (runs: Record<string, any>[]) => runs.filter((r) => !r.follows).length === 1 && runs.every((r) => !r.follows || runs.some((s) => s.run === r.follows)) &&
  new Set(runs.map((r) => r.follows)).size === runs.length;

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

  // R-JSTK-26 and R-JSTK-41: a landing killed after its records and before its receipt is finished by its repeat,
  // its landing logged once. One killed after its receipt, before it started the check on main, has that check
  // started by the next host call, which goes green and lets the next landing in.
  async landKilled() {
    const k = stage("land-killed", ["PIL-1", "PIL-2"]);
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    const op = randomUUID();
    const admitted = k.route("land", { operation: op, candidate: x }, { env: { JSTACK_CRASH_AT: "slot-admitted" } });
    const again = k.route("land", { operation: op, candidate: x });
    note("R-JSTK-26 a landing killed at slot-admitted is finished by its repeat, its landing record and event written once",
      admitted.exit === null && again.json.status === "done" && recordsUnder(k, "landings").length === 1 && finals(k, "landing", x).length === 1,
      admitted.raw + again.raw + JSON.stringify(finals(k, "landing", x)));
    const first = await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    await sleep(1000);
    note("R-JSTK-41 the recovered landing's check on main runs once, though the repeat's host call and its landing each start it",
      first.outcome === "green" && finals(k, "main-check", x).length === 1 && mainRuns(k, x).length === 1, JSON.stringify(finals(k, "main-check", x)));

    const y = await sealed(k, write(k, "PIL-2"));
    await gated(k, y);
    await reviewed(k, y, "PIL-2");
    const receipt = k.route("land", { operation: randomUUID(), candidate: y }, { env: { JSTACK_CRASH_AT: "slot-receipt" } });
    poke(k);
    const check = await until("the check on main after the next host call", () => finals(k, "main-check", y)[0], 90_000);
    note("R-JSTK-41 a landing killed at slot-receipt has its check on main started by the next host call, and main is not left pending",
      receipt.exit === null && check.outcome === "green" && finals(k, "main-check", y).length === 1 && read(k, check.record).state === "green", receipt.raw + JSON.stringify(check));
  },

  // R-JSTK-41: the check on main is the one job jstack runs again by itself. Its host killed by its own SIGKILL leaves
  // the state pending; the next host call settles that run interrupted and starts a new one naming it, which goes
  // green. Three runs that did not finish put main on hold, naming them.
  async mainCheckKilled() {
    const k = stage("main-check-killed", ["PIL-1", "PIL-2"]);
    const crash = { JSTACK_CRASH_AT: "main-check-started" };
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }, { env: crash }), "land");
    await killedRun(k, x, 1);
    note("R-JSTK-41 the killed run leaves the check on main pending", read(k, `main-checks/${recordsUnder(k, "main-checks")[0]!.slice(0, -5)}`).state === "pending");
    poke(k);
    const green = await until("the check on main run again", () => finals(k, "main-check", x)[0], 90_000);
    const runs = mainRuns(k, x);
    note("R-JSTK-41 the next host call settles the killed run interrupted and runs the check again as a new attempt naming it, which goes green once",
      green.outcome === "green" && finals(k, "main-check", x).length === 1 && interrupted(k, x).length === 1 && runs.length === 2 && chained(runs) &&
      read(k, green.record).runs?.length === 2, JSON.stringify(runs) + JSON.stringify(read(k, green.record)));

    const y = await sealed(k, write(k, "PIL-2"));
    await gated(k, y);
    await reviewed(k, y, "PIL-2");
    accepted(k.route("land", { operation: randomUUID(), candidate: y }, { env: crash }), "land");
    for (const n of [1, 2, 3]) {
      await killedRun(k, y, n);
      poke(k, n < 3 ? crash : {});
    }
    const hold = await until("the hold after three runs", () => finals(k, "main-check", y)[0], 90_000);
    const held = read(k, hold.record), three = mainRuns(k, y);
    note("R-JSTK-41 three runs that did not finish move the state once to hold, naming them",
      hold.outcome === "hold" && finals(k, "main-check", y).length === 1 && three.length === 3 && chained(three) && interrupted(k, y).length === 3 &&
      same([...held.runs].sort(), three.map((r) => r.run).sort()) && held.slice === "PIL-2", JSON.stringify(held) + JSON.stringify(three));
  },

  // Review and land, R-JSTK-25: a landing while the main checkout is on another branch is refused before main moves.
  // One that would overwrite an unsaved file on a touched path is refused too, keeping the file. Once the checkout is
  // back on main and the file is gone, it lands.
  async landUnsaved() {
    const k = stage("land-unsaved", ["PIL-1"]);
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    await reviewed(k, x, "PIL-1");
    const base = git(k.code, "rev-parse", "refs/heads/main");
    git(k.code, "checkout", "-q", "-b", "elsewhere");
    const away = k.route("land", { operation: randomUUID(), candidate: x });
    note("Review and land: a landing while the main checkout is on another branch is refused as not-on-main, main, that branch and its files unchanged",
      codeOf(away) === "not-on-main" && git(k.code, "rev-parse", "refs/heads/main") === base && git(k.code, "rev-parse", "HEAD") === base &&
      !fs.existsSync(path.join(k.code, "docs/level2/PIL-1.md")) && recordsUnder(k, "landings").length === 0, away.raw);
    git(k.code, "checkout", "-q", "main");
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
    // A card's version as read_board gives it, read from the plans, since read_board does not read Done.
    const version = () => git(k.plans, "rev-parse", "HEAD:.plans/pilot/work/cards/PIL-1.md");
    const display = () => k.chef("__fixture-plans-write", k.code,
      JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version: version(), by: "Ben", actions: [{ do: "move", to: "done" }] }] }));
    const before = git(k.plans, "rev-parse", "HEAD");
    const unverified = display();
    note("R-JSTK-15 the display's Done move without a current card verification key is refused naming it, and nothing changes",
      /"code":"no-verification"/.test(unverified.stdout) && git(k.plans, "rev-parse", "HEAD") === before, unverified.stdout + unverified.stderr);
    edit(card, "drop the check");
    const passed = verify();
    note("with every check a command entry, the card verifies", passed.json.result?.passed === true, passed.raw);
    const done = display();
    note("R-JSTK-15 with a current card verification key the display moves the card to Done", done.status === 0 && /\nstatus: done\n/.test(fs.readFileSync(file, "utf8")), done.stdout + done.stderr);
    const slice = (id: string) => `  - id: ${id}\n    title: Slice ${id}\n    words: Do ${id}.\n    state: open\n    allocation: null\n`;
    edit(fs.readFileSync(file, "utf8").replace("acceptance:", `slices:\n${slice("PIL-1")}${slice("PIL-1b")}acceptance:`), "a slice after verification");
    const moved = k.route("card_edit", { operation: randomUUID(), card: "PIL-1", version: version(), action: "move", value: "done" });
    note("R-CHEF-9 the done move refuses a card with a slice not landed", moved.json.status === "refused" && moved.json.code === "no-landing", moved.raw);
  },

  // R-JSTK-41: a landing whose check on main fails puts main on hold. Another landing is refused while that check is
  // pending and while the hold is on; only the hold's fix, a correction merged onto main, lands, and its green lifts
  // the hold. The gate policy fails, slowly, once its deadline passes on a tree with no fix, so both cards' gates pass
  // before it and the check on main fails after it.
  async hold() {
    const deadline = Math.floor(Date.now() / 1000) + 150;
    const k = stage("hold", ["PIL-1", "PIL-2"], { gates: { ...GATES, files: { "hello.sh":
      `#!/bin/sh\nif [ "$(/bin/date +%s)" -ge ${deadline} ] && ! /usr/bin/grep -rq fixed docs/level2; then /bin/sleep 10; exit 1; fi\nexec /usr/bin/grep -rq hello docs/level2\n` } } });
    const first = write(k, "PIL-1");
    const a = await sealed(k, first);
    await stopped(k, first);
    const b = await sealed(k, write(k, "PIL-2"));
    for (const [x, card] of [[a, "PIL-1"], [b, "PIL-2"]] as const) {
      await gated(k, x);
      await reviewed(k, x, card);
    }
    if (Date.now() / 1000 >= deadline) throw new Error("both cards were not reviewed before the gate policy's deadline; raise it");
    await sleep(deadline * 1000 - Date.now() + 1000);
    const landing = k.routeLater("land", { operation: randomUUID(), candidate: a });
    await until("the pending check on main", () => recordsUnder(k, "main-checks").length > 0);
    const pending = k.route("land", { operation: randomUUID(), candidate: b });
    const landed = await landing;
    note("R-JSTK-41 the first landing answers landed, and another while its check is pending is refused as main-check-pending",
      landed.json.status === "done" && codeOf(pending) === "main-check-pending", landed.raw + pending.raw);
    const check = await until("the check on main", () => finals(k, "main-check", a)[0]);
    const hold = read(k, check.record);
    const held = k.route("land", { operation: randomUUID(), candidate: b });
    note("R-JSTK-41 the failed check puts main on hold, naming the landed commit, the landing's slice and its budget key, and another slice is refused as hold",
      check.outcome === "hold" && hold.commit === a && hold.slice === "PIL-1" && hold.budget === `hold:${hold.landing}` && codeOf(held) === "hold" &&
      git(k.code, "rev-parse", "refs/heads/main") === a, JSON.stringify(hold) + held.raw);
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/PIL-1-notes.md", text: "fixed\n" }, { finalise: true }]);
    const asked = accepted(k.route("request_repair", { operation: randomUUID(), failure: check.record }), "request_repair");
    const fixer = asked.receipt?.allocation ?? asked.result?.receipt?.allocation;
    const fix = await sealed(k, fixer);
    note("the hold's fix is a correction charged to the hold, its candidate on the main the hold is on",
      read(k, `launches/${fixer}`).repair === hold.budget && read(k, `review/${fixer}/handin`).base === a, JSON.stringify(read(k, `review/${fixer}/handin`)));
    await gated(k, fix);
    await reviewed(k, fix, "PIL-1");
    const fixed = k.route("land", { operation: randomUUID(), candidate: fix });
    const green = await until("the fix's check on main", () => finals(k, "main-check", fix)[0]);
    note("R-JSTK-41 only the hold's fix lands while the hold is on, and its green check lifts the hold",
      fixed.json.status === "done" && green.outcome === "green" && recordsUnder(k, "landings").length === 2 && codeOf(k.route("land", { operation: randomUUID(), candidate: b })) === "main-moved",
      fixed.raw + JSON.stringify(green));
  },

  // While main is on hold, its fix is admitted over a reservation held only by another slice's sealed, unlanded
  // candidate, which is refused main-moved once the fix lands (R-CHEF-8). PIL-2 owns PIL-1's notes file too, so it can
  // open only once PIL-1's landing gives its paths back, and its candidate is sealed, gated and reviewed before the fix
  // is asked for. The gate policy fails after its deadline only on a tree with neither the fix nor PIL-2's file.
  async holdFix() {
    const deadline = Math.floor(Date.now() / 1000) + 90;
    const pil2 = cardOf("PIL-2");
    const k = stage("hold-fix", [], { cards: [cardOf("PIL-1"), { ...pil2, owns: [...pil2.owns, "docs/level2/PIL-1-notes.md"] }], checks: ["PIL-1", "PIL-2"].map(checkOf),
      gates: { ...GATES, files: { "hello.sh":
        `#!/bin/sh\nif [ "$(/bin/date +%s)" -ge ${deadline} ] && [ ! -f docs/level2/PIL-2.md ] && ! /usr/bin/grep -rq fixed docs/level2; then /bin/sleep 5; exit 1; fi\nexec /usr/bin/grep -rq hello docs/level2\n` } } });
    const first = write(k, "PIL-1");
    const a = await sealed(k, first);
    await stopped(k, first);
    await gated(k, a);
    await reviewed(k, a, "PIL-1");
    if (Date.now() / 1000 >= deadline) throw new Error("PIL-1 was not reviewed before the gate policy's deadline; raise it");
    await sleep(deadline * 1000 - Date.now() + 1000);
    accepted(k.route("land", { operation: randomUUID(), candidate: a }), "land");
    const check = await until("the check on main", () => finals(k, "main-check", a)[0]);
    const second = write(k, "PIL-2");
    const b = await sealed(k, second);
    await stopped(k, second);
    await gated(k, b);
    await reviewed(k, b, "PIL-2");
    plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/PIL-1-notes.md", text: "fixed\n" }, { finalise: true }]);
    const asked = k.route("request_repair", { operation: randomUUID(), failure: check.record });
    note("the hold's fix is admitted over the reservation of PIL-2's sealed, unlanded candidate, which keeps it",
      check.outcome === "hold" && asked.json.status !== "refused" && read(k, "reservations").slices?.["PIL-2"]?.card === "PIL-2", asked.raw);
    const fixer = asked.json.receipt?.allocation ?? asked.json.result?.receipt?.allocation;
    const fix = await sealed(k, fixer);
    await gated(k, fix);
    await reviewed(k, fix, "PIL-1");
    const fixed = k.route("land", { operation: randomUUID(), candidate: fix });
    const green = await until("the fix's check on main", () => finals(k, "main-check", fix)[0]);
    const late = k.route("land", { operation: randomUUID(), candidate: b });
    note("R-CHEF-8 the fix lands and lifts the hold, and PIL-2's candidate is then refused main-moved",
      fixed.json.status === "done" && green.outcome === "green" && codeOf(late) === "main-moved", fixed.raw + JSON.stringify(green) + late.raw);
  },

  // At most two corrections per budget key: a slice whose gates keep failing gets two, each charged to the card and
  // slice, and a third is refused with nothing launched. The approach stops there, and another card still lands.
  async repairBudget() {
    // The gate policy fails while the slice says goodbye.
    const k = stage("repair-budget", ["PIL-1", "PIL-2"], { gates: { ...GATES, files: { "hello.sh": "#!/bin/sh\n! /usr/bin/grep -rq goodbye docs/level2\n" } } });
    let allocation = write(k, "PIL-1", "goodbye\n");
    const corrections: string[] = [];
    const budgets: unknown[] = [];
    let third = { exit: 0 as number | null, json: {} as Record<string, any>, raw: "" };
    for (let i = 0; i < 3; i++) {
      const x = await sealed(k, allocation);
      await stopped(k, allocation);
      accepted(k.route("run_gates", { operation: randomUUID(), candidate: x }), "run_gates");
      const gate = await until(`the gates for ${x}`, () => finals(k, "gates", x)[0]);
      budgets.push(read(k, gate.record).budget);
      plan(k, "PIL-1", [{ ready: true }, { lease: true }, { write: "docs/level2/PIL-1.md", text: `goodbye ${i + 1}\n` }, { finalise: true }]);
      const launches = launchRecords(k.records).length;
      const asked = k.route("request_repair", { operation: randomUUID(), failure: gate.record });
      if (i === 2) {
        third = asked;
        note("a third correction on the budget key is refused as repair-budget and launches nothing",
          codeOf(asked) === "repair-budget" && launchRecords(k.records).length === launches, asked.raw);
        break;
      }
      allocation = accepted(asked, `request_repair ${i + 1}`).receipt?.allocation ?? asked.json.result?.receipt?.allocation;
      corrections.push(allocation);
    }
    note("each failed gate run is a failure record charged to the card and slice, and both corrections are charged to it",
      budgets.length === 3 && budgets.every((b) => b === "slice:PIL-1") && corrections.every((a) => read(k, `launches/${a}`).repair === "slice:PIL-1"),
      JSON.stringify(budgets) + third.raw);
    const other = await sealed(k, write(k, "PIL-2"));
    await gated(k, other);
    await reviewed(k, other, "PIL-2");
    const landed = k.route("land", { operation: randomUUID(), candidate: other });
    note("another card still lands after the approach stops", landed.json.status === "done", landed.raw);
  },

  // R-JSTK-34, R-JSTK-33 and R-JSTK-36: a run ends passed, failed, timed-out, stopped or interrupted, one final event
  // each, and only passed counts. A run whose host is killed is read by a lookup, the line check and another host call,
  // none of which reports it running: the first records it interrupted, once. The operation's repeat answers its first
  // receipt byte for byte, and its lookup answers it answered, interrupted. A new operation is a new run naming the one
  // it follows, and the first run's folder and record stay as they were.
  async runEnds() {
    const k = stage("run-ends", ["PIL-1", "PIL-2", "PIL-3"], { gates: { ...GATES, files: { "hello.sh":
      "#!/bin/sh\nif /usr/bin/grep -rq slow docs/level2; then /bin/sleep 60; fi\nif /usr/bin/grep -rq fail docs/level2; then exit 1; fi\nexec /usr/bin/grep -rq hello docs/level2\n" } } });
    fs.writeFileSync(path.join(k.home, "fixture-run-limit"), "8s");
    const x: Record<string, string> = {};
    for (const [id, text] of [["PIL-1", "hello"], ["PIL-2", "hello fail"], ["PIL-3", "hello slow"]] as const) {
      const allocation = write(k, id, `${text} from ${id}\n`);
      x[id] = await sealed(k, allocation);
      await stopped(k, allocation);
    }
    for (const id of ["PIL-1", "PIL-2", "PIL-3"]) {
      accepted(k.route("run_gates", { operation: randomUUID(), candidate: x[id] }), `run_gates ${id}`);
      await until(`the gates for ${id}`, () => finals(k, "gates", x[id])[0], 90_000);
    }
    const slow = x["PIL-3"]!;
    // A run whose host is killed while its check runs.
    const lost = randomUUID();
    const host = k.routeLater("run_gates", { operation: lost, candidate: slow });
    const index = await until("the lost run's check", () => running(k).find((r) => r.operation.endsWith(`/${lost}`) && r.check_group > 0));
    if (!(index.group > 1)) throw new Error(`the run leads no process group of its own: ${JSON.stringify(index)}`);
    process.kill(-index.group, "SIGKILL");
    await host;
    const recorded = () => finals(k, "gates", slow).filter((e) => e.outcome === "interrupted");
    const before = recorded().length;
    const looked = k.route("lookup", { operation: lost });
    const byLookup = recorded().length;
    const line = k.route("line_check", {});
    const board = k.route("read_board", { lanes: ["ready", "doing", "review"] });
    const gate = read(k, recorded()[0]?.record ?? "none");
    const checkGone = await until("the lost run's check ended", () => {
      try { process.kill(-index.check_group, 0); return false; } catch { return true; }
    }, 5_000).catch(() => false);
    note("R-JSTK-33 a lookup, the line check and a host call each read a run whose host was killed, none reports it running, and the first records it interrupted, with its event, once",
      before === 0 && byLookup === 1 && recorded().length === 1 && line.exit === 0 && board.exit === 0 && running(k).length === 0 && checkGone &&
      gate.outcome === "interrupted" && gate.run === index.run && read(k, `${index.run}/result`).outcome === "interrupted",
      JSON.stringify({ before, byLookup, gate, running: running(k) }) + looked.raw);
    const folders = () => fs.readdirSync(path.join(k.records, "runs/gates")).length;
    const runs = folders();
    const repeat = k.route("run_gates", { operation: lost, candidate: slow });
    const again = k.route("run_gates", { operation: lost, candidate: slow });
    const op = readJSON(path.join(k.records, "operations", `${createHash("sha256").update(`${k.kitchenId}/chiperus/${lost}`).digest("hex")}.json`));
    note("R-JSTK-36 the interrupted operation's repeat answers its first receipt byte for byte and runs nothing",
      repeat.raw === again.raw && same(repeat.json, op.receipt) && repeat.json.status === "accepted" && folders() === runs, repeat.raw + again.raw);
    const lookedAgain = k.route("lookup", { operation: lost }).json.result;
    note("R-JSTK-36 the lookup answers it answered, interrupted, naming its record and run",
      looked.json.result?.state === "answered" && looked.json.result?.outcome?.outcome === "interrupted" && looked.json.result?.outcome?.run === index.run &&
      same(lookedAgain, looked.json.result), looked.raw);
    // A new operation for the same candidate, stopped when Chiperus's grant is revoked while its check runs.
    const firstRecord = fs.readFileSync(path.join(k.records, `${recorded()[0]!.record}.json`), "utf8");
    const firstFolder = folderFiles(k, index.run);
    const retry = k.routeLater("run_gates", { operation: randomUUID(), candidate: slow });
    const next = await until("the retry's check", () => running(k).find((r) => r.check_group > 0));
    k.must("actor revoke", k.chef("__fixture-actor-revoke", k.code));
    await retry;
    const stop = await until("the stopped run", () => finals(k, "gates", slow).find((e) => e.outcome === "stopped"), 30_000);
    k.must("actor grant", k.chef("__fixture-actor-grant", k.code, k.chiperusKey));
    const followed = read(k, stop.record);
    note("R-JSTK-36 a new operation is a new run whose record and folder name the interrupted run it follows, and the interrupted run's folder and record are unchanged",
      next.run !== index.run && followed.run === next.run && followed.follows === index.run && read(k, `${next.run}/run`).follows === index.run &&
      same(folderFiles(k, index.run), firstFolder) && fs.readFileSync(path.join(k.records, `${recorded()[0]!.record}.json`), "utf8") === firstRecord,
      JSON.stringify(followed));
    const ends = finals(k, "gates").map((e) => e.outcome).sort();
    note("R-JSTK-34 the five runs end passed, failed, timed-out, interrupted and stopped, one final event each",
      JSON.stringify(ends) === JSON.stringify(["failed", "interrupted", "passed", "stopped", "timed-out"]), JSON.stringify(ends));
    plan(k, "PIL-1.review", [{ ready: true }, { decide: { findings: "Fine." } }, { exit: 0 }]);
    const asked = ["PIL-2", "PIL-3", "PIL-1"].map((id) => codeOf(k.route("request_review", { operation: randomUUID(), candidate: x[id], card: id })));
    note("R-JSTK-34 only passed counts as a pass: a review is refused for want of a passed gate run after each other end",
      same(asked, ["no-gate-receipt", "no-gate-receipt", undefined]), JSON.stringify(asked));
  },

  // R-JSTK-31: each run has its own folder, runs/<job>/<UTC time>_<run ID>/, holding each step's stdout, stderr and
  // result. Two gate runs, the check on main and verification, each of two steps, each write only their own folder,
  // and each record names its run and the digest of every file in it.
  async runFolders() {
    const notes = { id: "notes", run: ["/usr/bin/grep", "-q", "notes", "docs/level2/PIL-1-notes.md"], inputs: ["docs/level2"] };
    const k = stage("run-folders", ["PIL-1"], {
      checks: [checkOf("PIL-1"), notes],
      gates: { ...GATES, checks: [["hello.sh"], ["notes.sh"]], files: {
        "hello.sh": "#!/bin/sh\necho checking hello\nexec /usr/bin/grep -rq hello docs/level2\n",
        "notes.sh": "#!/bin/sh\necho checking notes >&2\nexec /usr/bin/grep -rq notes docs/level2\n",
      } },
    });
    const x = await sealed(k, write(k, "PIL-1"));
    await gated(k, x);
    accepted(k.route("run_gates", { operation: randomUUID(), candidate: x }), "run_gates again");
    await until("the second gates", () => finals(k, "gates", x)[1]);
    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }), "land");
    const check = await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    const file = path.join(k.plans, ".plans/pilot/work/cards/PIL-1.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("suggestions:", "  - id: a2\n    text: Check 2\n    how: command\n    command: notes\n    check: notes\n    claim: null\n    verified: null\nsuggestions:"));
    git(k.plans, "-c", "user.name=Ben", "-c", "user.email=ben@example.test", "commit", "-qm", "a second check", "--", file);
    k.must("plans adopt", k.chef("__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD")));
    const verified = k.route("verify_card", { operation: randomUUID(), card: "PIL-1" });
    const verification = verified.json.result ?? {};
    const gates = finals(k, "gates", x).map((e) => read(k, e.record));
    const recs = [...gates, verification];
    const runs = [...recs.map((r) => r.run as string), read(k, check.record).run as string];
    const shape = (run: string, job: string) => new RegExp(`^runs/${job}/\\d{8}T\\d{6}Z_[0-9a-f-]{36}$`).test(run);
    const steps = ["result.json", "run.json", "step-1.json", "step-1.stderr", "step-1.stdout", "step-2.json", "step-2.stderr", "step-2.stdout"];
    note("R-JSTK-31 two gate runs, the check on main and verification each have their own folder under runs/<job>/<UTC time>_<run ID>/",
      new Set(runs).size === 4 && shape(runs[0]!, "gates") && shape(runs[1]!, "gates") && shape(runs[2]!, "verify") && shape(runs[3]!, "main-check"), JSON.stringify(runs) + verified.raw);
    note("R-JSTK-31 each folder holds each step's stdout, stderr and result, written by its own run",
      runs.every((r) => JSON.stringify(Object.keys(folderFiles(k, r))) === JSON.stringify(steps) && read(k, `${r}/run`).run === r) &&
      fs.readFileSync(path.join(k.records, runs[0]!, "step-1.stdout"), "utf8") === "checking hello\n" &&
      fs.readFileSync(path.join(k.records, runs[0]!, "step-2.stderr"), "utf8").endsWith("checking notes\n"),
      JSON.stringify(runs.map((r) => Object.keys(folderFiles(k, r)))));
    note("R-JSTK-31 each gate and verification record names its run and the digest of each file in its folder",
      recs.every((r) => same(r.files, folderFiles(k, r.run))) && verification.passed === true, JSON.stringify(recs.map((r) => r.files)));
  },

  // R-PLANS-17: inline evidence over 64 KiB or not text is refused by the writer, naming why, with the plans unchanged.
  // A stored item reaches a cook or Chiperus only on a request signed under the chef's grant, and only when its bytes
  // match the SHA-256 its record names; otherwise the read is refused naming the reason and returns nothing.
  async storedEvidence() {
    const k = stage("stored-evidence", ["PIL-1"]);
    const allocation = write(k, "PIL-1");
    const x = await sealed(k, allocation);
    await gated(k, x);
    const version = (k.route("read_board", { lanes: ["ready", "doing", "review"] }).json.result?.cards ?? []).find((c: { id: string }) => c.id === "PIL-1")?.version;
    const before = git(k.plans, "rev-parse", "HEAD");
    const claims = ["x".repeat(64 * 1024 + 1), "a log\u0000with a NUL"].map((evidence) => k.chef("__fixture-plans-write", k.code,
      JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "claim", item: "a1", result: "pass", evidence }] }] })));
    note("R-PLANS-17 the writer refuses inline evidence over 64 KiB and evidence that is not text, naming why, and writes nothing",
      /"code":"evidence-too-large"/.test(claims[0]!.stdout) && /"code":"evidence-not-text"/.test(claims[1]!.stdout) && git(k.plans, "rev-parse", "HEAD") === before,
      claims.map((c) => c.stdout + c.stderr).join("\n"));
    const patch = path.join(k.records, "review", allocation, "candidate.patch");
    const sealedBytes = fs.readFileSync(patch);
    const stranger = generateKeyPairSync("ed25519").privateKey;
    const unsigned = k.route("get_review", { candidate: x }, { by: stranger });
    note("R-PLANS-17 a store read without the chef's proof is refused and returns nothing", unsigned.json.status !== "done" && !unsigned.raw.includes("hello from PIL-1"), unsigned.raw);
    fs.appendFileSync(patch, "+tampered\n");
    const launches = launchRecords(k.records).length;
    plan(k, "PIL-1.review", [{ ready: true }, { decide: { findings: "Fine." } }, { exit: 0 }]);
    const asked = k.route("request_review", { operation: randomUUID(), candidate: x, card: "PIL-1" });
    const got = k.route("get_review", { candidate: x });
    note("R-PLANS-17 a stored diff whose bytes do not match its recorded SHA-256 is refused for the reviewing cook and for Chiperus, and nothing is returned or launched",
      codeOf(asked) === "store-mismatch" && codeOf(got) === "store-mismatch" && !got.raw.includes("tampered") && launchRecords(k.records).length === launches, asked.raw + got.raw);
    fs.writeFileSync(patch, sealedBytes);
    const intact = k.route("get_review", { candidate: x });
    note("the intact stored diff is returned as sealed", intact.json.result?.diff === sealedBytes.toString(), intact.raw);
  },

  // R-JSTK-40: each level 3 write route killed by its own SIGKILL at each of its named points. The repeat answers what
  // the route's table gives for the last commit point passed, a second repeat answers the same bytes, the same ID with
  // changed input is a conflict, and each effect and final event happened once.
  async crashes() {
    const k = stage("crashes", ["PIL-1", "PIL-2"], { gates: { ...GATES, files: { "hello.sh": "#!/bin/sh\n! /usr/bin/grep -rq goodbye docs/level2\n" } } });
    const writer = write(k, "PIL-1"), failing = write(k, "PIL-2", "goodbye from PIL-2\n");
    const x = await sealed(k, writer), y = await sealed(k, failing);
    await stopped(k, writer);
    await stopped(k, failing);
    const crashed = (name: string, request: Record<string, unknown>, point: string) => k.route(name, request, { env: { JSTACK_CRASH_AT: point } }).exit === null;
    const replay = (name: string, request: Record<string, unknown>, changed: Record<string, unknown>) => {
      const first = k.route(name, request), second = k.route(name, request), other = k.route(name, { ...request, ...changed });
      return { first: first.json, ok: first.raw === second.raw && other.json.code === "conflict", raw: `${first.raw}\n${second.raw}\n${other.raw}` };
    };
    const idOf = (op: string) => createHash("sha256").update(`${k.kitchenId}/chiperus/${op}`).digest("hex").slice(0, 24);
    const eventsOf = (record: string) => k.events().filter((e) => e.record === record);
    const launchOf = (op: string) => launchRecords(k.records).filter((l) => l.operation === `${k.kitchenId}/chiperus/${op}`);

    for (const point of ["slot-recorded", "slot-admitted", "slot-receipt", "gates-ran"]) {
      const request = { operation: randomUUID(), candidate: x }, gate = `gates/${idOf(request.operation)}`;
      const killed = crashed("run_gates", request, point), r = replay("run_gates", request, { candidate: y });
      const ok = point === "slot-recorded"
        ? r.first.code === "interrupted" && !fs.existsSync(path.join(k.records, `${gate}.json`)) && eventsOf(gate).length === 0
        : r.first.status === "accepted" && r.first.receipt?.gate === gate && read(k, gate).outcome === "interrupted" &&
          eventsOf(gate).length === 1 && !running(k).some((i) => i.operation.endsWith(`/${request.operation}`));
      note(`R-JSTK-40 run_gates killed at ${point}: the repeat answers ${point === "slot-recorded" ? "interrupted, with no run" : "its gate, ended interrupted once"}`, killed && ok && r.ok, r.raw);
    }
    accepted(k.route("run_gates", { operation: randomUUID(), candidate: x }), "run_gates PIL-1");
    await until("the passed gates for PIL-1", () => finals(k, "gates", x).find((e) => e.outcome === "passed"), 90_000);
    accepted(k.route("run_gates", { operation: randomUUID(), candidate: y }), "run_gates PIL-2");
    const failed = await until("the failed gates for PIL-2", () => finals(k, "gates", y).find((e) => e.outcome === "failed"), 90_000);

    for (const point of ["slot-recorded", "slot-admitted", "slot-receipt"]) {
      const request = { operation: randomUUID(), candidate: x, card: "PIL-1" };
      const killed = crashed("request_review", request, point), r = replay("request_review", request, { card: "PIL-2" });
      const mine = launchOf(request.operation);
      const ok = point === "slot-recorded" ? r.first.code === "interrupted" && mine.length === 0
        : r.first.status === "accepted" && mine.length === 1 && mine[0]!.role === "review" && r.first.receipt?.allocation === mine[0]!.allocation;
      note(`R-JSTK-40 request_review killed at ${point}: the repeat answers ${point === "slot-recorded" ? "interrupted, with no launch" : "the one review launch it admitted"}`, killed && ok && r.ok, r.raw);
    }
    for (const point of ["slot-recorded", "slot-admitted"]) {
      const request = { operation: randomUUID(), failure: failed.record };
      const killed = crashed("request_repair", request, point), r = replay("request_repair", request, { failure: `${failed.record}x` });
      const mine = launchOf(request.operation);
      const ok = point === "slot-recorded" ? r.first.code === "interrupted" && mine.length === 0
        : r.first.status === "accepted" && mine.length === 1 && r.first.receipt?.allocation === mine[0]!.allocation && r.first.receipt?.budget === mine[0]!.repair;
      note(`R-JSTK-40 request_repair killed at ${point}: the repeat answers ${point === "slot-recorded" ? "interrupted, with no launch" : "the one correction it admitted"}`, killed && ok && r.ok, r.raw);
    }
    // The launches the kills admitted were never prepared: once the launch patience passes they are undone.
    await sleep(3500);
    k.route("line_check", {});

    await reviewed(k, x, "PIL-1");
    accepted(k.route("land", { operation: randomUUID(), candidate: x }), "land");
    await until("the check on main", () => finals(k, "main-check", x)[0], 90_000);
    for (const point of ["slot-recorded", "slot-admitted"]) {
      const request = { operation: randomUUID(), card: "PIL-1" }, record = `verifications/${idOf(request.operation)}`;
      const killed = crashed("verify_card", request, point), r = replay("verify_card", request, { card: "PIL-2" });
      const ok = point === "slot-recorded" ? r.first.code === "interrupted" && !fs.existsSync(path.join(k.records, `${record}.json`))
        : r.first.status === "done" && r.first.result?.verification === idOf(request.operation) && read(k, record).passed === true &&
          eventsOf(record).filter((e) => e.final).length === 1;
      note(`R-JSTK-40 verify_card killed at ${point}: the repeat answers ${point === "slot-recorded" ? "interrupted, with no verification" : "the one verification it wrote"}`, killed && ok && r.ok, r.raw);
    }
    const version = (k.route("read_board", { lanes: ["review"] }).json.result?.cards ?? []).find((c: { id: string }) => c.id === "PIL-1")?.version;
    const move = { operation: randomUUID(), card: "PIL-1", version, action: "move", value: "done" };
    const killed = crashed("card_edit", move, "card-edit-committed"), r = replay("card_edit", move, { value: "review" });
    const commits = git(k.plans, "log", "--format=%H", "-F", "--grep", `chiperus/${move.operation}`).split("\n").filter(Boolean).length;
    note("R-JSTK-40 card_edit's move to Done killed after its plans commit: the repeat answers done with that one commit", killed && r.first.status === "done" && commits === 1 && r.ok, r.raw);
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
