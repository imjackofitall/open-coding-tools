// A kitchen whose code sits in a submodule, with submodule.recurse=true in its git config, as plugin-studio's is.
// Stations must never break the main checkout under the other cooks, and two things did:
//
// - `git submodule update` (and any command that runs it for a recursing pull or merge) in a station writes the
//   station's path into core.worktree of the submodule's shared config, .git/modules/<sub>/config, so every
//   `git -C <sub>` in the main checkout failed "cannot chdir". So jstack runs its own git with
//   -c submodule.recurse=false and moves a station's submodule worktree itself, checks core.worktree before and
//   after each station step and puts it back, and station new and line-check refuse a broken one, naming the fix.
// - A recursing read-tree in the main checkout leaves its submodule detached at the commit main's gitlink names,
//   which is the submodule's own main. So land counts a submodule detached at its main as on main, and moves its
//   main (and the detached HEAD with it) by ref: it never switches or reattaches the shared checkout.
//
// Requirement: STATION-6 a station never repoints the main checkout's submodule
// jstack's station new, land and done and integrate's merges SHALL run git with -c submodule.recurse=false, and MUST
// leave core.worktree in each submodule's shared config as it was, putting it back when anything changed it.
// station new MUST refuse, and line-check MUST report, a core.worktree that does not point at the main checkout's
// submodule, with the command that repairs it.
// Scenario: WHEN submodule.recurse=true, a station is made, the cook commits, main moves the gitlink and integrate merges main in and lands THEN the main checkout's submodule still works, on main.
// Scenario: WHEN a station's `git submodule update` repoints core.worktree during a station step THEN it is put back; WHEN it is repointed outside one THEN station new refuses and line-check reports it, and each fix line works.
// Relied on: STATION-6 a station merge with submodule.recurse=true leaves the main checkout's submodule working
// Relied on: STATION-6 a repointed core.worktree is put back, refused by station new and reported by line-check
//
// Requirement: STATION-7 a submodule detached at its main is on main
// station land SHALL treat a main checkout's submodule whose HEAD is detached at its main's commit as on main, and
// land it by moving its main and its detached HEAD together from the old commit to the slice's, by ref. A submodule
// detached anywhere else MUST still be refused as not on main.
// Scenario: WHEN the main checkout's submodule is detached at its main THEN land moves its main and HEAD to the slice's commit, still detached; WHEN it is detached elsewhere THEN land refuses not-on-main and nothing moves.
// Relied on: STATION-7 detached at main lands, detached elsewhere is refused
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

/** Each main checkout submodule whose core.worktree points away from it, with the command that points it back. */
export function repointed(root: string): { code: string; message: string; fix: string }[] {
  return links(root)
    .filter((l) => l.worktree !== null && path.resolve(path.dirname(l.config), l.worktree) !== path.resolve(path.dirname(l.config), l.want))
    .map((l) => ({
      code: "submodule-repointed",
      message: `${l.path}: core.worktree in ${l.config} is ${l.worktree}, not the main checkout's ${l.path}, so every git -C ${l.path} in the main checkout fails`,
      fix: `git config -f ${q(l.config)} core.worktree ${q(l.want)}`,
    }));
}

/** Runs step, then puts back each core.worktree it changed, saying so on stderr: a station step must never leave
 *  the main checkout's submodule pointing into a station, even when it throws. */
export function keepWorktrees<T>(root: string, step: () => T): T {
  const before = links(root);
  try {
    return step();
  } finally {
    const after = new Map(links(root).map((l) => [l.config, l.worktree]));
    for (const l of before) {
      const now = after.get(l.config);
      if (now === undefined || now === l.worktree) continue;
      const back = l.worktree === null ? ["--unset", "core.worktree"] : ["core.worktree", l.worktree];
      gitNoRecurse(root, "config", "-f", l.config, ...back);
      console.error(`jstack: ${l.path}'s core.worktree was changed to ${now ?? "nothing"}; put back to ${l.worktree ?? "unset"}`);
    }
  }
}

const rev = (repo: string, ref: string) => gitNoRecurse(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();

/** On main, or detached at main's very commit, as a recursing checkout leaves a submodule. */
export function atMain(repo: string): boolean {
  const sym = gitNoRecurse(repo, "symbolic-ref", "-q", "HEAD");
  if (sym.status === 0) return sym.stdout.trim() === `refs/heads/${MAIN}`;
  const head = rev(repo, "HEAD");
  return !!head && head === rev(repo, `refs/heads/${MAIN}`);
}

/** Moves main from `from` to `to` in one ref transaction, and a HEAD detached at `from` with it, so a submodule
 *  detached at its main stays detached at its main. Either both move or neither. */
export function moveMain(repo: string, from: string, to: string, why: string) {
  const lines = [`update refs/heads/${MAIN} ${to} ${from}`];
  if (gitNoRecurse(repo, "symbolic-ref", "-q", "HEAD").status !== 0 && rev(repo, "HEAD") === from) lines.push(`update HEAD ${to} ${from}`);
  return spawnSync("git", ["-C", repo, "update-ref", "--no-deref", "-m", why, "--stdin"], { input: `${lines.join("\n")}\n`, encoding: "utf8" });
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
