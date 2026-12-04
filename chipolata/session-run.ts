import { randomUUID } from "node:crypto";
import { OperationFailure, Refusal } from "./refusal.ts";
import type { SessionEvent, SessionRecord, openSession } from "./session-store.ts";
import type { codingSession, TaskPlan, TurnSink } from "./turn.ts";

export type Session = ReturnType<typeof openSession>;
export const promptLimit = 12_000;

export function sessionRun(journal: Session, emit?: (event: SessionRecord) => void) {
  const record = (event: SessionEvent) => { const saved = journal.append(event); emit?.(saved); };
  return {
    record,
    async run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
      emit?.(journal.ready);
      let result: T;
      try {
        signal.throwIfAborted();
        result = await work();
      } catch (error) {
        if (signal.aborted) record({ type: "termination", status: "cancelled", code: "session-cancelled" });
        else if (error instanceof Refusal) record({ type: "termination", status: "blocked", code: error.code });
        else record({ type: "termination", status: "failed", code: error instanceof OperationFailure ? error.code : undefined });
        throw error;
      }
      record({ type: "termination", status: "completed" });
      return result;
    },
    history() {
      const pairs = [];
      const history = journal.history;
      let bytes = 0;
      for (let i = history.length - 2; i >= 0; i -= 2) {
        const pair = [history[i], history[i + 1]];
        const size = Buffer.byteLength(JSON.stringify(pair));
        if (bytes + size > 16_000) break;
        bytes += size;
        pairs.unshift(pair);
      }
      const recent = [];
      for (let i = journal.recent.length - 1; i >= 0 && recent.length < 8; i--) {
        const event = journal.recent[i]!;
        if (event.type === "tool" && (event.name !== "run_check" || event.check === undefined && event.status === undefined) &&
          (event.success === false || event.status)) {
          recent.unshift({ name: event.name, check: event.check?.slice(0, 128), path: event.path?.slice(0, 300), status: event.status,
            code: event.code, log: event.log });
        }
      }
      const saved = journal.recovery;
      const failed = saved?.lastFailedCheck;
      let recovery;
      if (saved) {
        const omittedWrites = Math.max(0, saved.writes.length - 16);
        const confirmedWrites = [];
        for (let i = omittedWrites; i < saved.writes.length; i++) {
          const { name, path } = saved.writes[i]!;
          confirmedWrites.push(path && path.length > 300 ? { name, pathPrefix: path.slice(0, 300) } : { name, path });
        }
        recovery = { status: saved.status, task: saved.task?.slice(0, promptLimit),
          confirmedWrites, omittedWrites: omittedWrites || undefined,
          lastFailedCheck: failed && { ...failed, check: failed.check?.slice(0, 128) } };
      }
      if (pairs.length || recent.length || recovery) return JSON.stringify({ conversation: pairs, recentFailures: recent, recovery });
    },
    mutate<T>(name: string, path: string, save: () => T): T {
      const id = randomUUID();
      record({ type: "mutation-start", id, name, path });
      let result: T;
      try { result = save(); }
      catch (error) {
        // Structured host refusals occur before a save. Other errors leave the mutation unresolved.
        if (error instanceof Refusal) record({ type: "mutation-end", id, status: "refused" });
        throw error;
      }
      record({ type: "mutation-end", id, status: "completed" });
      return result;
    },
    async turn(ask: ReturnType<typeof codingSession>, prompt: string, signal: AbortSignal, sink: TurnSink, maxTokens?: number, continuation = false, plan?: TaskPlan) {
      if (!prompt.trim() || Buffer.byteLength(prompt) > promptLimit)
        throw new Refusal("prompt-size", "A task must be non-empty and at most 12 KiB", "Submit one smaller task.");
      record({ type: "prompt", text: prompt, ...(continuation ? { continuation: true } : {}) });
      const providerPrompt = continuation
        ? `${prompt}\n\nInspect the current files for confirmed edits, then continue without replaying them.`
        : prompt;
      const budget = new AbortController();
      const active = maxTokens === undefined ? signal : AbortSignal.any([signal, budget.signal]);
      let tail = "";
      const flush = () => { if (tail) { record({ type: "text", text: tail }); tail = ""; } };
      try {
        const verification = await ask(providerPrompt, active, {
          text(delta) {
            for (let offset = 0; offset < delta.length; offset += 4000) {
              tail += delta.slice(offset, offset + 4000);
              if (tail.length >= 4000) flush();
            }
            sink.text(delta);
          },
          tool(event) {
            flush();
            record({ type: "tool", name: event.name, path: event.path, success: !event.refusal,
              status: event.status, code: event.refusal?.code, check: event.check, log: event.log });
            sink.tool(event);
          },
          usage(next) {
            record({ type: "usage", contextTokens: next.contextTokens, totalTokens: next.totalTokens });
            if (maxTokens !== undefined && next.totalTokens >= maxTokens)
              budget.abort(new Refusal("token-budget", "Reported Codex usage reached the unattended token threshold", "Review the saved output before starting another request."));
            sink.usage(next);
          },
        }, plan);
        signal.throwIfAborted();
        flush();
        if (maxTokens !== undefined && budget.signal.aborted) throw budget.signal.reason;
        record({ type: "outcome", status: "completed", verification });
        return verification;
      } catch (error) {
        flush();
        const failure = signal.aborted ? signal.reason : budget.signal.reason ?? error;
        record({ type: "outcome", status: signal.aborted ? "cancelled" : failure instanceof Refusal ? "refused" : "failed",
          code: failure instanceof Refusal || failure instanceof OperationFailure ? failure.code : undefined });
        throw failure;
      }
    },
  };
}

export function sessionMetrics(events: readonly SessionRecord[]) {
  let reportedTokens = 0, previous = 0, verifiedTasks = 0;
  let latestContextTokens: number | null = null, peakContextTokens: number | null = null;
  for (const event of events) {
    if (event.type === "ready") previous = 0;
    else if (event.type === "usage") {
      reportedTokens += event.totalTokens >= previous ? event.totalTokens - previous : event.totalTokens;
      previous = event.totalTokens;
      latestContextTokens = event.contextTokens;
      if (latestContextTokens !== null && (peakContextTokens === null || latestContextTokens > peakContextTokens))
        peakContextTokens = latestContextTokens;
    } else if (event.type === "outcome" && event.status === "completed" && event.verification === "passed") verifiedTasks++;
  }
  return { reportedTokens, verifiedTasks, tokensPerVerifiedTask: verifiedTasks ? reportedTokens / verifiedTasks : null,
    latestContextTokens, peakContextTokens };
}
