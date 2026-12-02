import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { findScopedSettings } from "@oh-my-pi/pi-coding-agent/config/settings";

declare const Bun: { TOML: { parse(text: string): { paths?: { shared?: { todos?: unknown } } } } };

type Phase = { name: string; tasks: { content: string; status: "pending" | "in_progress" | "completed" | "abandoned" }[] };
type Context = { cwd: string; agent: { kind: string }; sessionManager: { getBranch(): readonly unknown[] } };
type Omp = {
  pi: {
    USER_TODO_EDIT_CUSTOM_TYPE: string;
    getLatestTodoSnapshotIdentity(entries: readonly unknown[]): unknown;
    getLatestTodoPhasesFromEntries(entries: readonly unknown[]): Phase[];
  };
  appendEntry(type: string, data: { phases: Phase[] }): void;
  on(event: "session_start", handler: (event: unknown, ctx: Context) => void): void;
  registerTodoBackend(backend: {
    id: string;
    label: string;
    replace(phases: Phase[]): void;
    apply(change: { next: Phase[] }): { block: true; reason: string } | void;
  }): void;
};

// Requirement: TODO-PUBLISH-4 Managed to-do changes must publish
// The backend MUST refuse agent mutations before omp commits when it cannot publish the next list.
// A startup or host mutation without a veto MUST fail rather than leave an unpublished managed session running.
// Scenario: WHEN the destination is no longer writable THEN the session or mutation fails and names a fix.
// Relied on: TODO-PUBLISH-4 a publication failure refuses startup or a todo mutation
const ID = "jstack-kitchen-todos";

function refuse(error: unknown): never {
  console.error(`kitchen-todos: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

function destination(cwd: string) {
  const slice = process.env.COOK_SLICE;
  if (slice !== undefined) {
    if (!/^[A-Za-z0-9][\w.-]*$/.test(slice) || slice.toLowerCase() === "coordinator")
      throw new Error("Fix COOK_SLICE: use a station name (letters, digits, dots, underscores or hyphens), not coordinator.");
    const dir = process.env.COOK_TODOS;
    if (!dir || !isAbsolute(dir)) throw new Error("Fix COOK_TODOS: restart through open-cook to use the kitchen's absolute to-do directory.");
    return { dir, name: slice };
  }
  const config = resolve(cwd, "kitchen.config");
  const fix = `Fix ${config}: set [paths.shared] todos = "<directory>".`;
  try {
    const dir = Bun.TOML.parse(readFileSync(config, "utf8")).paths?.shared?.todos;
    if (typeof dir === "string" && dir.trim()) return { dir: resolve(cwd, dir), name: "coordinator" };
  } catch (error) {
    throw new Error(`${fix} ${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error(fix);
}

function checklist(cwd: string, playbook: string): Phase[] {
  const file = resolve(cwd, playbook);
  try {
    const text = readFileSync(file, "utf8");
    const name = /^# +(.+)$/m.exec(text)?.[1].trim() || playbook;
    const steps = [...text.matchAll(/^\d+\.[ \t]+(\S.*)$/gm)];
    if (!steps.length) throw new Error("No numbered steps.");
    return [{ name, tasks: steps.map((step, i) => ({ content: step[1].trim(), status: i === 0 ? "in_progress" : "pending" })) }];
  } catch (error) {
    throw new Error(`Fix COOK_PLAYBOOK: ${file} must be a readable Markdown file with numbered steps. ${error instanceof Error ? error.message : String(error)}`);
  }
}

function publisher(cwd: string) {
  const { dir, name } = destination(cwd);
  const file = resolve(dir, `${name}.json`);
  return (phases: Phase[]) => {
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dir, { recursive: true });
      try {
        writeFileSync(tmp, `${JSON.stringify({ name, at: new Date().toISOString(), phases }, null, 2)}\n`, { flag: "wx" });
        renameSync(tmp, file);
      } catch (error) {
        try {
          rmSync(tmp, { force: true });
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], `Remove the temporary file ${tmp}.`);
        }
        throw error;
      }
    } catch (error) {
      throw new Error(`Cannot publish to ${file}. Fix the to-do directory or its permissions, then retry.`, { cause: error });
    }
  };
}

export default function todos(pi: Omp) {
  let publish: (phases: Phase[]) => void;
  if (typeof pi.registerTodoBackend !== "function") refuse(new Error("Fix the omp version: update omp to a release with todo backends."));
  // OMP vetoes agent writes via apply; replace also covers host writes that have no veto.
  pi.registerTodoBackend({
    id: ID,
    label: "Kitchen to-dos",
    replace(phases) {
      try {
        publish(phases);
      } catch (error) {
        refuse(error);
      }
    },
    apply({ next }) {
      try {
        publish(next);
      } catch (error) {
        return { block: true, reason: `kitchen-todos: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    try {
      publish = publisher(ctx.cwd);
      const entries = ctx.sessionManager.getBranch();
      const playbook = process.env.COOK_PLAYBOOK;
      if (playbook && !pi.pi.getLatestTodoSnapshotIdentity(entries)) {
        const phases = checklist(ctx.cwd, playbook);
        // Keep the initial published list on the branch so a resume restores it.
        publish(phases);
        pi.appendEntry(pi.pi.USER_TODO_EDIT_CUSTOM_TYPE, { phases });
      } else {
        publish(pi.pi.getLatestTodoPhasesFromEntries(entries));
      }
      const settings = findScopedSettings(ctx.cwd);
      const backend = lookup("todo.backend");
      if (!settings || !backend) throw new Error("Cannot activate publication. Fix the omp version, then restart the session.");
      backend.override(settings, ID);
    } catch (error) {
      refuse(error);
    }
  });
}
