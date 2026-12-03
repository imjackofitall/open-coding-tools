#!/usr/bin/env -S bun --config=/dev/null --no-install --no-env-file
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { sketchbookDark } from "../packages/design/kit/terminal.ts";
import { openHost } from "./host.ts";
import { Refusal, type Excerpt } from "./refusal.ts";
import { statusLines, terminalScreen, type Activity } from "./screen.ts";

const commands = [
  ["/read", "PATH[:FIRST-LAST]", "Read file lines and edit anchors"],
  ["/edit", "PATH#TAG FIRST-LAST", "Replace shown lines; +LINE inserts after it"],
  ["/new", "PATH", "Create a file from a multiline draft"],
  ["/run", "COMMAND", "Run a confined command; Ctrl+C cancels it"],
  ["/status", "", "Show access, model context and token usage"],
  ["/help", "", "Show commands"],
  ["/quit", "", "Close the session"],
] as const;
const help = `Commands\n${commands.map(([name, args, about]) => `  ${`${name} ${args}`.trimEnd().padEnd(25)} ${about}`).join("\n")}\n\nTab completes a command. Page Up and Page Down browse output in the full-screen view.`;
const matches = (input: string) => /^\/[a-z]*$/.test(input) ? commands.filter(([name]) => name.startsWith(input)) : [];

const anchor = (line: string) => createHash("sha256").update(line).digest("hex").slice(0, 4).toUpperCase();
const title = "Chipolata";
const cancel = "Ctrl+C to cancel";
const draftKeys = "/save to write; /cancel to discard.";

type View = { tag: number; snapshot: string; shown: Set<number> };
type InspectedFile = { view: View; lines: string[] };
type Draft = { path: string; snapshot: string | null; first: number; before: string; after: string; eol: string; finalNewline: boolean; lines: string[]; bytes: number };

function printable(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

async function main() {
  const { values } = parseArgs({ options: { workspace: { type: "string" }, write: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  if (values.help) {
    process.stdout.write(`Usage: chipolata [--workspace DIR] [--write]\n\nOffline terminal. Workspaces are read-only unless you pass --write.\nSet NO_COLOR=1 for line-based mode without artwork.\n\n${help}\n`);
    return;
  }
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY)
    throw new Refusal("terminal-required", "Chipolata needs an interactive terminal", "Run it in a terminal or use --help for launch options.");
  const workspace = realpathSync(values.workspace ?? process.cwd());
  const host = openHost({ root: workspace, mode: values.write ? "workspace-write" : "read-only" });
  const colours = !process.env.NO_COLOR && process.env.TERM !== "dumb" && /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? "")
    ? sketchbookDark() : undefined;
  const access = values.write ? "Write access" : "Read-only";
  const path = printable(workspace === process.env.HOME ? "~" :
    process.env.HOME && workspace.startsWith(`${process.env.HOME}/`) ? `~${workspace.slice(process.env.HOME.length)}` : workspace);
  const screen = colours && stdout.columns >= 24 && stdout.rows >= 10 ? terminalScreen(stdout, colours, {
    title, path, access, mascot: readFileSync(new URL("../jstack/mascot/term/sitting.ans", import.meta.url), "utf8"),
  }) : undefined;
  const write = (text: string) => { if (screen) screen.write(text); else stdout.write(text); };
  if (!screen) write(`${title}\n${path}\n/help for commands\n\n`);
  const rl = createInterface({
    input: stdin, output: screen ? undefined : stdout, terminal: true, prompt: "> ",
    completer(line: string) {
      const first = draft || command ? undefined : matches(line)[0];
      return [first ? [`${first[0]} `] : [], line];
    },
  });
  const { promise: closed, resolve: closedNow } = Promise.withResolvers<void>();
  let isClosed = false;
  let draft: Draft | undefined;
  const views = new Map<string, View>();
  let tag = 0;
  let command: AbortController | undefined;
  let pending: Promise<void> | undefined;
  let shownActivity: Activity | undefined;

  function showStatus(activity: Activity) {
    shownActivity = activity;
    write(`${statusLines(activity, access, stdout.columns || 80).join("\n")}\n`);
  }

  function inspect(path: string): InspectedFile {
    const { text, snapshot } = host.read(path);
    let view = views.get(path);
    if (view?.snapshot !== snapshot) {
      view = { tag: ++tag, snapshot, shown: new Set() };
      views.set(path, view);
    }
    return { view, lines: text.match(/[^\n]*\n|[^\n]+/g) ?? [] };
  }

  function excerpt(path: string, file: InspectedFile, first = 1, last = Infinity): Excerpt {
    const { view, lines } = file;
    const end = Math.min(first + 39, last, lines.length);
    if (lines.length && (first < 1 || first > end))
      throw new Refusal("range-invalid", `${path}#${view.tag} has ${lines.length} lines`, "Choose a range inside the file.");
    return {
      path, tag: view.tag, total: lines.length,
      lines: lines.slice(first - 1, end).map((text, index) => ({ line: index + first, anchor: anchor(text), text })),
    };
  }

  function display(page: Excerpt) {
    const { path, tag, total, lines } = page;
    const label = `${printable(path)}#${tag}`;
    if (!lines.length) {
      write(`${label}: empty file. Use /edit ${label} +0 to insert.\n`);
      return;
    }
    write(`${label} · lines ${lines[0]!.line}-${lines.at(-1)!.line} of ${total}\n`);
    const view = views.get(path);
    for (const { line, anchor: token, text } of lines) {
      write(`${line}:${token} ${printable(text.replace(/\r?\n$/, ""))}\n`);
      if (view?.tag === tag) view.shown.add(line);
    }
  }

  function report(refusal: Refusal) {
    write(`Refused [${refusal.code}]: ${printable(refusal.message)}\n`);
    if (refusal.evidence) display(refusal.evidence);
    write(`Next: ${printable(refusal.next)}\n`);
  }

  function beginEdit(arg: string) {
    const target = /^(.+)#([1-9]\d*)\s+(\+?)(\d+)(?::([a-f0-9]{4}))?(?:-([1-9]\d*)(?::([a-f0-9]{4}))?)?$/i.exec(arg);
    if (!target) throw new Refusal("edit-syntax", "The edit needs a file snapshot and range", "Use /read PATH, then /edit PATH#TAG FIRST-LAST or /edit PATH#TAG +LINE.");
    const [, path = "", expected, plus, start, startHash, end, endHash] = target;
    const first = Number(start), last = end === undefined ? first : Number(end);
    const file = inspect(path);
    const { view, lines } = file;
    if (String(view.tag) !== expected)
      throw new Refusal("stale-snapshot", `Snapshot #${expected} is no longer current. Nothing written.`,
        `Review #${view.tag} and use that tag if the edit still applies.`,
        excerpt(path, file, Math.min(Math.max(first, 1), Math.max(lines.length, 1))));
    if (last < first || last > lines.length || (!plus && first < 1) || (plus && end !== undefined) || (first === 0 && startHash))
      throw new Refusal("range-invalid", `Invalid range for ${path}#${view.tag} (${lines.length} lines)`, "Select a displayed range inside the file.");
    for (let n = Math.max(1, first); n <= last; n++) {
      if (!view.shown.has(n))
        throw new Refusal("anchors-unseen", `Line ${n} was not displayed for #${view.tag}. Nothing written.`,
          "Review the lines below, then retry the same edit.", excerpt(path, file, n, last));
    }
    for (const [n, hash] of [[first, startHash], [last, endHash]] as const) {
      if (hash && anchor(lines[n - 1]!) !== hash.toUpperCase())
        throw new Refusal("anchor-mismatch", `Line ${n} does not match the supplied anchor. Nothing written.`,
          "Use the current anchor below.", excerpt(path, file, n, n));
    }
    const sample = lines[Math.max(0, first - 1)] ?? "";
    draft = {
      path, snapshot: view.snapshot, first,
      before: lines.slice(0, plus ? first : first - 1).join(""),
      after: lines.slice(plus ? first : last).join(""),
      eol: sample.endsWith("\r\n") ? "\r\n" : "\n",
      finalNewline: lines.at(-1)?.endsWith("\n") ?? true,
      lines: [], bytes: 0,
    };
    write(`Editing ${printable(path)}#${view.tag}. ${draftKeys}\n`);
  }

  function refresh() {
    if (isClosed) return;
    const activity = command ? "Running" : draft ? "Editing" : "Ready";
    if (screen) {
      const input = command ? "" : rl.line.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
      screen.draw(activity, command ? cancel : "› ", input, command ? 0 : rl.cursor, activity === "Ready" ? matches(input) : []);
    } else {
      if (shownActivity !== activity) showStatus(activity);
      if (!command) rl.prompt();
    }
  }

  function keypress(_: string, key: { name?: string }) {
    if (key?.name === "pageup" || key?.name === "pagedown") screen?.page(key.name === "pageup" ? -1 : 1);
    else refresh();
  }

  function interrupt() {
    if (command) command.abort();
    else if (draft) {
      draft = undefined;
      rl.write(null, { ctrl: true, name: "u" });
      write("\nDraft discarded.\n");
      refresh();
    } else rl.close();
  }

  async function run(shell: string, controller: AbortController) {
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    refresh();
    if (!screen) write(`${cancel}.\n`);
    try {
      const result = await host.run(["/bin/bash", "--noprofile", "--norc", "-c", shell], {
        signal: controller.signal,
        onOutput(stream, chunk) { write(printable(decoders[stream].write(chunk))); },
      });
      write(`${printable(decoders.stdout.end() + decoders.stderr.end())}\n${result.status === 0 ? "Command passed." : `Command exited ${result.status}.`}\n`);
    } catch (e) {
      write("\n");
      report(Refusal.from(e, "command-refused", "Review the failure before retrying."));
    } finally {
      command = undefined;
      if (screen) rl.write(null, { ctrl: true, name: "u" });
      refresh();
    }
  }

  function terminate() {
    process.exitCode = 143;
    rl.close();
  }

  rl.on("SIGINT", interrupt);
  process.on("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  rl.once("close", () => {
    isClosed = true;
    command?.abort();
    closedNow();
  });
  rl.on("line", (line) => {
    if (command || isClosed) return;
    if (screen) {
      screen.page(0);
      write(`> ${printable(line)}\n`);
    }
    try {
      if (draft) {
        if (line === "/cancel") {
          draft = undefined;
          write("Draft discarded.\n");
        } else if (line === "/save") {
          const { path, snapshot, first, lines, before, after, eol, finalNewline } = draft;
          draft = undefined;
          const insert = lines.length ? `${lines.join(eol)}${after || finalNewline ? eol : ""}` : "";
          const separator = before && insert && !before.endsWith("\n") ? eol : "";
          try {
            host.write(path, before + separator + insert + after, snapshot);
          } catch (e) {
            if (!(e instanceof Refusal) || e.code !== "stale-snapshot") throw e;
            const file = inspect(path);
            throw new Refusal("stale-snapshot", "File changed while you edited. Nothing written.",
              `Review #${file.view.tag} and start a new edit.`,
              excerpt(path, file, Math.min(Math.max(first, 1), Math.max(file.lines.length, 1))));
          }
          write(`Saved ${printable(path)}.\n`);
        } else {
          const text = line === "//save" || line === "//cancel" ? line.slice(1) : line;
          const bytes = Buffer.byteLength(text) + 1;
          if (draft.bytes + bytes > 1024 * 1024)
            throw new Refusal("draft-too-large", "Draft would exceed 1 MiB; line was not added", "Save the current draft or cancel and replace a smaller range.");
          draft.bytes += bytes;
          draft.lines.push(text);
        }
        return;
      }
      const [verb = ""] = line.trim().split(/\s+/, 1);
      const arg = line.trim().slice(verb.length).trimStart();
      switch (verb) {
        case "": break;
        case "/quit": rl.close(); break;
        case "/help": write(`${help}\n`); break;
        case "/status": showStatus("Ready"); break;
        case "/read": {
          const range = /^(.*):([1-9]\d*)(?:-([1-9]\d*))?$/.exec(arg);
          const path = range?.[1] ?? arg;
          display(excerpt(path, inspect(path), range ? Number(range[2]) : 1, range?.[3] ? Number(range[3]) : Infinity));
          break;
        }
        case "/edit": case "/new": {
          if (!values.write) throw new Refusal("read-only", "Read-only workspace", "Relaunch with --write to edit files.");
          if (!arg) throw new Error(`${verb} requires a workspace-relative path`);
          if (verb === "/edit") beginEdit(arg);
          else {
            draft = { path: arg, snapshot: null, first: 1, before: "", after: "", eol: "\n", finalNewline: true, lines: [], bytes: 0 };
            write(`Creating ${printable(arg)}. ${draftKeys}\n`);
          }
          break;
        }
        case "/run":
          if (!arg) throw new Refusal("invalid-command", "/run needs a command", "Use /run COMMAND.");
          command = new AbortController();
          pending = run(arg, command);
          break;
        default:
          throw verb.startsWith("/")
            ? new Refusal("unknown-command", `Unknown command ${verb}`, "Type /help for available commands.")
            : new Refusal("model-unavailable", "No model connected", "Type /help for offline commands.");
      }
    } catch (e) {
      report(Refusal.from(e, "input-refused", "Use /help to check the command and its arguments."));
    } finally {
      refresh();
    }
  });
  if (screen) {
    stdin.on("keypress", keypress);
    stdout.on("resize", refresh);
  }
  try {
    refresh();
    await closed;
    await pending;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (screen) {
      stdin.off("keypress", keypress);
      stdout.off("resize", refresh);
      screen.close();
    }
  }
}

try {
  await main();
} catch (e) {
  const refusal = Refusal.from(e, "launch-refused", "Check --help and the workspace path.");
  process.stderr.write(`Refused [${refusal.code}]: ${printable(refusal.message)}\nNext: ${printable(refusal.next)}\n`);
  process.exitCode = 2;
}
