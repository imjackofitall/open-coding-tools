import type { WriteStream } from "node:tty";
import type { FileCall, Message } from "./conversation.ts";
import { deltaLabel, diffRows, lineCount, printable, statusLines, terminalPalette, terminalScreen, type Notice } from "./screen.ts";
import { cookCutoffMicrousd } from "./subscription.ts";
import type { Meter, TaskPlan, TurnSink } from "./turn.ts";

const title = "Chipolata";
const access = "Scoped writes";
const cap = `US$${(cookCutoffMicrousd / 1_000_000).toFixed(2)}`;
const oneLine = (text: string) => printable(text).replace(/\s+/g, " ").trim();
const pathLabel = (text: string) => printable(text).replaceAll("\n", "\\n").replaceAll("\t", "\\t");

export function cookView(output: WriteStream, { card, title: cardTitle, workspace }: { card: string; title: string; workspace: string }) {
  const assignment = `Card ${oneLine(card)} · ${oneLine(cardTitle)}`;
  const path = pathLabel(workspace);
  const palette = output.isTTY && terminalPalette(true);
  const screen = palette ? terminalScreen(output, palette, {
    title, card: assignment, path, access, savedSignIn: false, hasWorked: false,
  }) : undefined;
  let model: string | undefined;
  let meter: Meter | undefined;
  let todos: TaskPlan["items"] = [];
  let receipt: Notice | undefined;
  let plainReply = false;
  let plainUsage = "";

  function draw() {
    const activity = receipt ? receipt.tone === "success" ? "Done" : "Needs you" : model === undefined ? "Signing in" : "Working";
    screen?.draw(activity, "", 0, [], meter, receipt, undefined, todos, model, model === undefined ? "not signed in" : "signed in");
  }

  function write(text: string, kind: Message, file?: FileCall) {
    text = printable(text);
    if (!text) return;
    if (screen) {
      screen.write(text, kind, file);
      return;
    }
    const reply = kind === "reply";
    const prefix = plainReply && !reply ? "\n\n" : reply && !plainReply ? `\n${title}\n` : "";
    plainReply = reply;
    output.write(prefix + text);
  }

  function fileLabel(action: FileCall["action"], target: string, tail = ".", delta?: FileCall["delta"]) {
    const path = pathLabel(target);
    write(`${action} ${path}${tail}${delta ? ` ${deltaLabel(delta)}` : ""}\n`,
      action === "Edited" || action === "Created" ? "update" : "tool", { action, path, tail, delta });
  }

  const sink: TurnSink = {
    text: delta => write(delta, "reply"),
    usage(next) {
      meter = next;
      if (screen) draw();
      else if (!plainReply) {
        const usage = statusLines(undefined, "", output.columns || 80, false, meter, undefined, true).join(" | ");
        if (usage !== plainUsage) output.write(`${plainUsage = usage} / ${cap}\n`);
      }
    },
    tool({ name, path, refusal, todos: items, sources, status, check, checkResult, change }) {
      if (refusal) {
        const { code, message, next, evidence } = refusal;
        const excerpt = evidence ? `${pathLabel(evidence.path)}#${evidence.tag}\n${evidence.lines.map(({ line, anchor, text }) =>
          `${line}:${anchor} ${text.replace(/\r?\n$/, "")}\n`).join("")}` : "";
        write(`Refused [${oneLine(code)}]: ${message}\n${excerpt}Next: ${next}\n`, "refusal");
      } else if (items) {
        todos = items.map(({ task, done }) => ({ task: oneLine(task), done }));
        if (name === "todo_reminder") write("Todo reminder: review the open items before finishing.\n", "tool");
        if (screen) draw();
        else if (name !== "todo_reminder") write(`Checklist · ${todos.filter(item => item.done).length}/${todos.length} done\n` +
          todos.map(({ task, done }) => `  ${done ? "✓" : "○"} ${task}\n`).join(""), "tool");
      } else if (sources) {
        const tail = path ? ` for ${pathLabel(path)}.` : " for this workspace.";
        for (const { source } of sources) fileLabel("Loaded", source, tail);
      } else if (status !== undefined) {
        const label = check && check !== "default" ? `Check ${oneLine(check)}` : "Check";
        const timing = checkResult ? ` · ${checkResult.elapsedMs} ms` : "";
        const firstError = checkResult?.firstError;
        write(`${label} ${status === 0 ? "passed" : `exited ${status}`}.${timing}\n${firstError ? `${firstError}\n` : ""}`, "check");
      } else if (path && change) {
        const { added, removed, diagnostics } = change;
        const delta = added === removed ? { added: 0, removed: 0 } : { added: lineCount(added), removed: lineCount(removed) };
        fileLabel(name === "create_file" ? "Created" : "Edited", path, ".", delta);
        const rows = diffRows(change);
        if (rows.length) write(rows.join("\n") + "\n", "diff");
        if (diagnostics?.length) {
          const issues = diagnostics.slice(0, 3).map(({ line, column, rule, message }) =>
            `${pathLabel(path)}:${line}:${column} · ${rule}\n${message}`);
          if (diagnostics.length > 3) issues.push("More diagnostics in the tool result.");
          write(`${screen ? "" : "TypeScript\n"}${issues.join("\n\n")}\n`, "lint");
        }
      } else if (path) {
        fileLabel(name === "search_files" ? "Searched" : name === "list_files" ? "Listed" : "Read", path);
      }
    },
  };

  if (screen) {
    output.on("resize", draw);
    draw();
  } else output.write(`${title}\n${assignment}\n${path}\n\nChatGPT: signing in\n`);

  return {
    sink,
    signedIn(name: string) {
      model = oneLine(name);
      if (screen) draw();
      else write(`ChatGPT: signed in${model ? ` · ${model}` : ""}\n`, "tool");
    },
    handedIn(sha: string) {
      receipt = { title: "Handed in", detail: `Commit: ${oneLine(sha)}`, note: "Ready for independent review.", tone: "success" };
      draw();
    },
    refused(reason: string, next: string) {
      receipt = { title: "Cook blocked", detail: oneLine(reason), note: `Next: ${oneLine(next)}`, tone: "danger" };
      draw();
    },
    close() {
      if (screen) {
        output.off("resize", draw);
        if (screen.close()) return;
      }
      if (!receipt) return;
      const usage = statusLines(undefined, "", output.columns || 80, false, meter, model, true).join("\n");
      output.write(`\n\n${receipt.title} · ${assignment}\n${path}\n${receipt.detail}\n${receipt.note}\n${usage} / ${cap}\n`);
    },
  };
}
