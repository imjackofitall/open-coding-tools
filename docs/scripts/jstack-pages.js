// Checks the jstack pages against the code, from the repo root:
//   - every jstack command a page names (inline code or a sh block) runs with --help and exits 0
//   - no drawing a page had at the base is gone (default base: where HEAD left main)
//   node docs/scripts/jstack-pages.js [base]
// A page describes a kitchen, where kitchen/ and dashboard/ are copies of jstack/ and jstack/dashboard/.
// Other programs a page names (git, npm, printf) are not jstack's, so they are left out.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const dir = "docs/jstack";
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const verbs = new Set(["sync", "check", "hooks", "card", "station", "canvas", "commit", "integrate", "line-check"]);
const programs = [
  [/^(?:\.\.\/open-coding-tools\/)?prep(?:\/prep)?$/, "prep/prep"],
  [/^(?:dashboard\/)?(?:bin\/)?dash$/, "jstack/dashboard/bin/dash"],
  [/^(?:jstack|jstack\.ts)$/, "jstack/cli/jstack.ts"],
  [/^open-cook(?:\.ts)?$/, "jstack/executive-chef/open-cook.ts"],
];

/** A named command as [file, args], or null when it is not one of jstack's. */
function command(text) {
  const words = text.split("|").at(-1).split(/\s+>/)[0].trim().split(/\s+/);
  if (words[0] === "node") return [words[1].replace(/^\.\.\/open-coding-tools\//, "").replace(/^kitchen\//, "jstack/"), words.slice(2)];
  if (verbs.has(words[0])) return ["jstack/cli/jstack.ts", words];
  const found = programs.find(([re]) => re.test(words[0]));
  return found ? [found[1], words.slice(1)] : null;
}

const pages = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".md"));
const errors = [];
const named = new Map();
for (const page of pages) {
  const text = fs.readFileSync(path.join(root, dir, page), "utf8");
  const sh = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n").filter((l) => l && !l.startsWith("#")));
  const spans = [...text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  for (const [file, args] of [...sh, ...spans].map(command).filter(Boolean)) named.set([file, ...args].join(" "), [file, args, page]);
}
for (const [line, [file, args, page]] of named) {
  const argv = [...args, "--help"];
  const p = file.endsWith(".ts") ? spawnSync(process.execPath, [file, ...argv], { cwd: root, encoding: "utf8" }) : spawnSync(file, argv, { cwd: root, encoding: "utf8" });
  if (p.status !== 0 || !p.stdout.trim()) errors.push(`${page}: ${line} --help exits ${p.status}: ${(p.stderr || p.stdout).trim().split("\n")[0]}`);
}

const base = process.argv[2] ?? git("merge-base", "HEAD", "main").stdout.trim();
const drawings = (text) => [...text.matchAll(/\{%\s*drawing\s+([^%]*?)\s*%\}/g)].map((m) => m[1]);
for (const page of git("ls-tree", "--name-only", base, `${dir}/`).stdout.split("\n").filter((f) => f.endsWith(".md"))) {
  const now = fs.existsSync(path.join(root, page)) ? drawings(fs.readFileSync(path.join(root, page), "utf8")) : [];
  for (const d of drawings(git("show", `${base}:${page}`).stdout)) {
    const i = now.indexOf(d);
    if (i < 0) errors.push(`${page}: the drawing ${d} is gone since ${base.slice(0, 7)}`);
    else now.splice(i, 1);
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`ok: ${named.size} commands run with --help, and every drawing since ${base.slice(0, 7)} is still there`);
