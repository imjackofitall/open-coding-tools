// The server's side of the app: the command allowlist, the one sampler and its stream, for the
// enabled modules. The sampler reads each source through the core's files and run.
import path from "node:path";
import type { SourceSpec } from "../core/contract";
import { createSampler } from "../core/sampler";
import { readJson, readLines, readText } from "../core/sources/files";
import { latest, register, setRoot } from "../core/sources/run";
import { createStream } from "../core/stream";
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
export const stream = createStream(createSampler(enabled, read));
