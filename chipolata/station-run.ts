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
export async function runStation({ grant, directory, provider, commit, prompt, signal, sink, maxTokens, emit }: {
  grant: Extract<Grant, { mode: "station-write" }>;
  directory: string;
  provider: Provider;
  commit: (signal: AbortSignal) => string;
  prompt: string;
  signal: AbortSignal;
  sink: TurnSink;
  maxTokens: number;
  emit?: (event: SessionRecord) => void;
}) {
  const check = grant.check && [...grant.check];
  if (!check?.length || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 100_000)
    throw new Refusal("station-launch", "A station needs an approved check and an explicit token threshold", "Launch from the kitchen with a current lease, its required check and a token threshold.");
  const root = realpathSync(grant.root);
  const host = openHost({ ...grant, root, check });
  const workspace = join(root, ".stations", grant.slice);
  const journal = openSession({ directory, workspace, grantIdentity: JSON.stringify({ ...grant, root, check }) });
  const session = sessionRun(journal, emit);
  const active = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  try {
    active.throwIfAborted();
    host.rulesFor(undefined, new Set());
    emit?.(journal.ready);
    let verifiedSnapshot: string | undefined;
    const ask = codingSession(provider, fileViews(host), {
      write: true,
      check: signal => host.run(check, { signal }),
      snapshot: () => (verifiedSnapshot = host.checkSnapshot()),
      history: session.history, mutate: session.mutate, logs: checkLogs(directory, journal.id),
    });
    if (await session.turn(ask, prompt, active, sink, maxTokens) !== "passed")
      throw new Refusal("station-unverified", "The working tree did not pass its approved check after the last edit", "Fix and verify the station before asking the kitchen for a commit.");
    active.throwIfAborted();
    // Revalidate the lease just before handing control back to the trusted commit authority.
    if (verifiedSnapshot === undefined || host.checkSnapshot() !== verifiedSnapshot)
      throw new Refusal("station-unverified", "The station no longer matches its approved check", "Rerun the approved check before asking the kitchen for a commit.");
    active.throwIfAborted();
    const sha = session.mutate("commit", grant.slice, () => commit(active));
    const pass = await host.handIn(sha, active);
    session.record({ type: "plate", status: "passed", commit: pass.commit });
    return pass;
  } catch (error) {
    session.record({ type: "plate", status: error instanceof Refusal || active.aborted ? "refused" : "failed",
      code: error instanceof Refusal ? error.code : active.aborted ? "station-cancelled" : undefined });
    throw error;
  } finally { journal.close(); }
}
