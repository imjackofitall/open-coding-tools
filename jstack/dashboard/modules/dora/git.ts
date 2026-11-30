// The dora module's git adapter: two read-only commands and their parsers. Every value is git's own
// output. The argv is fixed when the kitchen builds the module from its config; nothing from a
// request reaches it.
import type { CommandSpec } from "../../core/contract";

const GIT = ["git", "--no-optional-locks"] as const;
/** How far back the commit graph reaches: twice the 12-week window, so a change made before the
 *  window and shipped inside it still has its commit. */
export const GRAPH_SINCE = "--since=26.weeks.ago";
/** A cap on the graph's size, so one tick stays cheap on a busy repo. */
export const GRAPH_MAX = 20_000;

/** tags: each tag whose name matches `tags` is a deploy. merges: each merge commit on `branch`'s
 *  first-parent line is a deploy. */
export type DeployMode = "tags" | "merges";

export function gitCommands(mode: DeployMode, branch: string): Record<"dora-deploys" | "dora-graph", CommandSpec> {
  return {
    "dora-deploys":
      mode === "tags"
        ? // Name, date (an annotated tag's own date, else its commit's), the object and, for an annotated tag, its commit.
          { argv: [...GIT, "for-each-ref", "--format=%(refname:lstrip=2)%1f%(creatordate:unix)%1f%(objectname)%1f%(*objectname)", "refs/tags"], ttl: 60_000 }
        : { argv: [...GIT, "log", "--first-parent", "--merges", GRAPH_SINCE, "--format=%H%x1f%ct", branch, "--"], ttl: 60_000 },
    // Every commit on the branch (and every tag, in tags mode) with its parents, commit time and subject.
    "dora-graph": {
      argv: [...GIT, "log", GRAPH_SINCE, `-n${GRAPH_MAX}`, "--format=%H%x1f%P%x1f%ct%x1f%s", branch, ...(mode === "tags" ? ["--tags"] : []), "--"],
      ttl: 60_000,
    },
  };
}

export class Odd extends Error {}
const odd = (what: string): never => {
  throw new Odd(what);
};
const lines = (s: string) => s.split("\n").filter((l) => l !== "");
const int = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : odd(`not a number: ${s}`));
const SHA = /^[0-9a-f]{40,64}$/;

/** A tag or a merge. `at`: ms since the epoch. `sha`: the commit it ships. */
export type Ref = { name: string; sha: string; at: number };
export type Commit = { sha: string; parents: string[]; at: number; subject: string };

/** `git for-each-ref` over refs/tags: every tag, matching or not (fix tags are read from it too). */
export const parseTags = (stdout: string): Ref[] =>
  lines(stdout).map((l) => {
    const [name, date, object, peeled] = l.split("\x1f");
    const sha = peeled || object;
    if (!name || !sha || !SHA.test(sha)) odd(`tag line ${l.slice(0, 60)}`);
    return { name: name!, sha: sha!, at: int(date) * 1000 };
  });

/** `git log --first-parent --merges`: each merge named by its short sha. */
export const parseMerges = (stdout: string): Ref[] =>
  lines(stdout).map((l) => {
    const [sha, ct] = l.split("\x1f");
    if (!sha || !SHA.test(sha)) odd(`merge line ${l.slice(0, 60)}`);
    return { name: sha!.slice(0, 7), sha: sha!, at: int(ct) * 1000 };
  });

export const parseGraph = (stdout: string): Commit[] =>
  lines(stdout).map((l) => {
    const [sha, parents, ct, ...subject] = l.split("\x1f");
    if (!sha || !SHA.test(sha) || parents === undefined) odd(`log line ${l.slice(0, 60)}`);
    return { sha: sha!, parents: parents ? parents.split(" ") : [], at: int(ct) * 1000, subject: subject.join("\x1f") };
  });
