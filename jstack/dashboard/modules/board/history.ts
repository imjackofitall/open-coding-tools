// The board's History: every change the executive chef made to the cards for the chef (CARD-5), newest first, read
// from git, where each such commit names him (`Card-By: <name>`). An undo's subject names the commit it undid
// (`undid <sha>`), so a change already undone says so. Pure apart from the command.
//
// Requirement: BOARD-11 The chef sees every executive chef change, and can undo it
// The board SHALL list each card commit the executive chef made, newest first, in words, with who and when, and
// mark one a later undo undid. The top bar SHALL count the changes since the chef last opened the History.
// Scenario: WHEN the executive chef merged two cards and the chef undid an archive THEN History lists both, the archive marked undone.
// Relied on: BOARD-11 History lists the executive chef's changes newest first, an undone one marked
import type { CommandSpec, Ran } from "../../core/contract";

/** One executive chef change: its commit, when, who, what it did in words, and whether an undo undid it. */
export type Change = { sha: string; at: string; by: string; what: string; undone: boolean };

const RS = "\x1e";
const US = "\x1f";

/** The card commits of the last while that matter to History: the executive chef's, and every undo. */
export function historyCommand(dir: string): CommandSpec {
  return { argv: ["git", "log", "-n", "200", `--format=%H${US}%aI${US}%s${US}%b${RS}`, "--grep=^Card-By: ", "--grep=^card: .* undid ", "--", dir], ttl: 5_000 };
}

/** The changes from the command's output, newest first. Not read yet, not a git repo, or no such commits: none. */
export function readHistory(ran: Ran | undefined): Change[] {
  if (!ran?.done || ran.code !== 0) return [];
  const rows = ran.stdout
    .split(RS)
    .map((r) => r.replace(/^\n/, "").split(US))
    .filter((r) => r.length === 4)
    .map(([sha, at, subject, body]) => ({ sha: sha!, at: at!, what: subject!.replace(/^card: /, ""), by: /^Card-By: (.+)$/m.exec(body!)?.[1]?.trim() ?? null }));
  const undid = rows.flatMap((r) => [...r.what.matchAll(/undid ([0-9a-f]{7,40})/g)].map((m) => m[1]!));
  return rows.filter((r): r is typeof r & { by: string } => r.by !== null).map((r) => ({ ...r, undone: undid.some((u) => r.sha.startsWith(u)) }));
}
