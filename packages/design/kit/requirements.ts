// A requirements block: a user story, then its requirements folded behind short IDs with their status.
//
//   ```requirements
//   title: Launch and layout rules
//   story: As the owner, I want a spec change to become cards, so that I never write cards by hand.
//   items:
//     - { id: R-STC-1, when: a spec change is committed, then: Chiperus reports the gaps, test: reports the gaps }
//     - { id: R-STC-2, when: …, then: …, status: planned }
//   ```
//
// A named test is held or missing. A planned requirement can name its test without claiming the
// behaviour ships. A stated requirement describes a rule no test can fail.

import fs from "node:fs";
import path from "node:path";
import { escapeHtml } from "./header.ts";

type Item = { id: string; when: string; then: string; test?: string; status?: string };
type Block = { title?: string; story?: string; items?: Item[] };
const ORDER = ["held", "missing", "planned", "stated"] as const;
const LABEL: Record<string, string> = { held: "Held", missing: "Missing", planned: "Planned", stated: "Stated" };

// Requirement: REQS-1 A requirements block shows a user story and folds its requirements behind short IDs.
// Relied on: REQS-1 a requirements block shows a user story and folds its requirements behind short IDs with status

/** The repository root above `dir`: the nearest folder holding `.git`. */
function rootOf(dir: string): string {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return path.resolve(dir);
  }
}

// Every test name in a repository, read once per root. Tests are the node:test, Bun and Vitest `test(` and `it(`
// forms the rest of the kit's tooling reads.
const SKIP = new Set(["node_modules", ".git", ".scratch", "target", "dist", "_site", ".next"]);
const seen = new Map<string, Set<string>>();
function testNames(root: string): Set<string> {
  const cached = seen.get(root);
  if (cached) return cached;
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const file = path.join(dir, e.name);
      if (e.isDirectory()) walk(file);
      else if (/\.test\.[cm]?[jt]sx?$/.test(e.name))
        for (const m of fs.readFileSync(file, "utf8").matchAll(/\b(?:test|it)\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)) names.add(m[2]);
      // A Rust test is the function under #[test], named as written; other attributes may sit between.
      else if (e.name.endsWith(".rs"))
        for (const m of fs.readFileSync(file, "utf8").matchAll(/#\[test\]\s*(?:#\[[^\]]*\]\s*)*fn\s+(\w+)/g)) names.add(m[1]);
    }
  };
  walk(root);
  seen.set(root, names);
  return names;
}

export function requirements(source: Block, base: string): string {
  const items = source?.items ?? [];
  if (!items.length) throw new Error("a requirements block needs `items:`, each with an id, when and then");
  for (const it of items) {
    if (!/^R-[A-Z]+-\d+$/.test(String(it.id))) throw new Error(`requirement ${it.id}: an ID is R-, a short key and a number, like R-STC-1, so it can't be mistaken for a card`);
    if (!it.when || !it.then) throw new Error(`requirement ${it.id} needs \`when\` and \`then\``);
    if (!it.test && !["planned", "stated"].includes(String(it.status))) throw new Error(`requirement ${it.id} needs a \`test\`, or \`status: planned\` or \`status: stated\``);
  }
  const names = items.some((it) => it.test) ? testNames(rootOf(base)) : new Set<string>();
  const status = (it: Item) => (it.test && !names.has(it.test) ? "missing" : it.status === "planned" ? "planned" : it.test ? "held" : "stated");
  const title = `<span class="reqs-title">${escapeHtml(source.title ?? "Requirements")}</span>`;
  const summary = source.title === undefined ? title +
    `<span class="reqs-ids">${items.map((it) => `<span class="req-id" data-status="${status(it)}"><i aria-hidden="true"></i>${escapeHtml(it.id)}</span>`).join("")}</span>` +
    `<span class="reqs-count">${ORDER.map((s) => [s, items.filter((it) => status(it) === s).length] as const)
      .filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(" · ")}</span>` : title;
  const rows = items.map((it) => {
    const s = status(it);
    const proof = it.test ? `<span class="req-proof">Test: ${escapeHtml(it.test)}</span>` : "";
    return `<tr id="${it.id.toLowerCase()}" data-status="${s}"><td><span class="req-id" data-status="${s}"><i aria-hidden="true"></i>${escapeHtml(it.id)}</span></td><td>When ${escapeHtml(it.when)}, ${escapeHtml(it.then)}.</td><td>${LABEL[s]}</td><td>${proof}</td></tr>`;
  }).join("");
  return `<div class="reqs-block">${source.story ? `<p class="req-story">${escapeHtml(source.story)}</p>` : ""}<details class="reqs"><summary>${summary}</summary><table class="reqs-table"><thead><tr><th>ID</th><th>Requirement</th><th>Status</th><th>Proof</th></tr></thead><tbody>${rows}</tbody></table></details></div>`;
}
