import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { checkLogs } from "./checks.ts";
import { fileViews } from "./files.ts";
import { openHost, type Grant } from "./host.ts";
import { Refusal } from "./refusal.ts";
import { sessionRun } from "./session-run.ts";
import { openSession, type SessionRecord } from "./session-store.ts";
import { codingSession, type Provider, type TurnSink } from "./turn.ts";

// The kitchen owns the assignment, lease, check and commit operation. None is a model tool.
// The trusted caller admits the provider before passing it here. A plate is for independent review, never a landing.
export async function runStation({ grant, checkInputs, directory, provider, commit, prompt, signal, sink, maxTokens, emit, finalise }: {
  grant: Extract<Grant, { mode: "station-write" }>;
  checkInputs?: readonly string[];
  directory: string;
  provider: Provider;
  commit: (signal: AbortSignal) => string;
  prompt: string;
  signal: AbortSignal;
  sink: TurnSink;
  maxTokens?: number;
  emit?: (event: SessionRecord) => void;
  finalise?: () => void;
}) {
  if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 100_000))
    throw new Refusal("station-launch", "A station needs an explicit token threshold", "Launch from the kitchen with a current lease, its required check and a token threshold.");
  const root = realpathSync(grant.root);
  const host = openHost({ ...grant, root });
  const check = [...grant.check];
  // The trusted caller pins these paths from the assigned brief, not from the model or worktree.
  const inputs = checkInputs && [...checkInputs];
  const workspace = join(root, ".stations", grant.slice);
  const assignment = { slice: grant.slice, holder: grant.holder, card: grant.card, allocationId: grant.allocationId };
  const journal = openSession({ directory, workspace, grantIdentity: JSON.stringify({ ...grant, root, check, checkInputs: inputs }), assignment });
  const session = sessionRun(journal, emit);
  const active = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  try {
    return await session.run(active, async () => {
      host.rulesFor(undefined, new Set());
      if (inputs !== undefined) host.checkSnapshot(inputs);
      let verifiedSnapshot: string | undefined;
      const ask = codingSession(provider, fileViews(host), {
        write: true,
        check: signal => host.run(check, { signal }),
        snapshot: () => (verifiedSnapshot = host.checkSnapshot(inputs)),
        history: session.history, mutate: session.mutate, logs: checkLogs(directory, journal.id),
      });
      if (await session.turn(ask, prompt, active, sink, maxTokens) !== "passed")
        throw new Refusal("station-unverified", "The working tree did not pass its approved check after the last edit", "Fix and verify the station before asking the kitchen for a commit.");
      active.throwIfAborted();
      finalise?.();
      active.throwIfAborted();
      const id = randomUUID();
      // Keep the commit and publication in one journalled operation. If either could already
      // have happened, leave the operation unresolved for inspection instead of replaying it.
      session.record({ type: "mutation-start", id, name: "station-finalize", path: assignment.slice });
      let committing = false;
      let sha: string;
      try {
        sha = host.commitVerified(verifiedSnapshot, () => {
          active.throwIfAborted();
          committing = true;
          return commit(active);
        }, inputs);
      } catch (error) {
        if (!committing) session.record({ type: "mutation-end", id, status: "refused" });
        throw error;
      }
      const pass = await host.handIn(sha, { directory, sessionId: journal.id }, active);
      const { check: checkId, status, log: { id: logId, bytes } } = pass;
      session.record({ type: "plate_ready", assignment, commit: pass.commit, evidence: { check: checkId, status, log: { id: logId, bytes } } });
      session.record({ type: "mutation-end", id, status: "completed" });
      return pass;
    });
  } finally { journal.close(); }
}
