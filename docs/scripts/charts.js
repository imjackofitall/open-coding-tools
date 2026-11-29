// Regenerates every statechart from its checked TLA+ model with pstack's statechart skill.
//
//   npm run charts            write models/<name>/<config>.mmd and <config>.report.md
//   npm run charts -- --check fail when a committed chart differs from its model (a drifted picture)
//
// Each folder under models/ holds one spec (<Name>.tla), a view.mjs in the reader's words, and one
// or more .cfg files; each config draws one chart. STATECHART points at the skill's script; it
// defaults to the pstack copy in the repo's .scratch folder. TLC and Java come through mise.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const docs = path.resolve(import.meta.dirname, "..");
const statechart =
  process.env.STATECHART ?? path.resolve(docs, "../.scratch/pstack/skills/statechart/scripts/statechart");
const check = process.argv.includes("--check");

if (!fs.existsSync(statechart)) {
  console.error(`statechart not found at ${statechart}; set STATECHART to pstack's skills/statechart/scripts/statechart`);
  process.exit(2);
}

let drifted = 0;
for (const name of fs.readdirSync(path.join(docs, "models"))) {
  const dir = path.join(docs, "models", name);
  if (!fs.statSync(dir).isDirectory()) continue;
  const spec = fs.readdirSync(dir).find((f) => f.endsWith(".tla"));
  for (const cfg of fs.readdirSync(dir).filter((f) => f.endsWith(".cfg"))) {
    const base = path.basename(cfg, ".cfg");
    const out = fs.mkdtempSync(path.join(os.tmpdir(), `chart-${name}-${base}-`));
    // Exit 1 means a rule breaks: a chart that shows a broken rule on purpose is still a chart.
    const run = spawnSync(statechart, [spec, "--config", cfg, "--view", "view.mjs", "--out", out], { cwd: dir, encoding: "utf8" });
    if (run.status !== 0 && !(run.status === 1 && fs.existsSync(path.join(out, "chart.mmd")))) {
      console.error(`statechart failed on models/${name}/${cfg}:\n${run.stdout}${run.stderr}`);
      process.exit(2);
    }
    for (const [from, to] of [["chart.mmd", `${base}.mmd`], ["report.md", `${base}.report.md`]]) {
      const fresh = fs.readFileSync(path.join(out, from), "utf8");
      const target = path.join(dir, to);
      if (check) {
        const kept = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
        if (kept !== fresh) {
          console.error(`drifted: models/${name}/${to} differs from its model`);
          drifted++;
        }
      } else {
        fs.writeFileSync(target, fresh);
        console.log(`wrote models/${name}/${to}`);
      }
    }
    fs.rmSync(out, { recursive: true, force: true });
  }
}
if (drifted) process.exit(1);
