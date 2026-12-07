// prep: set up open-coding-tools' jstack and the kitchen display in a repo, running the docs' own commands.
// Bun, ESM, no dependencies, so it runs before the frozen install. See .plans/menus/MPT001-setup-tui-plan.md and jstack/prep/SEAMS.md.

// Requirement: PREP-7 Prep dry runs do not write anything
// --dry-run MUST leave the kitchen, checkout and HOME unchanged, including runtime caches.
// Relied on: PREP-7 a dry run writes nothing, not even .scratch/prep/

import fs from "node:fs";
import path from "node:path";
import { Events } from "./events.js";
import { Run } from "./flow.js";
import { undo } from "./manifest.js";
import { shq } from "./run.js";

const USAGE = `usage: prep [--repo <path>] [--dry-run] [--plain] [--yes] [--json] [--offline]
            [--motion=show|live|calm] [--sound=off|events|all] [--intro=full|short|none] [--paper=day|night] [--tier=b|c|d|e]
       prep undo [<run>] [--repo <path>] [--dry-run] [--plain] [--yes] [--json]`;

const CHOICES = {
  motion: ["show", "live", "calm"],
  sound: ["off", "events", "all"],
  intro: ["full", "short", "none"],
  paper: ["day", "night"],
  tier: ["b", "c", "d", "e"],
};
const BOOLS = { "--dry-run": "dryRun", "--plain": "plain", "--screen-reader": "plain", "--yes": "yes", "--json": "json", "--offline": "offline" };

/** The command line as { cmd: "run" | "undo" | "help", arg, flags }. Throws a message on anything it doesn't know. */
export function parse(argv) {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [key, value] = a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, null];
    if (a === "-h" || a === "--help") return { cmd: "help", flags };
    else if (BOOLS[a]) flags[BOOLS[a]] = true;
    else if (key === "--repo") {
      flags.repo = value ?? argv[++i];
      if (!flags.repo) throw "--repo needs a path";
    } else if (key.startsWith("--") && CHOICES[key.slice(2)]) {
      const name = key.slice(2);
      if (!CHOICES[name].includes(value)) throw `--${name} takes ${CHOICES[name].join(", ")}`;
      flags[name] = value;
    } else if (a.startsWith("-")) throw `unknown flag ${a}`;
    else words.push(a);
  }
  if (words[0] === "undo") {
    if (words.length > 2) throw `undo takes one run, got ${words.slice(1).join(" ")}`;
    return { cmd: "undo", arg: words[1] ?? null, flags };
  }
  if (words.length) throw `unknown command ${words[0]}`;
  return { cmd: "run", flags };
}

async function main() {
  let p;
  try {
    p = parse(process.argv.slice(2));
  } catch (msg) {
    console.error(`prep: ${msg}\n${USAGE}`);
    return 2;
  }
  if (p.cmd === "help") {
    console.log(USAGE);
    return 0;
  }
  const { flags } = p;
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if ((!tty || flags.json) && !flags.yes) {
    // The command they ran, with what it lacks: `prep undo --dry-run` stays an undo.
    const again = shq(["prep", ...process.argv.slice(2), ...(flags.plain || flags.json ? [] : ["--plain"]), "--yes"]);
    console.error(`prep: ${flags.json ? "--json needs --yes" : "not a terminal"}: run ${again}, or run it in a terminal`);
    return 2;
  }
  const show = path.join(import.meta.dirname, "show", "index.js");
  const plain = flags.plain || flags.json || !tty || !fs.existsSync(show);
  const ev = new Events({ yes: Boolean(flags.yes) });
  const face = await (await import(plain ? "./plain.js" : show)).attach(ev, flags);
  const run = p.cmd === "run" ? new Run(flags, ev) : null;
  const quit = async () => {
    if (run?.interrupt()) return; // the run stops the command's group and ends itself
    await face.close();
    process.exit(1);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  try {
    const code = run ? await run.go() : await undo(flags, ev, p.arg);
    await face.close();
    return code;
  } catch (e) {
    await face.close();
    console.error(`prep: ${e.stack ?? e}`);
    return 2;
  }
}

process.exitCode = await main();
