// The whole OCT loop, end to end, on a throwaway kitchen: a card proposed and moved to Ready, a cook opened on it,
// its plate handed in, reviewed, landed by integrate, verified and moved to Done. Each part has its own
// tests; this one catches the loop breaking between them. Run: bun test jstack/e2e/loop.test.ts
//
// The kitchen is a fresh clone of this repo at HEAD, with a bare remote beside it that only a signed push moves.
// Stand-ins for the installed launcher and Nodeterm live under a throwaway HOME: no model, no network, no real canvas.
// The checkout's own tools still open the cook and manage the station and card.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { q } from "../cli/quote.ts";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
const OPEN_COOK = fileURLToPath(new URL("../executive-chef/open-cook.ts", import.meta.url));
const HOOKS = fileURLToPath(new URL("../git-hooks", import.meta.url));
// The loop's stand-in launcher sits in its throwaway HOME; this preload makes that HOME the login account's for the
// loop's own Bun processes, since jstack reads the account from its user record (DEST-1).
const ACCOUNT = fileURLToPath(new URL("../dashboard/core/account.testkit.ts", import.meta.url));
const SLICE = "LOOP1";
const ANSWER = "answer.txt";
const AREA = "Loop";
const TITLE = "Answering the loop";
const SLICE_CHECK = `.scratch/orchestration/checks/${SLICE}.ts`;
const CHECK = `grep -qx cooked ${ANSWER}`;
// A card needs five proposed checks; every one is a command, so card verify can prove them all.
const CHECKS = [
  ["answer.txt says cooked", CHECK],
  ["answer.txt is tracked", `git ls-files --error-unmatch ${ANSWER}`],
  ["answer.txt is one line", `test "$(wc -l <${ANSWER})" -eq 1`],
  ["the kitchen keeps its jstack", "test -f jstack/cli/jstack.ts"],
  ["the answer came in a feat commit", `git log -1 --format=%s -- ${ANSWER} | grep -q '^feat'`],
];

// A stand-in Nodeterm: opens the requested command in its cwd, and keeps the canvas as `list` lines.
const nodeterm = (launcher: string) => `
set -eu
expected=${q(`${q(launcher)} launch cook`)}
echo "$*" >>"$HOME/calls"
canvas=$HOME/canvas
touch "$canvas"
for a; do
  case $a in
    --cmd=*) cmd=\${a#*=} ;; --cwd=*) cwd=\${a#*=} ;;
    --node=* | --nodes=*) node=\${a#*=} ;;
    --label=*) label=\${a#*=} ;; --title=*) title=\${a#*=} ;;
  esac
done
n=$(($(wc -l <"$canvas") + 1))
case $1 in
list) cat "$canvas" ;;
open-terminal)
  [ "$cmd" = "$expected" ] || { echo "unexpected cook command: $cmd" >&2; exit 1; }
  (cd "$cwd" && exec /bin/bash -c "$cmd") </dev/null >"$HOME/cook.log" 2>&1 &
  echo $! >"$HOME/cook.pid"
  echo "term-e2e-$n [terminal] cook @ 0,0 768×432" >>"$canvas"
  echo "opened term-e2e-$n" ;;
group)
  sed "s/^$node .*/& in group-e2e-$n/" "$canvas" >"$canvas.new" && mv "$canvas.new" "$canvas"
  echo "group-e2e-$n [group] $label @ 0,0 1028×1100" >>"$canvas"
  echo "grouped group-e2e-$n" ;;
rename)
  awk -v id="$node" -v title="$title" '$1 == id { sub(/\\[terminal\\] .* @ /, "[terminal] " title " @ ") } { print }' "$canvas" >"$canvas.new"
  mv "$canvas.new" "$canvas" ;;
close) for id in $(echo "$node" | tr , ' '); do sed "/^$id /d" "$canvas" >"$canvas.new"; mv "$canvas.new" "$canvas"; done ;;
esac
exit 0
`;

// The exact launcher calls are the only way to reach the stub. Status has no inherited environment.
const broker = (kitchen: string, home: string) => `#!/bin/bash
set -eu
case "$#:\${1-}:\${2-}" in
  2:init:--status)
    [ "$PWD" = ${q(kitchen)} ] || { echo "status must check the kitchen" >&2; exit 1; }
    : > ${q(path.join(home, "approved"))} ;;
  2:launch:cook)
    [ -f ${q(path.join(home, "approved"))} ]
    [ "$PWD" = ${q(path.join(kitchen, ".stations", SLICE))} ]
    [ "$(git symbolic-ref HEAD)" = refs/heads/slice/${SLICE} ]
    "$E2E_BUN" --no-env-file -e '
      const [file, slice, card] = process.argv.slice(1);
      const lease = await Bun.file(file).json();
      if (lease.slice !== slice || !lease.holder || !lease.since || lease.card !== card)
        throw Error("expected a current, card-bound station lease");
    ' "$(git rev-parse --git-path jstack-lease.json)" ${SLICE} "$E2E_CARD"
    export COOK_SLICE=${SLICE}
    export COOK_EVENTS=${q(path.join(kitchen, ".scratch/orchestration/events"))}
    export COOK_CHECK=${q(`${q(process.execPath)} --no-install --no-env-file ${q(path.join(kitchen, SLICE_CHECK))}`)}
    # Match the installed binary's argv in ps while Bash finds the fake task on PATH.
    PATH=${q(home)}:$PATH exec -a "$0" /bin/bash launch cook ;;
  *) echo "unexpected launcher invocation: $*" >&2; exit 1 ;;
esac
`;

// The stub cook, in its station: writes $E2E_ANSWER, commits it, runs its check, claims the card's checks only when
// it passes, and hands in its plate as the pass extension (.omp/extensions/pass.ts) does: pass, or stuck.
const COOK = `set -eu
mkdir -p .scratch
trap 'rm -f .scratch/jstack-session.pid' EXIT
echo $$ >.scratch/jstack-session.pid
# open-cook looks for the managed launcher in ps once a second.
sleep 1.5
echo "$E2E_ANSWER" >${ANSWER}
git add ${ANSWER} && git commit -qm "feat: answer $E2E_ANSWER"
r=stuck
if bash -c "$COOK_CHECK"; then
  r=pass
  for i in a1 a2 a3 a4 a5; do
    "$E2E_BUN" --no-install --no-env-file "$E2E_JSTACK" card claim "$E2E_CARD" "$i" --result pass --evidence "$(git rev-parse --short HEAD)" --note "the stub's answer" || exit 1
  done
fi
mkdir -p "$COOK_EVENTS"
printf '{"key":"%s","result":"%s"}\\n' "$COOK_SLICE" "$r" >"$COOK_EVENTS/$COOK_SLICE.json"
`;

/** A throwaway kitchen: a clone of this repo at HEAD, its origin a bare remote, and the stand-ins its cook needs. */
function kitchen(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oct-e2e-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const k = path.join(tmp, "kitchen");
  const remote = path.join(tmp, "remote.git");
  const home = path.join(tmp, "home");
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const head = git(REPO, "rev-parse", "HEAD");
  git(tmp, "clone", "-q", "--bare", REPO, remote);
  git(remote, "update-ref", "refs/heads/main", head);
  git(remote, "symbolic-ref", "HEAD", "refs/heads/main");
  git(tmp, "clone", "-q", remote, k);
  // The kitchen's commits pass this checkout's gate, as its tools are this checkout's: a hooks path inside the
  // clone would run HEAD's hooks, and look for the gate's binary in a kitchen that has none built.
  for (const [key, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["maintenance.auto", "false"], ["gc.auto", "0"], ["core.hooksPath", HOOKS]]) git(k, "config", key, v);

  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(k, rel)), { recursive: true });
    fs.writeFileSync(path.join(k, rel), text);
  };
  // .plans, work, .scratch and kitchen.config are git-ignored here, as in this kitchen: none of them is committed.
  write(".plans/loop/README.md", "---\ntitle: Loop\nprefix: LP\nstatus: active\n---\n");
  write("kitchen.config", `[paths.shared]\ntrail = ".plans/trail"\ntodos = "work/todos"\n\n[tests]\ncommand = "${CHECK}"\n\n[team]\ncook = "omp"\n`);
  write(".plans/trail/loop.tsv", "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\n");
  write(".scratch/brief.md", `Owns: ${ANSWER}\nReader: the loop test\nChef: "answer cooked"\n`);
  write(SLICE_CHECK, `if (await Bun.file(${JSON.stringify(ANSWER)}).text() !== "cooked\\n") process.exit(1);\n`);
  const launcher = path.join(home, "Library/Application Support/jstack/bin/jstack");
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, broker(k, home), { mode: 0o700 });
  fs.writeFileSync(path.join(home, "launch"), COOK);
  const shim = path.join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(shim, nodeterm(launcher));

  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, JSTACK_ACCOUNT_STAND_IN: home, E2E_BUN: process.execPath, E2E_JSTACK: JSTACK };
  delete env.NODETERM_NODE_ID;
  const run = (file: string, args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ["--preload", ACCOUNT, file, ...args], { cwd: k, encoding: "utf8", env: { ...env, ...extra } });
  /** A jstack verb's envelope, its exit checked against the process's. */
  const jstack = (...args: string[]) => {
    const r = run(JSTACK, [...args, "--json"]);
    const out = JSON.parse(r.stdout);
    assert.equal(out.exit, r.status, r.stdout);
    return out;
  };
  const lane = (id: string) => jstack("card", "list").data.cards.find((c: { id: string }) => c.id === id)?.status;
  const canvas = () => fs.readFileSync(path.join(home, "canvas"), "utf8");
  const review = (head: string) =>
    write(`.scratch/orchestration/lanes/${SLICE}/review.md`, `PASS ${head}\nBy: reviewer-1\nCommand: git show ${head}:${ANSWER}\n`);
  return { k, remote, home, git, run, jstack, lane, canvas, review };
}

/** Steps shared by the tests: a card proposed with five command checks, moved to Ready, and a cook opened on it
 *  that answers `answer`; returns once the cook has finished, with its card and plate. */
async function cookUp(t: TestContext, answer: string) {
  const K = kitchen(t);
  const proposed = K.jstack("card", "propose", "loop", "--title", "The kitchen answers cooked", ...CHECKS.flatMap(([c, cmd]) => ["--check", c, "--command", cmd]), "--agent", "executive-chef");
  const card: string = proposed.data.id;
  assert.equal(K.lane(card), "idea", JSON.stringify(proposed.errors));
  for (const [n] of CHECKS.entries()) assert.equal(K.jstack("card", "decide", card, `s${n + 1}`, "accept", "--chef", "executive-chef").exit, 0);
  assert.equal(K.jstack("card", "move", card, "ready", "--chef", "executive-chef").exit, 0);
  assert.equal(K.lane(card), "ready");

  const opened = K.run(OPEN_COOK, [SLICE, "--card", card, "--brief", ".scratch/brief.md", "--check", SLICE_CHECK, "--area", AREA, "--title", TITLE], { E2E_ANSWER: answer, E2E_CARD: card });
  const log = path.join(K.home, "cook.log");
  const pidFile = path.join(K.home, "cook.pid");
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    t.after(() => alive(pid) && process.kill(pid));
  }
  assert.equal(opened.status, 0, `${opened.stderr}${fs.existsSync(log) ? fs.readFileSync(log, "utf8") : ""}`);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.equal(K.lane(card), "doing");
  assert.ok(fs.existsSync(path.join(K.k, ".stations", SLICE)), "open-cook made the station");
  const canvas = K.canvas();
  assert.match(canvas, new RegExp(`^term-e2e-\\d+ \\[terminal\\] ${TITLE} @ .* in group-e2e-\\d+$`, "m"), "the named cook's window is in its area's frame");
  assert.match(canvas, new RegExp(`^group-e2e-\\d+ \\[group\\] ${AREA} @ `, "m"), "the area frame is named");

  // The cook runs on after open-cook returns: wait for its process to end, a minute at most.
  for (let n = 0; alive(pid); n++) {
    assert.ok(n < 600, `the cook (pid ${pid}) still runs after a minute: ${fs.readFileSync(log, "utf8")}`);
    await sleep(100);
  }
  const plate = JSON.parse(fs.readFileSync(path.join(K.k, ".scratch/orchestration/events", `${SLICE}.json`), "utf8"));
  assert.equal(K.git(K.k, "log", "-1", "--format=%s", `slice/${SLICE}`), `feat: answer ${answer}`);
  return { ...K, card, plate, main: K.git(K.remote, "rev-parse", "main") };
}

function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

// Each test runs a whole loop in seconds, and its cook may take up to a minute, past the runner's default timeout.
const LOOP = { timeout: 120_000 };

test("OCT-E2E-1 a Ready card goes through cook, pass, review, land and verify to Done", LOOP, async (t) => {
  const K = await cookUp(t, "cooked");
  assert.equal(K.plate.result, "pass");

  const station = path.join(K.k, ".stations", SLICE);
  const candidate = K.git(station, "rev-parse", "HEAD");
  assert.equal(K.git(station, "show", `${candidate}:${ANSWER}`), "cooked");
  K.review(candidate);

  const landed = K.jstack("integrate", SLICE);
  assert.equal(landed.exit, 0, JSON.stringify(landed.errors));
  const sliceHead = landed.data.land.to;
  assert.equal(K.git(K.k, "rev-parse", "main"), sliceHead, "main lands at the cook's commit");
  // Only a chef-signed push leaves the machine (api-contract, "Settled while building"): unsigned, the landing stays local.
  assert.equal(K.git(K.remote, "rev-parse", "main"), K.main, "the remote is untouched without a signed push");
  assert.ok(!fs.existsSync(station), "the station is removed");
  assert.doesNotMatch(K.canvas(), /\[terminal\]/, "the cook's window is closed");
  assert.match(fs.readFileSync(path.join(K.k, ".plans/trail/loop.tsv"), "utf8"), new RegExp(`\\tintegrate\\tlanded\\t.*\\tdone\\t${SLICE}\\n$`));

  const verified = K.jstack("card", "verify", K.card, "--agent", "taster-1");
  assert.equal(verified.exit, 0, JSON.stringify(verified.errors));
  const items = K.jstack("card", "show", K.card).data.acceptance;
  assert.deepEqual(items.map((i: { claim: { result: string }; verified: { result: string; by: string } }) => [i.claim?.result, i.verified?.result, i.verified?.by]), Array(5).fill(["pass", "pass", "taster-1"]));

  assert.equal(K.jstack("card", "move", K.card, "done", "--chef", "executive-chef").exit, 0);
  assert.equal(K.lane(K.card), "done");
});

test("OCT-E2E-2 a cook whose change fails its check never lands, and its card stays in Doing", LOOP, async (t) => {
  const K = await cookUp(t, "burnt");
  assert.equal(K.plate.result, "stuck");
  K.review(K.git(K.k, "rev-parse", `slice/${SLICE}`));

  const refused = K.jstack("integrate", SLICE);
  assert.deepEqual([refused.exit, refused.errors[0]?.code], [3, "card-command-failed"]);
  assert.equal(K.git(K.remote, "rev-parse", "main"), K.main, "the remote's main has not moved");
  assert.ok(fs.existsSync(path.join(K.k, ".stations", SLICE)), "the station stays for the cook to fix");
  assert.equal(K.lane(K.card), "doing");
});

test("OCT-E2E-3 a passing cook cannot land a code change without an independent review", LOOP, async (t) => {
  const K = await cookUp(t, "cooked");
  assert.equal(K.plate.result, "pass");
  const main = K.git(K.k, "rev-parse", "main");
  const station = path.join(K.k, ".stations", SLICE);
  const head = K.git(station, "rev-parse", "HEAD");

  const refused = K.jstack("integrate", SLICE);
  assert.deepEqual([refused.exit, refused.errors[0]?.code], [3, "lane-evidence"]);
  assert.match(refused.errors[0].message, /review\.md is missing/);
  assert.equal(K.git(K.k, "rev-parse", "main"), main, "local main has not moved");
  assert.equal(K.git(K.remote, "rev-parse", "main"), K.main, "remote main has not moved");
  assert.equal(K.git(station, "rev-parse", "HEAD"), head, "the station remains at the candidate");
});
