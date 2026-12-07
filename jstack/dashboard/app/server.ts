// The server's side of the app: the command allowlist, the one sampler and its stream, for the
// enabled modules. The sampler reads each source through the core's files and run, and keeps module
// numbers in the kitchen's `.scratch/dash/history/`.
import path from "node:path";
import { startVerification } from "../core/cards/verification-server";
import type { Resolved, Sources, SourceSpec, Subscription } from "../core/contract";
import { createHistory } from "../core/history";
import { createSampler } from "../core/sampler";
import { readJson, readLines, readText } from "../core/sources/files";
import { latest, now, register, setRoot } from "../core/sources/run";
import { createStream } from "../core/stream";
import type { Board } from "../modules/board";
import { boardProgress, type BoardProgress } from "../modules/board/progress-snapshot";
import { commands, config, modules } from "./kitchen";

const root = path.resolve(config.repo.root);
setRoot(root);
register(commands);

function read(spec: SourceSpec): unknown {
  switch (spec.kind) {
    case "json":
      return readJson(root, spec.path, spec.schema);
    case "jsonl":
      return readLines(root, spec.path, spec.schema);
    case "text":
      return readText(root, spec.path, spec.maxBytes);
    case "command":
      return latest(spec.name, spec.arg);
    case "clock":
      return Date.now();
  }
}

export { config };
/** Only the modules the kitchen lists run, in its order. */
export const enabled = config.modules.flatMap((id) => modules.filter((m) => m.id === id));

const sampler = createSampler(enabled, read, Date.now, createHistory(path.join(root, ".scratch/dash/history")));
const live = createStream(sampler);

// The stream stops the sampler when its last reader leaves, but history still wants its points. So
// while no one watches, every module ticks once at the slowest module's tick. A command gives its
// cached result and refreshes behind it, so each such tick records what the one before started.
// The timer starts with the first reader: Next loads this file once for each route that imports it,
// and only the stream route's copy serves readers. It lives on globalThis so a reload in dev replaces it.
const idleKey = Symbol.for("jstack.dashboard.idle");
const scope = globalThis as unknown as Record<symbol, NodeJS.Timeout | undefined>;
let idling = false;
function idle() {
  if (idling) return;
  idling = true;
  clearInterval(scope[idleKey]);
  const tick = () => {
    if (sampler.running()) return;
    sampler.start({ change: () => {}, fail: (error) => console.warn(`history: ${error instanceof Error ? error.message : String(error)}`) });
    sampler.stop();
  };
  scope[idleKey] = setInterval(tick, Math.max(1_000, ...enabled.map((m) => m.tick)));
  scope[idleKey].unref();
  if (enabled.some((module) => module.id === "board")) startVerification(root);
}

export const stream = { open: (sub: Subscription, signal?: AbortSignal) => (idle(), live.open(sub, signal)) };

export async function readBoardProgress(): Promise<BoardProgress | null> {
  const board = enabled.find(module => module.id === "board");
  if (!board) return null;
  const sources = await Promise.all(Object.entries(board.sources as Record<string, SourceSpec>).map(async ([key, spec]) =>
    [key, spec.kind === "command" && (key === "cards" || key === "menus") ? await now(spec.name, spec.arg) : read(spec)] as const,
  ));
  return boardProgress(board.derive(Object.fromEntries(sources) as Resolved<Sources>) as Board);
}
