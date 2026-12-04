import { dlopen } from "bun:ffi";
import { closeSync, fstatSync, readFileSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Grant } from "./host.ts";
import { owns } from "../jstack/executive-chef/kitchen.ts";
import { cookView } from "./cook-view.ts";
import { OperationFailure, Refusal } from "./refusal.ts";
import { stationCommit } from "./station-commit.ts";
import { runStation } from "./station-run.ts";
import { cookCutoffMicrousd, openSubscription } from "./subscription.ts";

const refusal = () => new Refusal("station-launch", "Launch a cook through the installed jstack launcher", "Use jstack launch cook from an assigned station.");
const controller = new AbortController();
const stop = () => controller.abort(new Refusal("station-cancelled", "The managed cook was stopped", "Review any saved edits in the station."));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
let price: number | undefined;
let subscription: Awaited<ReturnType<typeof openSubscription>> | undefined;
let terminal: ReturnType<typeof cookView> | undefined;
try {
  if (!fstatSync(3).isFIFO() || !fstatSync(4).isFIFO()) throw refusal();
  // Don't pass the parent's finalisation pipes to Codex, Git or project checks.
  const libc = dlopen("/usr/lib/libSystem.B.dylib", { fcntl: { args: ["i32", "i32", "i32"], returns: "i32" } });
  try {
    for (const fd of [3, 4]) if (libc.symbols.fcntl(fd, 2, 1) !== 0) throw refusal(); // F_SETFD, FD_CLOEXEC
  } finally { libc.close(); }
  const { Version: version, Root: root, Slice: slice, Holder: holder, Card: card, AllocationID: allocationId, Brief: brief, Check: source,
    Model: model, Head: head, Git: git, NativeDir: nativeDir } = JSON.parse(readFileSync(0, "utf8"));
  const workspace = join(root, ".stations", slice);
  if (version !== 1 || workspace !== process.cwd() || typeof brief !== "string" || typeof source !== "string" || !source.trim()) throw refusal();
  const paths = owns(brief);
  if (!paths?.length) throw new Refusal("station-launch", "The assigned brief has no owned paths", "Ask the chef to correct the brief.");
  const declaredInputs = brief.match(/^Check inputs:[^\r\n]*/gmi);
  const checkInputs = declaredInputs?.[0]?.slice("Check inputs:".length).split(",").map(path => path.trim());
  if ((declaredInputs?.length ?? 0) > 1 || checkInputs?.some(path => !path))
    throw new Refusal("station-launch", "The brief must declare check inputs on one line", "List the workspace paths the approved check reads, separated by commas.");
  const check = [process.execPath, "--config=/dev/null", "--no-install", "--no-env-file", "-e", source];
  const grant: Extract<Grant, { mode: "station-write" }> = { root, mode: "station-write", slice, holder, card, allocationId, brief, paths, check };
  const directory = join(process.env.HOME!, ".chipolata-sessions");
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
  if (process.stdout.isTTY) {
    const title = /^#\s+(.+)$/m.exec(brief)?.[1]?.trim() || card;
    terminal = cookView(process.stdout, { card, title, workspace });
  }
  const pass = await runStation({ grant, directory, signal, prompt: brief, checkInputs,
    async provider(request) {
      if (!subscription) {
        subscription = await openSubscription(workspace, undefined, { model });
        await subscription.login(request.signal);
        terminal?.signedIn(model.split("/").at(-1)!);
        await subscription.admitCook(request.signal);
      }
      return subscription.turn(request);
    },
    finalise() {
      const flag = Buffer.from([1]);
      writeSync(3, flag);
      const received = readSync(4, flag, 0, 1, null);
      closeSync(3);
      closeSync(4);
      if (received !== 1 || flag[0] !== 1)
        throw new Refusal("station-authority", "The checkout approval or station lease changed", "Ask jstack for a current assignment.");
    },
    commit: active => stationCommit(grant, { git, head, nativeDir }, active),
    emit: terminal ? undefined : event => process.stdout.write(`${JSON.stringify(event)}\n`),
    sink: terminal?.sink ?? { text() {}, tool() {}, usage: meter => { price = meter.apiPriceMicrousd; } },
  });
  terminal?.handedIn(pass.commit);
} catch (error) {
  const failure = error instanceof Refusal || error instanceof OperationFailure ? error : refusal();
  const next = failure.next.replaceAll("/auth", "/auth in standalone Chipolata");
  if (terminal) terminal.refused(failure.message, next);
  else process.stderr.write(`${failure.message}\n${next}\n`);
  process.exitCode = 3;
} finally {
  try { await subscription?.close(); }
  finally { terminal?.close(); }
  if (price !== undefined) {
    const estimate = price > 0 && price < 10_000 ? "<US$0.01" : `US$${(price / 1_000_000).toFixed(2)}`;
    process.stderr.write(`API estimate: ${estimate} / US$${(cookCutoffMicrousd / 1_000_000).toFixed(2)}\n`);
  }
}
