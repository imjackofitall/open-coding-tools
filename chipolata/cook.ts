import { dlopen } from "bun:ffi";
import { closeSync, fstatSync, readFileSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Grant } from "./host.ts";
import { owns } from "../jstack/executive-chef/kitchen.ts";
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
  if (version !== 1 || workspace !== process.cwd() || typeof source !== "string" || !source.trim()) throw refusal();
  const paths = owns(brief);
  if (!paths?.length) throw new Refusal("station-launch", "The assigned brief has no owned paths", "Ask the chef to correct the brief.");
  const check = [process.execPath, "--config=/dev/null", "--no-install", "--no-env-file", "-e", source];
  const grant: Extract<Grant, { mode: "station-write" }> = { root, mode: "station-write", slice, holder, card, allocationId, brief, paths, check };
  const directory = join(process.env.HOME!, ".chipolata-sessions");
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
  await runStation({ grant, directory, signal, prompt: brief,
    async provider(request) {
      if (!subscription) {
        subscription = await openSubscription(workspace, undefined, { model });
        await subscription.login(request.signal);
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
    emit: event => process.stdout.write(`${JSON.stringify(event)}\n`),
    sink: { text() {}, tool() {}, usage: meter => { price = meter.apiPriceMicrousd; } },
  });
} catch (error) {
  const failure = error instanceof Refusal || error instanceof OperationFailure ? error : refusal();
  process.stderr.write(`${failure.message}\n${failure.next}\n`);
  process.exitCode = 3;
} finally {
  await subscription?.close();
  if (price !== undefined) {
    const estimate = price > 0 && price < 10_000 ? "<US$0.01" : `US$${(price / 1_000_000).toFixed(2)}`;
    process.stderr.write(`API estimate: ${estimate} / US$${(cookCutoffMicrousd / 1_000_000).toFixed(2)}\n`);
  }
}
