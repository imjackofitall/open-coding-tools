// A bound level 3 fixture kitchen for level3-cases.ts and level3-acceptance.ts: level2-kitchen.ts's kitchen at level 3
// with a gate policy, and a stand-in cook installed as Chipolata. A writing cook is level2-fake-cook.ts. A reviewing
// cook is the stand-in below: it speaks the decision channel exactly as the real reviewer does (the launch request on
// descriptor 0, requests on 3 and answers on 4, each decision signed under jstack's domain tag) and does what its plan
// says, so a case can sign a decision with the wrong identity on purpose. Its plan is home/cook-plans/<card>.review.json:
//   {"ready": true}                       send ready; stop unless the answer is go
//   {"saveKey": NAME}                     write its reviewer seed to home/NAME
//   {"wait": FILE}                        wait until FILE exists under home
//   {"decide": {...}, "key": NAME}        sign one decision, its fields the review's own overridden by decide, with
//                                         the seed in home/NAME or its own; a value "@NAME" is home/NAME's text
//   {"exit": N}                           exit with N
// Every request and answer goes to home/cook-log/<allocation>.jsonl. A writing cook's plan is its slice's,
// home/cook-plans/<card>.<slice>.json, when there is one, else its card's.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FAKE_COOK } from "./level2-fake-cook.ts";
import { debugChipolata, type Kitchen, stageKitchen, type StageOptions } from "./level2-kitchen.ts";

const FAKE_REVIEWER = `
const fs = require("node:fs");
const { createPrivateKey, sign, randomUUID } = require("node:crypto");
const home = process.env.HOME;
const req = JSON.parse(__input);
const plan = JSON.parse(fs.readFileSync(home + "/cook-plans/" + req.Card + ".review.json", "utf8"));
fs.mkdirSync(home + "/cook-log", { recursive: true });
const log = (m) => fs.appendFileSync(home + "/cook-log/" + req.AllocationID + ".jsonl", JSON.stringify(m) + "\\n");
const text = (v) => (typeof v === "string" && v.startsWith("@") ? fs.readFileSync(home + "/" + v.slice(1), "utf8").trim() : v);
const keyOf = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
let pending = "";
const readLine = () => {
  for (;;) {
    const at = pending.indexOf("\\n");
    if (at >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); return JSON.parse(line); }
    const buf = Buffer.alloc(65536);
    const got = fs.readSync(4, buf);
    if (got === 0) return null;
    pending += buf.toString("utf8", 0, got);
  }
};
const ask = (m) => { fs.writeSync(3, JSON.stringify(m) + "\\n"); const a = readLine(); log({ sent: m, got: a }); return a; };
for (const step of plan) {
  if (step.ready) { const a = ask({ request: randomUUID(), verb: "ready", allocation: req.AllocationID }); if (!a || a.verb !== "go") process.exit(3); }
  if (step.saveKey) fs.writeFileSync(home + "/" + step.saveKey, req.ReviewerKey, { mode: 0o600 });
  if (step.wait) while (!fs.existsSync(home + "/" + step.wait)) require("node:child_process").spawnSync("/bin/sleep", ["0.1"]);
  if (step.decide) {
    const request = randomUUID();
    const fields = { request, allocation: req.AllocationID, candidate: req.Candidate, base: req.ReviewBase, check_revision: req.CheckRevision, receipt: req.Receipt, verdict: "passed", findings: "" };
    for (const [k, v] of Object.entries(step.decide)) fields[k] = text(v);
    const decision = JSON.stringify(fields);
    const seed = step.key ? text("@" + step.key) : req.ReviewerKey;
    const signature = sign(null, Buffer.concat([Buffer.from("jstack-review-decision-v3\\0"), Buffer.from(decision)]), keyOf(seed)).toString("hex");
    ask({ request, verb: "decision", decision, signature });
  }
  if (step.exit !== undefined) process.exit(step.exit);
}
`;

/** The stand-in cook as Chipolata: a reviewing launch runs the reviewer above, every other launch the writing cook. */
export function installStandIns(home: string) {
  const real = path.join(home, ".chipolata/libexec/chipolata");
  fs.copyFileSync(debugChipolata, real);
  fs.chmodSync(real, 0o700);
  const writer = FAKE_COOK.replace("__REAL_CHIPOLATA__", real).replace(`JSON.parse(fs.readFileSync(0, "utf8"))`, "JSON.parse(__input)")
    .replace(`home + "/cook-plans/" + req.Card + ".json"`, `home + "/cook-plans/" + (fs.existsSync(home + "/cook-plans/" + req.Slice + ".json") ? req.Slice : req.Card) + ".json"`);
  const script = `#!${path.join(home, ".chipolata/libexec/bun")}
const __input = process.argv[2] === "--managed-profile" ? "" : require("node:fs").readFileSync(0, "utf8");
if (__input && JSON.parse(__input).Role === "review") {${FAKE_REVIEWER}} else {${writer}}
`;
  fs.writeFileSync(path.join(home, ".chipolata/bin/chipolata"), script, { mode: 0o700 });
  fs.mkdirSync(path.join(home, "cook-plans"));
}

/** The gate policy every level 3 kitchen here commits: each owned file must say hello. */
export const GATES = { bundle: "jstack-checks", checks: [["hello.sh"]], files: { "hello.sh": "#!/bin/sh\nexec /usr/bin/grep -rq hello docs/level2\n" } };

export function stageLevel3(o: Omit<StageOptions, "installCook" | "level" | "gates"> & { gates?: StageOptions["gates"] }): Kitchen {
  return stageKitchen({ gates: GATES, ...o, level: 3, installCook: installStandIns });
}

export const plan = (k: Kitchen, name: string, steps: unknown[]) => fs.writeFileSync(path.join(k.home, "cook-plans", `${name}.json`), JSON.stringify(steps));
export const touch = (k: Kitchen, name: string) => fs.writeFileSync(path.join(k.home, name), "");

export async function until<T>(what: string, check: () => T | undefined | false | null, ms = 60_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const got = check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}
