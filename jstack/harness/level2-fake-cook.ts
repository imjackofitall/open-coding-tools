// A stand-in for the managed Chipolata cook, for level2-cases.ts: it speaks jstack's launch protocol exactly as the
// real cook does (the launch request on descriptor 0, the hand-in pair on 3 and 4, the card channel on 5 and 6, and the
// cook's journal and check log in ~/.chipolata-sessions), and does what its plan says, so each case can put jstack's
// launcher in one state on purpose. Its plan is home/cook-plans/<card>.json, a list of steps:
//   {"ready": true}                     send ready; stop unless the answer is go
//   {"lease": true}                     check the lease; park when asked, stop when not held
//   {"leaseLoop": true}                 check the lease every 200 ms until a park or a lost lease
//   {"write": PATH, "text": T}          write a file in the station
//   {"send": {...}}                     send one card channel request
//   {"close": {...}}                    send one card channel request, then close the channel without reading
//   {"wait": FILE}                      wait until FILE exists under home
//   {"finalise": true}                  ask to finalise; on yes commit everything, write the journal, hand in
//   {"finalise": "hold"}                the same, holding the hand-in until home/release-completion exists
//   {"finalise": "later"}               the same, leaving the hand-in to a later {"complete": true}
//   {"exit": N}                         exit with N
//   {"crash": POINT}                    kill itself with SIGKILL when home/crash-at names POINT
//   {"look": PATH}                      log the station's HEAD and PATH's text, or null when it is missing
//   {"journal": [RECORD, ...]}          start its journal with the ready record and these records
// Every request and answer goes to home/cook-log/<allocation>.jsonl, the cook's start to home/cook-started, and its
// environment to home/cook-env/<allocation>.json.
// Asked for its sandbox profile (--managed-profile ROOT SCRATCH), it prints home/cook-profile when a case wrote one,
// else the real Chipolata's, from the build named in __REAL_CHIPOLATA__.
export const FAKE_COOK = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const home = process.env.HOME;
if (process.argv[2] === "--managed-profile") {
  if (fs.existsSync(home + "/cook-profile")) process.stdout.write(fs.readFileSync(home + "/cook-profile"));
  else process.stdout.write(spawnSync("__REAL_CHIPOLATA__", process.argv.slice(2), { encoding: "utf8" }).stdout);
  process.exit(0);
}
const req = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(home + "/cook-started", req.AllocationID + "\\n");
fs.mkdirSync(home + "/cook-env", { recursive: true });
fs.writeFileSync(home + "/cook-env/" + req.AllocationID + ".json", JSON.stringify(process.env));
const plan = JSON.parse(fs.readFileSync(home + "/cook-plans/" + req.Card + ".json", "utf8"));
fs.mkdirSync(home + "/cook-log", { recursive: true });
const log = (m) => fs.appendFileSync(home + "/cook-log/" + req.AllocationID + ".jsonl", JSON.stringify(m) + "\\n");
let n = 0, pending = "", held = null;
const readLine = () => {
  for (;;) {
    const at = pending.indexOf("\\n");
    if (at >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); return JSON.parse(line); }
    const buf = Buffer.alloc(65536);
    const got = fs.readSync(6, buf);
    if (got === 0) return null;
    pending += buf.toString("utf8", 0, got);
  }
};
const ask = (body) => {
  const m = { request: "r" + ++n, ...body };
  fs.writeSync(5, JSON.stringify(m) + "\\n");
  const a = readLine();
  log({ sent: m, got: a });
  return a;
};
// Like the real cook, its commits run the station's gate.
const git = (...args) => spawnSync("/usr/bin/git", ["-c", "user.name=Cook", "-c", "user.email=cook@jstack.invalid", ...args], { cwd: req.Station, encoding: "utf8" });
const park = () => {
  git("add", "-A");
  git("commit", "-qm", "wip: park " + req.Slice);
  ask({ verb: "parked", commit: git("rev-parse", "HEAD").stdout.trim() });
  process.exit(0);
};
const lease = () => {
  const a = ask({ verb: "lease" });
  if (!a || !a.held) process.exit(3);
  if (a.park) park();
};
for (const step of plan) {
  if (step.ready) { const a = ask({ verb: "ready", allocation: req.AllocationID }); if (!a || a.verb !== "go") process.exit(3); }
  if (step.lease) lease();
  if (step.leaseLoop) for (;;) { lease(); spawnSync("/bin/sleep", ["0.2"]); }
  if (step.write) { fs.mkdirSync(require("node:path").dirname(req.Station + "/" + step.write), { recursive: true }); fs.writeFileSync(req.Station + "/" + step.write, step.text); }
  if (step.send) ask(step.send);
  if (step.close) {
    const m = { request: "r" + ++n, ...step.close };
    fs.writeSync(5, JSON.stringify(m) + "\\n");
    fs.closeSync(5);
    fs.closeSync(6);
    log({ sent: m, closed: true });
  }
  if (step.wait) while (!fs.existsSync(home + "/" + step.wait)) spawnSync("/bin/sleep", ["0.1"]);
  if (step.journal) {
    const dir = home + "/.chipolata-sessions";
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const assignment = { slice: req.Slice, holder: req.Holder, card: req.Card, allocationId: req.AllocationID };
    const records = [{ type: "ready", workspace: req.Station, assignment }, ...step.journal];
    fs.writeFileSync(dir + "/" + randomUUID() + ".jsonl", records.map((r, i) => JSON.stringify({ version: 1, seq: i + 1, ...r }) + "\\n").join(""), { mode: 0o600 });
  }
  if (step.exit !== undefined) process.exit(step.exit);
  if (step.crash && fs.existsSync(home + "/crash-at") && fs.readFileSync(home + "/crash-at", "utf8").trim() === step.crash) process.kill(process.pid, "SIGKILL");
  if (step.look) {
    const file = req.Station + "/" + step.look;
    log({ look: step.look, head: git("rev-parse", "HEAD").stdout.trim(), text: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null });
  }
  if (step.finalise) {
    fs.writeSync(3, Buffer.from([1]));
    const answer = Buffer.alloc(1);
    const got = fs.readSync(4, answer);
    log({ finalise: got === 1 ? answer[0] : null });
    if (got !== 1 || answer[0] !== 1) process.exit(3);
    git("add", "-A");
    const made = git("commit", "-qm", req.Card + " " + req.Slice + ": hand-in");
    log({ commit: made.status, stderr: made.stderr });
    const commit = git("rev-parse", "HEAD").stdout.trim();
    const session = randomUUID(), logId = randomUUID(), fin = randomUUID();
    const dir = home + "/.chipolata-sessions";
    fs.mkdirSync(dir + "/" + session + ".logs", { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    fs.writeFileSync(dir + "/" + session + ".logs/" + logId + ".json", JSON.stringify({ stdout: "", stderr: "" }), { mode: 0o600 });
    const hash = createHash("sha256").update(JSON.stringify([home + "/.chipolata/libexec/bun", "--config=/dev/null", "--no-install", "--no-env-file", "-e", req.Check])).digest("hex");
    const assignment = { slice: req.Slice, holder: req.Holder, card: req.Card, allocationId: req.AllocationID };
    const records = [
      { type: "ready", workspace: req.Station, assignment },
      { type: "mutation-start", name: "station-finalize", id: fin, path: req.Slice },
      { type: "plate_ready", assignment, commit, evidence: { check: hash, status: 0, log: { id: logId, bytes: 0 } } },
      { type: "mutation-end", id: fin, status: "completed" },
      { type: "termination", status: "completed" },
    ].map((r, i) => JSON.stringify({ version: 1, seq: i + 1, sessionId: session, ...r }) + "\\n").join("");
    fs.writeFileSync(dir + "/" + session + ".jsonl", records, { mode: 0o600 });
    if (step.finalise === "hold") while (!fs.existsSync(home + "/release-completion")) spawnSync("/bin/sleep", ["0.1"]);
    held = { sessionId: session, commit };
  }
  if (step.complete || (step.finalise && step.finalise !== "later")) {
    fs.writeSync(3, JSON.stringify(held));
    fs.closeSync(3);
    log({ completion: held.commit });
  }
}
`;
