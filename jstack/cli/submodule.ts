// A kitchen whose code sits in a submodule, with submodule.recurse=true in its git config, as plugin-studio's is.
// Stations must never break the main checkout under the other cooks, and three things did:
//
// - `git submodule update` in a station (a cook's, or any command that runs it) rewrites a core.worktree it finds in
//   the submodule's shared config, .git/modules/<sub>/config, to the station's path, so every `git -C <sub>` in the
//   main checkout failed "cannot chdir". It writes none when there is none, and git finds each checkout's work tree
//   from its .git file without one. So the main checkout's submodule keeps no core.worktree: station new and each
//   station step unset it before they start and after they end. A station's submodule is a worktree with its own git
//   dir (.git/modules/<sub>/worktrees/<slice>), and with no core.worktree to find, git run in a station writes none.
//   Station new turns recursion off in the station's own worktree config too; station new and line-check refuse a
//   repointed one, naming the fix.
// - A recursing checkout or pull in the main checkout leaves its submodule detached at the commit main's gitlink
//   names, which is the submodule's main or, once the submodule's main has moved on, behind it. So land takes a
//   submodule detached at its main or behind it, moves its main by ref, and moves the detached checkout to the
//   landed commit: it never switches or reattaches the shared checkout.
//
// Requirement: STATION-6 a station never repoints the main checkout's submodule
// jstack's station new, land and done and integrate's merges SHALL run git with -c submodule.recurse=false, and MUST
// leave no core.worktree in each submodule's shared config, unsetting it before and after each step: git finds the
// main checkout's submodule from its .git file. station new MUST refuse, and line-check MUST report, a core.worktree
// that does not point at the main checkout's submodule, with the command that repairs it.
// Scenario: WHEN submodule.recurse=true, a station is made, the cook commits, main moves the gitlink and integrate merges main in and lands THEN the main checkout's submodule still works, on main.
// Scenario: WHEN git has set core.worktree again and a station's `git submodule update` repoints it during a station step THEN it is unset; WHEN it is repointed outside one THEN station new refuses and line-check reports it, each fix line works, and the next land unsets it before it lands.
// Relied on: STATION-6 a station merge with submodule.recurse=true leaves the main checkout's submodule working
// Relied on: STATION-6 a repointed core.worktree is put back, refused by station new and reported by line-check
//
// Requirement: STATION-10 a cook's git in a station never writes the main checkout's submodule config
// station new SHALL leave the main checkout's submodule with no core.worktree in its shared config, so a cook's plain
// `git submodule update` in a station, with --init or after the cook moves the submodule, MUST leave that config byte
// for byte as it was, and every `git -C <sub>` in the main checkout working, between station steps as during them.
// Scenario: WHEN a cook moves the station's submodule and runs git submodule update --init, then the main checkout runs git submodule update THEN the shared config is as station new left it, and both checkouts' submodules work, each in its own folder.
// Relied on: STATION-10 a cook's git submodule update in a station leaves the main checkout's submodule config unchanged
//
// Requirement: STATION-11 after land, the main checkout's submodule status names no stale commit
// land SHALL move a detached submodule checkout with a reflog entry in git's own checkout form, from the old commit to
// the landed one, so `git status` there says HEAD is detached at the landed commit, never "detached from" the old
// gitlink.
// Scenario: WHEN land moves a submodule detached behind its main THEN its git status says HEAD detached at the landed commit.
// Relied on: STATION-11 after land, the main checkout's submodule status names no stale commit
//
// Requirement: STATION-7 a submodule detached at or behind its main lands
// station land SHALL take a main checkout's submodule whose HEAD is on its main, or detached at its main's commit or
// an ancestor of it, and land it by moving its main to the slice's commit and its checkout there with it, by ref: a
// detached checkout stays detached. A submodule anywhere else MUST still be refused as not on main, with a fix that
// never switches it and never leaves a commit behind: a detached HEAD no branch, tag or remote holds gets a branch
// first, named for its commit, so the chef's own commit stays reachable without the reflog.
// Scenario: WHEN the submodule's main has moved on and the checkout is detached behind it, at main's gitlink THEN land moves its main and HEAD to the slice's commit, still detached, and core.worktree is unchanged; WHEN it is detached off main THEN land refuses not-on-main and nothing moves.
// Scenario: WHEN the chef committed in the submodule while detached off main THEN the fix line keeps that commit on a branch, and running it leaves the checkout at main with nothing left behind.
// Relied on: STATION-7 detached at or behind main lands, detached elsewhere is refused
//
// Requirement: STATION-9 a cook's plain git in a station never recurses
// station new SHALL set submodule.recurse=false in the station's own worktree config, turning on
// extensions.worktreeConfig when it is off, and MUST NOT change submodule.recurse in the shared config.
// Scenario: WHEN submodule.recurse=true in the shared config THEN a new station's plain git sees false and leaves the station's submodule where it is, the main checkout still sees true, and a plain checkout of one side of a conflict works.
// Relied on: STATION-9 a station's plain git never recurses
//
// Requirement: STATION-8 a station has the kitchen's private setup
// station new SHALL link each git-ignored path of the main checkout's private setup into the station, as a symlink
// to the main checkout's: .omp and kitchen.config, and each path kitchen.config's [paths.local] names. A link MUST
// NOT make the station dirty, and MUST NOT replace a file the station already has.
// Scenario: WHEN the main checkout has .omp/ and kitchen.config, both ignored THEN a new station has both as links to them, and its status is clean.
// Relied on: STATION-8 station new links the kitchen's private setup
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { configTable } from "../executive-chef/measure.ts";
import { q } from "./quote.ts";

const MAIN = "main";
/** Always linked when the main checkout has them ignored; kitchen.config's [paths.local] adds more. */
const PRIVATE = [".omp", "kitchen.config"];

/** git that never recurses into submodules, whatever submodule.recurse says. */
export const gitNoRecurse = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-C", cwd, "-c", "submodule.recurse=false", ...args], { encoding: "utf8", maxBuffer: 64 << 20 });

/** The submodules checked out in dir: each gitlink in its index with a .git in its folder. */
export const submodulesOf = (dir: string) =>
  gitNoRecurse(dir, "ls-files", "-z", "--stage")
    .stdout.split("\0")
    .filter((l) => l.startsWith("160000 "))
    .map((l) => l.slice(l.indexOf("\t") + 1))
    .filter((p) => fs.existsSync(path.join(dir, p, ".git")));

/** A main checkout's submodule whose git dir sits elsewhere: its shared config, its core.worktree (null when unset),
 *  and the value that points at the main checkout's submodule. */
type Link = { path: string; config: string; worktree: string | null; want: string };

/** Read from the files, never `git -C <sub>`: that is what a repointed core.worktree breaks. */
function links(root: string): Link[] {
  const out: Link[] = [];
  for (const p of submodulesOf(root)) {
    const dir = path.join(root, p);
    const dotgit = path.join(dir, ".git");
    if (!fs.statSync(dotgit).isFile()) continue;
    const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(dotgit, "utf8"));
    if (!m) continue;
    const gitdir = fs.realpathSync(path.resolve(dir, m[1].trim()));
    const config = path.join(gitdir, "config");
    const got = gitNoRecurse(root, "config", "-f", config, "--get", "core.worktree");
    out.push({ path: p, config, worktree: got.status === 0 ? got.stdout.trim() : null, want: path.relative(gitdir, fs.realpathSync(dir)) });
  }
  return out;
}

const away = (l: Link) => l.worktree !== null && path.resolve(path.dirname(l.config), l.worktree) !== path.resolve(path.dirname(l.config), l.want);

/** Each main checkout submodule whose core.worktree points away from it, with the command that unsets it. */
export function repointed(root: string): { code: string; message: string; fix: string }[] {
  return links(root)
    .filter(away)
    .map((l) => ({
      code: "submodule-repointed",
      message: `${l.path}: core.worktree in ${l.config} is ${l.worktree}, not the main checkout's ${l.path}, so every git -C ${l.path} in the main checkout fails`,
      fix: `git config -f ${q(l.config)} --unset core.worktree`,
    }));
}

/** Unsets each core.worktree in the main checkout's submodules (STATION-10), saying so on stderr when it pointed away. */
function unsetWorktrees(root: string) {
  for (const l of links(root).filter((x) => x.worktree !== null)) {
    gitNoRecurse(root, "config", "-f", l.config, "--unset", "core.worktree");
    if (away(l)) console.error(`jstack: ${l.path}'s core.worktree pointed at ${l.worktree}; unset, so git finds ${l.path} from its .git file`);
  }
}

/** Runs step with no core.worktree in the main checkout's submodules, before it starts and after it ends, even when
 *  it throws: git sets one again as it clones or repopulates a submodule, a cook's `git submodule update` in a
 *  station repoints one it finds, and a station step must neither run on nor leave one pointing into a station. */
export function keepWorktrees<T>(root: string, step: () => T): T {
  unsetWorktrees(root);
  try {
    return step();
  } finally {
    unsetWorktrees(root);
  }
}

const rev = (repo: string, ref: string) => gitNoRecurse(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();

/** HEAD's commit when the checkout can land: on main, or detached at main or behind it, as a recursing checkout or
 *  pull leaves a submodule once its main has moved on. Null anywhere else. */
export function landable(repo: string): string | null {
  const head = rev(repo, "HEAD");
  const sym = gitNoRecurse(repo, "symbolic-ref", "-q", "HEAD");
  if (sym.status === 0) return sym.stdout.trim() === `refs/heads/${MAIN}` ? head : null;
  return head && gitNoRecurse(repo, "merge-base", "--is-ancestor", head, `refs/heads/${MAIN}`).status === 0 ? head : null;
}

/** The fix for a checkout `landable` refuses: detach at main, after keeping a detached HEAD that no ref holds on a
 *  branch named for it (STATION-7). `at` is how the fix names the repo. */
export function toMain(repo: string, at: string): string {
  const head = rev(repo, "HEAD");
  const detached = gitNoRecurse(repo, "symbolic-ref", "-q", "HEAD").status !== 0;
  const held = gitNoRecurse(repo, "for-each-ref", "--count=1", "--contains", head).stdout.trim();
  const keep = head && detached && !held ? `git -C ${at} branch kept-${head.slice(0, 12)} ${head} && ` : "";
  return `${keep}git -C ${at} checkout --detach ${MAIN}`;
}

/** Where main and HEAD point. On main they are the same commit. */
export type At = { main: string; head: string };

/** Moves main and a detached HEAD from `was` to `now` in one ref transaction, each only from where it was: either both
 *  move or neither. An attached HEAD moves with main. git status names a detached HEAD by the last checkout in its
 *  reflog, so the move is logged as one, to the commit HEAD is then at (STATION-11). */
export function moveMain(repo: string, was: At, now: At, why: string) {
  const lines = was.main === now.main ? [] : [`update refs/heads/${MAIN} ${now.main} ${was.main}`];
  const detached = gitNoRecurse(repo, "symbolic-ref", "-q", "HEAD").status !== 0;
  if (detached) lines.push(`update HEAD ${now.head} ${was.head}`);
  const message = detached ? `checkout: moving from ${was.head} to ${now.head} (${why})` : why;
  return spawnSync("git", ["-C", repo, "update-ref", "--no-deref", "-m", message, "--stdin"], { input: `${lines.join("\n")}\n`, encoding: "utf8" });
}

/** Plain git in the station never recurses into submodules, whatever the shared config says: submodule.recurse=false
 *  in the station's own worktree config, turning on worktree configs first when they are off. */
export function noRecurseIn(root: string, station: string) {
  if (gitNoRecurse(root, "config", "--type=bool", "--get", "extensions.worktreeConfig").stdout.trim() !== "true") {
    const on = gitNoRecurse(root, "config", "extensions.worktreeConfig", "true");
    if (on.status !== 0) return on;
  }
  return gitNoRecurse(station, "config", "--worktree", "submodule.recurse", "false");
}

/** Links each ignored private path of the main checkout into the station; returns those it linked. */
export function linkPrivate(root: string, station: string): string[] {
  const config = path.join(root, "kitchen.config");
  const local = fs.existsSync(config) ? Object.values(configTable(fs.readFileSync(config, "utf8"), "paths.local")) : [];
  const linked: string[] = [];
  for (const p of [...new Set([...PRIVATE, ...local])]) {
    const to = path.join(station, p);
    if (!fs.existsSync(path.join(root, p)) || fs.lstatSync(to, { throwIfNoEntry: false })) continue;
    if (gitNoRecurse(root, "check-ignore", "-q", "--", p).status !== 0) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(path.join(root, p), to);
    // `.omp/` ignores a folder, not a link to one: the shared exclude ignores the link too.
    if (gitNoRecurse(station, "check-ignore", "-q", "--", p).status !== 0) {
      const exclude = gitNoRecurse(station, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").stdout.trim();
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `\n/${p}\n`);
    }
    linked.push(p);
  }
  return linked;
}
