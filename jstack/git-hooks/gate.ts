#!/usr/bin/env node
// jstack's git gates. `jstack hooks --runtime git` points core.hooksPath at this folder, so they bind every agent
// (Claude Code, omp, Codex, anything that runs git) and the human alike: nothing here asks which tool made the commit.
//
//   node gate.ts pre-commit          the invariants check when the commit stages anything outside .plans/, and the
//                                    orders check when it stages anything under .plans/, both over a copy of the
//                                    index: what the commit holds, never the working tree (GATE-9)
//   node gate.ts commit-msg <file>   a fix commit names the requirement it restores (GATE-7), and every card the
//                                    commit changes carries its proof (GATE-8)
//   node gate.ts pre-push <remote>   no commit pushed adds a path kitchen.config's [paths] private names (GATE-11),
//                                    or is by an email its [git] emails leaves out (GATE-12); git's ref lines on stdin
//
// Exit 0 lets the commit or push through. Exit 1 stops it, with each reason and its next step on stderr.
// Plain Node 24 or later. The card check loads the card library (dashboard/core/cards/), which needs the display's
// dependencies installed; a commit that touches no card never loads it.
//
// Requirement: GATE-11 Nothing private is ever pushed
// A push MUST be refused when any commit it sends that the remote lacks adds or changes a path under one that
// kitchen.config's [paths] private lists (from the repo's root: `work/` is the folder, `kitchen.config` the file),
// naming each path and the commit that adds it. A commit that deletes such a path, and a kitchen whose
// kitchen.config lists none, push as before. The list is the main checkout's kitchen.config, so a push from a station
// or worktree whose own copy is older is checked the same. Private records that reach a public repo cannot be taken
// back (faults F36, F37).
// Scenario: WHEN a commit being pushed adds work/trail/o.tsv and [paths] private lists work/ THEN the push is refused, naming the path and the commit, and the remote is unchanged.
// Scenario: WHEN the commits being pushed only delete a private path, or touch none THEN the push goes through.
// Scenario: WHEN a worktree whose tracked kitchen.config lacks [paths] pushes a commit adding work/x.md, and the main checkout's lists work/ THEN the push is refused.
// Relied on: GATE-11 a push that adds a private path is refused, naming the path and the commit
// Relied on: GATE-11 a push that deletes a private path or touches none goes through
// Relied on: GATE-11 a push from a station or worktree is checked against the main checkout's kitchen.config
//
// Requirement: GATE-12 Only the kitchen's emails are ever pushed
// When kitchen.config's [git] emails lists any, a push MUST be refused when any commit it sends that the remote
// lacks has an author or committer email outside that list, naming each commit and email. A commit keeps its author
// when it is cherry-picked or rebased, so work written under an old email carries it into a public repo, where only
// a force push takes it out (fault F45). No [git] emails, and the push goes as before.
// Scenario: WHEN [git] emails lists test@example.com and a commit being pushed is authored by me@work.example THEN the push is refused, naming the commit and the email, and the remote is unchanged.
// Scenario: WHEN that commit is rewritten under test@example.com THEN the push goes through.
// Relied on: GATE-12 a push holding a commit by an email [git] emails doesn't list is refused, naming the commit and email
//
// Requirement: GATE-8 A card change is committed only with its proof
// A commit that changes `.plans/<area>/cards/` MUST be refused unless each changed card carries a Card-Write proof
// (core/cards/proof.ts) for exactly that change, which only `jstack card` and the display make. A change only a human
// makes (a new card other than an agent's proposed idea, a move to ready or done, a verdict, the words, the priority)
// MUST also carry the owner key's signature, or, for anything but a verdict, the executive chef's proof (CARD-5).
// An agent's proposal is a new card in idea, with its agent set, no priority and no acceptance items.
// A card is never deleted, and nothing but cards lives in a cards/ folder.
// Scenario: WHEN an agent edits a card file by hand and commits it THEN the commit is refused.
// Scenario: WHEN an agent signs a move to ready with the card key alone THEN the commit is refused.
// Scenario: WHEN the human moves a card through the display THEN the commit goes through.
// Scenario: WHEN an agent proposes an idea through jstack card THEN the commit goes through, and the same card in
// ready or with a priority is refused.
// Relied on: GATE-8 a card edited by hand is refused at commit
// Relied on: GATE-8 a move to ready without the owner key is refused
// Relied on: GATE-8 the human's move with the owner key goes through
// Relied on: GATE-8 an agent's take through jstack card goes through
// Relied on: GATE-8 an agent's proposed idea goes through, and the same card as ready or with a priority does not
//
// Requirement: GATE-9 A commit is judged on what it commits
// The pre-commit checks MUST judge the commit's index (GIT_INDEX_FILE in a hook), never the working tree: one cook's
// untracked or unstaged work MUST NOT refuse another's commit, and a broken requirement that is staged MUST.
// Scenario: WHEN an untracked file holds a broken requirement and a clean file is staged THEN the commit goes through.
// Scenario: WHEN that broken requirement is staged THEN the commit is refused.
// Relied on: GATE-9 only what is staged decides the invariants check
//
// Requirement: GATE-10 The gate's copy is never indexed
// The pre-commit copy of the index MUST be made inside a folder whose name ends `.noindex`, which macOS Spotlight
// never indexes: a whole tree copied per commit, by every cook at once, would keep Spotlight busy with files gone
// seconds later.
// Scenario: WHEN a commit runs the pre-commit checks THEN its copy is made under <tmpdir>/jstack-gate.noindex/ and removed after.
// Relied on: GATE-10 the gate copies the commit into a folder Spotlight never indexes
import { spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as CardModule from "../dashboard/core/cards/card.ts";
import type * as ProofModule from "../dashboard/core/cards/proof.ts";
import type * as RulesModule from "../dashboard/core/cards/rules.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// kitchen/ in a kitchen, jstack/ in jstack's own repo: the invariants, orders and the display's core sit beside it.
const TOP = path.dirname(HERE);
const CORE = [path.join(TOP, "dashboard/core"), path.join(TOP, "../dashboard/core")].find((d) => fs.existsSync(path.join(d, "cards/proof.ts")));
const LIB = CORE && path.join(CORE, "cards");
const CARD = /^\.plans\/[^/]+\/cards\//;
const CARD_FILE = /^\.plans\/[^/]+\/cards\/[A-Z][A-Z0-9]*-[1-9][0-9]*\.md$/;

// No -C and the hook's own environment: in a hook, GIT_INDEX_FILE is the index this commit is made from.
const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const ROOT = git("rev-parse", "--show-toplevel").stdout.trim();

type Row = { old: string; next: string; status: string; rel: string };

/** What the commit changes: each path with its blob in HEAD and in the index (all zeros when absent). */
function staged(): Row[] {
  const base = git("rev-parse", "--verify", "-q", "HEAD").status === 0 ? "HEAD" : git("hash-object", "-t", "tree", "/dev/null").stdout.trim();
  const parts = git("diff-index", "--cached", "-z", "--no-renames", base).stdout.split("\0");
  const rows: Row[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , old, next, status] = parts[i]!.split(" ");
    rows.push({ old: old!, next: next!, status: status!, rel: parts[i + 1]! });
  }
  return rows;
}

function preCommit(rows: Row[]): string[] {
  const out: string[] = [];
  // GATE-9: the commit as it will be. checkout-index writes this commit's index into the copy. GATE-10: the parent
  // stays, so commits at once share it and none removes it from under another.
  const unindexed = path.join(os.tmpdir(), "jstack-gate.noindex");
  fs.mkdirSync(unindexed, { recursive: true });
  const copy = fs.mkdtempSync(path.join(unindexed, "copy-"));
  try {
    const made = git("checkout-index", "-a", `--prefix=${copy}/`);
    if (made.status !== 0) return [`git checkout-index could not copy what this commit stages, so it cannot be checked:\n${made.stderr.trim()}`];
    // The last proof run's results are machine-local and never committed; the invariants check reads them.
    const results = path.join(ROOT, ".scratch/formal/results.json");
    if (fs.existsSync(results)) fs.cpSync(results, path.join(copy, ".scratch/formal/results.json"));
    const run = (what: string, args: string[]) => {
      const r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: ROOT });
      if (r.status !== 0) out.push(`The ${what} fails on what this commit stages, so it waits until it passes:\n${`${r.stdout}${r.stderr}`.trim()}`);
    };
    if (rows.some((r) => !r.rel.startsWith(".plans/"))) run("invariants check", [path.join(TOP, "invariants/invariants.ts"), "--check", "--root", copy]);
    if (rows.some((r) => r.rel.startsWith(".plans/"))) run("orders check", [path.join(TOP, "orders/orders.ts"), "check", "--kitchen", copy]);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
  return out;
}

/** GATE-7, as the Claude Code gate hooks/invariants-commit.sh holds it, for every commit. */
function fixRule(message: string): string[] {
  const subject = message.split("\n").find((l) => l.trim()) ?? "";
  if (!/^fix(\([^)]*\))?!?:/.test(subject)) return [];
  const inv = path.join(TOP, "invariants/invariants.ts");
  let ids: string[] = [];
  try {
    // It exits 1 when any requirement fails; the list is still good.
    ids = JSON.parse(spawnSync(process.execPath, [inv, "--json"], { encoding: "utf8", cwd: ROOT }).stdout).data.requirements.map((r: { id: string }) => r.id);
  } catch {
    return [`node ${inv} --json gave no requirement list, so this fix commit cannot be checked. Run it to see why.`];
  }
  const named = [...message.matchAll(/(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]*-[0-9]+)/g)].map((m) => m[1]!);
  if (named.some((id) => ids.includes(id))) return [];
  const diff = git("diff", "--cached", "-U0").stdout;
  if (/^\+(?!\+\+).*Requirement:\s+[A-Z][A-Z0-9]*-[0-9]+/m.test(diff)) return [];
  return [
    `A fix names the requirement it restores (invariants, not bandaids). This message names no requirement ID the kitchen knows, and the commit adds no Requirement block.
Put the ID in the message, e.g. "fix(cli): restores SYNC-1, an edited copy is never overwritten", or add the missing \`Requirement: <ID> <Name>\` block and its test to this commit. \`node ${inv}\` lists the IDs.`,
  ];
}

/** GATE-8: every card the commit changes carries its proof. */
async function cards(message: string, rows: Row[]): Promise<string[]> {
  const changed = rows.filter((r) => CARD.test(r.rel));
  if (!changed.length) return [];
  if (!LIB) return [`this commit changes cards, and there is no card library beside ${TOP} to check them with. Run jstack sync.`];
  let card: typeof CardModule, proof: typeof ProofModule, rules: typeof RulesModule;
  try {
    const load = (f: string) => import(pathToFileURL(path.join(LIB, f)).href);
    [card, proof, rules] = await Promise.all([load("card.ts"), load("proof.ts"), load("rules.ts")]);
  } catch (e) {
    return [`the card library cannot load (${(e as Error).message.split("\n")[0]}), so the cards in this commit cannot be checked. Run: npm --prefix ${path.dirname(path.dirname(LIB))} install`];
  }
  const out: string[] = [];
  const seals = proof.proofs(message);
  const key = proof.cardKey(ROOT);
  const merging = git("rev-parse", "-q", "--verify", "MERGE_HEAD").status === 0;
  const blob = (sha: string) => git("cat-file", "blob", sha).stdout;
  const by = "A card changes only through `jstack card` (an agent) or the display (the human), and each commits its own change.";
  for (const r of changed) {
    // A merge brings in the other side's card exactly as it was committed there, where it was checked.
    if (merging && git("rev-parse", "-q", "--verify", `MERGE_HEAD:${r.rel}`).stdout.trim() === r.next) continue;
    if (r.status === "D") {
      out.push(`${r.rel} is deleted. A card is never deleted: the human moves it to done on the board.`);
      continue;
    }
    if (!CARD_FILE.test(r.rel)) {
      out.push(`${r.rel} is not a card (<ID>.md). Nothing but cards lives in a cards/ folder.`);
      continue;
    }
    const w = seals.find((p) => p.kind === "Card-Write" && p.rel === r.rel && p.old === r.old && p.next === r.next);
    const mac = key && w ? Buffer.from(proof.macOf(key, r.rel, r.old, r.next), "hex") : null;
    if (!mac || !w || w.seal.length !== mac.length * 2 || !timingSafeEqual(mac, Buffer.from(w.seal, "hex"))) {
      out.push(`${r.rel} was changed by hand. ${by} Drop this edit (git restore --staged --worktree -- ${r.rel}) and make the change with jstack card.`);
      continue;
    }
    const now = card.parseCard(blob(r.next), r.rel);
    if (!now.ok) {
      out.push(`${r.rel} is not a card any more: ${now.why}`);
      continue;
    }
    const before = /^0+$/.test(r.old) ? null : card.parseCard(blob(r.old), r.rel);
    const why = rules.humanOnly(before?.ok ? before.card : null, now.card);
    if (!why) continue;
    const pub = proof.ownerPublic(ROOT);
    const o = seals.find((p) => p.kind === "Card-Owner" && p.rel === r.rel && p.old === r.old && p.next === r.next);
    if (pub && o && proof.ownerSigned(pub, r.rel, r.old, r.next, o.seal)) continue;
    // The executive chef may make it for the human, but never a verdict.
    const chef = proof.chefKey(ROOT);
    const c = seals.find((p) => p.kind === "Card-Chef" && p.rel === r.rel && p.old === r.old && p.next === r.next);
    const cmac = chef && c ? Buffer.from(proof.chefMacOf(chef, r.rel, r.old, r.next), "hex") : null;
    const signed = !!cmac && !!c && c.seal.length === cmac.length * 2 && timingSafeEqual(cmac, Buffer.from(c.seal, "hex")) && !!proof.chefOf(message);
    const owners = rules.ownerOnly(before?.ok ? before.card : null, now.card);
    if (signed && !owners) continue;
    out.push(
      `${r.rel}: ${signed ? owners : why}, and only the human does that${signed ? "" : " (or the executive chef for him, through jstack card --chef)"}, on the board with the owner key (dash open asks for it once).${pub ? "" : " This clone has no owner key yet: dash install makes one."}`,
    );
  }
  return out;
}

/** Whether `rel`, from the repo's root, is or sits under a [paths] private entry. */
const isPrivate = (rel: string, entries: readonly string[]) =>
  entries.some((e) => {
    const p = e.replace(/^\.?\/+/, "").replace(/\/+$/, "");
    return rel === p || rel.startsWith(`${p}/`);
  });

/** kitchen.config's [paths] private and [git] emails: the main checkout's, else this checkout's. A station or worktree
 *  may hold an older tracked copy, so the kitchen's own list must win. */
async function pushRules(): Promise<{ privatePaths: string[]; emails: string[] }> {
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.trim();
  const file = [path.join(path.dirname(common), "kitchen.config"), path.join(ROOT, "kitchen.config")].find((f) => fs.existsSync(f));
  const text = file ? fs.readFileSync(file, "utf8") : "";
  if (!/^\s*\[\s*(paths|git)\s*\]/m.test(text)) return { privatePaths: [], emails: [] };
  if (!CORE) throw new Error(`there is no dashboard/core/config.ts beside ${TOP} to read ${file} with. Run jstack sync.`);
  // Not a static import: the reader sits in a different place in jstack and in a kitchen.
  const doc = (await import(pathToFileURL(path.join(CORE, "config.ts")).href)).parse(text) as {
    paths?: { private?: unknown };
    git?: { emails?: unknown };
  };
  const list = doc.paths?.private ?? [];
  if (!Array.isArray(list) || list.some((p) => typeof p !== "string" || !p.replace(/[./]/g, "")))
    throw new Error(`${file}: [paths] private must be a list of paths from the repo's root, like ["work/", "kitchen.config"]`);
  const emails = doc.git?.emails ?? [];
  if (!Array.isArray(emails) || emails.some((e) => typeof e !== "string" || !e.includes("@")))
    throw new Error(`${file}: [git] emails must be a list of emails, like ["you@example.com"]`);
  return { privatePaths: list, emails: emails.map((e: string) => e.toLowerCase()) };
}

/** GATE-11 and GATE-12: each commit the remote lacks, from git's `<local ref> <sha> <remote ref> <sha>` lines, that
 *  adds or changes a private path, or is by an email the kitchen doesn't list. */
async function prePush(remote: string, lines: string): Promise<string[]> {
  let rules: { privatePaths: string[]; emails: string[] };
  try {
    rules = await pushRules();
  } catch (e) {
    return [`kitchen.config can't be read, so this push can't be checked for private paths or emails: ${(e as Error).message}`];
  }
  const { privatePaths: entries, emails } = rules;
  if (!entries.length && !emails.length) return [];
  const zero = /^0+$/;
  const tips: string[] = [];
  const known: string[] = [];
  for (const line of lines.split("\n")) {
    const [, local, , theirs] = line.trim().split(/\s+/);
    if (!local || zero.test(local)) continue;
    tips.push(local);
    if (theirs && !zero.test(theirs) && git("cat-file", "-e", `${theirs}^{commit}`).status === 0) known.push(`^${theirs}`);
  }
  if (!tips.length) return [];
  const range = [...tips, ...known, "--not", `--remotes=${remote}`];
  const problems: string[] = [];
  if (entries.length) {
    // Each commit as \x01<sha> <subject>\0, then each path it adds or changes (deletions left out), \0-ended.
    const log = git("log", "-z", "--format=%x01%h %s", "--name-only", "--diff-filter=d", "--no-renames", "-c", ...range);
    if (log.status !== 0) return [`git log could not list the commits this push sends, so it can't be checked:\n${log.stderr.trim()}`];
    const hits: string[] = [];
    for (const chunk of log.stdout.split("\x01").filter(Boolean)) {
      const [commit, ...paths] = chunk.split("\0").map((s) => s.replace(/^\n/, ""));
      for (const p of paths) if (p && isPrivate(p, entries)) hits.push(`${p}, added by ${commit}`);
    }
    if (hits.length) {
      const shown = hits.slice(0, 20);
      problems.push(`This push would make public what kitchen.config's [paths] private (${entries.join(", ")}) keeps private:\n  ${shown.join("\n  ")}${hits.length > shown.length ? `\n  and ${hits.length - shown.length} more` : ""}
Take each out of those commits before pushing (git rm --cached <path>, then amend, or rebase the commits that add it), or, if it is meant to be public, drop it from [paths] private.`);
    }
  }
  if (emails.length) {
    const log = git("log", "--format=%h%x00%ae%x00%ce%x00%s", ...range);
    if (log.status !== 0) return [`git log could not list the commits this push sends, so it can't be checked:\n${log.stderr.trim()}`];
    const hits: string[] = [];
    for (const row of log.stdout.split("\n").filter(Boolean)) {
      const [commit, author, committer, subject] = row.split("\0");
      const others = [...new Set([author, committer].filter((e) => !emails.includes(e.toLowerCase())))];
      if (others.length) hits.push(`${commit} ${subject}, by ${others.join(" and ")}`);
    }
    if (hits.length) {
      const shown = hits.slice(0, 20);
      problems.push(`This push would make public commits by an email kitchen.config's [git] emails (${emails.join(", ")}) leaves out:\n  ${shown.join("\n  ")}${hits.length > shown.length ? `\n  and ${hits.length - shown.length} more` : ""}
Rewrite each under the kitchen's email before pushing (git commit --amend --reset-author --no-edit for the last one, or git rebase -r --exec 'git commit --amend --no-edit --reset-author' <base>), or, if that email is meant to be public, add it to [git] emails.`);
    }
  }
  return problems;
}

const [verb, arg] = process.argv.slice(2);
let problems: string[];
if (verb === "pre-commit") problems = preCommit(staged());
else if (verb === "commit-msg" && arg) {
  // git hands the hook the message before it strips comment lines.
  const message = fs.readFileSync(arg, "utf8").split("\n").filter((l) => !l.startsWith("#")).join("\n");
  problems = [...fixRule(message), ...(await cards(message, staged()))];
} else if (verb === "pre-push" && arg) problems = await prePush(arg, fs.readFileSync(0, "utf8"));
else {
  console.error("usage: node gate.ts pre-commit | commit-msg <message file> | pre-push <remote>  (git's ref lines on stdin)");
  process.exit(2);
}
if (problems.length) {
  console.error(`${verb === "pre-push" ? "Push" : "Commit"} refused by jstack's ${verb} gate:\n\n${problems.join("\n\n")}`);
  process.exitCode = 1;
}
