#!/usr/bin/env -S bun --config=/dev/null --no-install --no-env-file
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { sketchbookDark } from "../packages/design/kit/terminal.ts";
import { checkCommands, checkLogs, type Check } from "./checks.ts";
import { terminalComposer } from "./composer.ts";
import type { FileCall, FileUpdateAction, LineDelta, Message } from "./conversation.ts";
import { fileViews, type EditPlan, type FileChange } from "./files.ts";
import { openHost } from "./host.ts";
import { listProjectSkills, loadProjectSkill } from "./project-skills.ts";
import { OperationFailure, Refusal, type Excerpt } from "./refusal.ts";
import { cancelHint, cancelKey, statusLines, terminalScreen, type Activity, type Notice } from "./screen.ts";
import { promptLimit, sessionMetrics, sessionRun, type Session } from "./session-run.ts";
import { inspectSession, openSession, type SessionRecord } from "./session-store.ts";
import { hasSavedSubscription, openSubscription, type Subscription } from "./subscription.ts";
import { codingSession, type Meter, type ProposedEdit, type TaskPlan, type TurnSink } from "./turn.ts";
import { foreground, paint, reset, terminalTokens } from "./tui.ts";

declare const Bun: {
  spawn(options: { cmd: string[]; stdout: "ignore"; stderr: "ignore"; signal: AbortSignal }): { exited: Promise<number> };
};

const commands = [
  ["/read", "PATH[:FIRST-LAST]", "Read file lines and edit anchors"],
  ["/ls", "[PATH]", "List visible files and folders"],
  ["/search", "TEXT", "Find literal text with edit anchors"],
  ["/edit", "PATH#TAG FIRST-LAST", "Replace shown lines; +LINE inserts after it"],
  ["/new", "PATH", "Create a file from a multiline draft"],
  ["/apply", "", "Apply the pending proposal"],
  ["/discard", "", "Discard the pending proposal"],
  ["/run", "COMMAND", `Run a confined command; ${cancelKey} cancels it`],
  ["/job", "TASK", "Run a supervised task for up to three turns"],
  ["/todo", "", "Show the latest task checklist"],
  ["/auth", "", "Sign in to Codex with your ChatGPT subscription"],
  ["/log", "[ID STREAM FIRST LAST]", "Open the latest check log or a line range"],
  ["/rules", "[PATH]", "Show active project rules and their scopes"],
  ["/grant", "[read-only|write|PATH|add PATH]", "Show or change workspace access"],
  ["/skills", "[NAME]", "List or read portable project skills"],
  ["/ponytail", "[lite|full|ultra]", "Show or change Ponytail level"],
  ["/session", "", "Show the ID for resuming this session"],
  ["/status", "", "Show access, model context and token usage"],
  ["/help", "", "Show commands"],
  ["/quit", "", "Close the session"],
] as const;
const help = `Commands\n${commands.map(([name, args, about]) => `  ${`${name} ${args}`.trimEnd().padEnd(25)} ${about}`).join("\n")}\n\nEnter sends. While working, Enter queues and ⌘Enter sends now. Alt+Enter adds a line. Tab completes commands.`;
const matches = (input: string) => /^\/[a-z]*$/.test(input) ? commands.filter(([name]) => name.startsWith(input)) : [];

const title = "Chipolata";
const trail = ["On the scent", "Herding semicolons", "Fetching a fix", "Untangling the lead", "Sniffing for loose ends"];
const draftKeys = "/save to write; /cancel to discard.";
const readArt = (name: string) => readFileSync(new URL(`../jstack/mascot/term/${name}.ans`, import.meta.url), "utf8");

type Draft = { plan: EditPlan; lines: string[]; bytes: number };

function printable(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

const deltaLabel = ({ added, removed }: LineDelta) => `[+${added}/−${removed}]`;
function lineCount(text: string) {
  let count = Number(text.length > 0 && !text.endsWith("\n"));
  for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", end + 1)) count++;
  return count;
}

const shellArgs = (shell: string) => ["/bin/bash", "--noprofile", "--norc", "-c", shell];

type Access = { mode: "read-only" } | { mode: "workspace-write"; paths?: readonly string[] };
type Admitted = { grant: Access & { root: string }; host: ReturnType<typeof openHost> };
const readOnly: Access = { mode: "read-only" };
const writeAccess: Access = { mode: "workspace-write" };
const terminalPalette = () => !process.env.NO_COLOR && process.env.TERM !== "dumb" && /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? "")
  ? sketchbookDark() : undefined;

const mascotFont = new URL("../jstack/mascot/term/ChipolataPixels.otf", import.meta.url);
function colourBadge() {
  const { CHIPOLATA_PIXEL_BADGE: override, NODETERM_NODE_ID: node } = process.env;
  if (override === "1") return true;
  if (override === "0" || !node || process.platform !== "darwin") return false;
  const font = statSync(join(homedir(), "Library", "Fonts", "ChipolataStatus.otf"), { throwIfNoEntry: false });
  return font?.isFile() && font.size === statSync(mascotFont).size;
}

async function trustFolder(workspace: string): Promise<Access | undefined> {
  const { stdin, stdout } = process;
  const palette = terminalPalette();
  const tokens = palette && terminalTokens(palette);
  const label = (text: string) => tokens ? `${foreground(tokens.action)}\x1b[1m${text}${reset}` : text;
  const heading = tokens ? `${paint(tokens.text, true, tokens.surface)}  Trust this folder?  ${reset}` : "  Trust this folder?";
  if (tokens) stdout.write("\x1b[?1049h\x1b[2J\x1b[H");
  stdout.write(`\n${heading}\n  ${printable(workspace)}\n\n  Trust lets Chipolata edit eligible files in this folder. It does not authorise shell checks.\n\n` +
    `  ${label("1")}  Trust folder\n  ${label("2")}  Open read-only\n  ${label("3")}  Exit\n\n`);
  const input = createInterface({ input: stdin, output: stdout, terminal: true, prompt: "  Choose [2]: " });
  try {
    input.prompt();
    for await (const value of input) {
      switch (value.trim()) {
        case "1": return writeAccess;
        case "": case "2": return readOnly;
        case "3": return;
        default: input.prompt();
      }
    }
  } finally {
    input.close();
    if (tokens) stdout.write("\x1b[?1049l");
  }
}

function grantChoice(arg: string, paths?: readonly string[]): Access {
  if (arg === "read-only") return readOnly;
  if (arg === "write") return writeAccess;
  const add = arg.startsWith("add ");
  const path = add ? arg.slice(4).trimStart() : arg;
  return { mode: "workspace-write", paths: [...new Set([...(add ? paths ?? [] : []), path])].sort() };
}

async function main() {
  const { values } = parseArgs({ options: {
    workspace: { type: "string" }, "read-only": { type: "boolean" }, write: { type: "boolean" }, "allow-write": { type: "string", multiple: true },
    review: { type: "boolean" }, "validate-config": { type: "boolean" },
    check: { type: "string", multiple: true }, "check-path": { type: "string", multiple: true },
    help: { type: "boolean", short: "h" }, version: { type: "boolean" }, prompt: { type: "string" }, task: { type: "string" },
    "max-tokens": { type: "string" }, inspect: { type: "string" }, metrics: { type: "string" }, resume: { type: "string" },
  } });
  if (values.help) {
    process.stdout.write(`Usage: chipolata [--workspace DIR] [--read-only | --write | --allow-write PATH ...] [--review] [--check [NAME=]COMMAND] [--check-path PATH ...] [--resume ID]\n       chipolata --validate-config [same workspace, access and check options]\n       chipolata --task TEXT [same grant options, interactive]\n       chipolata --prompt TEXT --max-tokens N [same grant options, unattended]\n       chipolata --inspect ID | --metrics ID | --version\n\nChoose folder access when opening interactively, or pass a grant. Validation defaults to read-only and does not start a session or run checks. --review requires --allow-write PATH and an interactive terminal. Use /auth to connect your ChatGPT subscription. Unattended output is JSONL and requires verifiable quota. Set NO_COLOR=1 for line-based mode.\n\n${help}\n`);
    return;
  }
  if (values.version) { process.stdout.write("chipolata 0.1.0\n"); return; }
  const inspect = values.inspect ?? values.metrics;
  const validate = values["validate-config"];
  if (validate && (inspect !== undefined || values.prompt !== undefined || values.task !== undefined || values.resume !== undefined ||
      values.review || values["max-tokens"] !== undefined))
    throw new Refusal("validate-options", "--validate-config cannot be combined with session options",
      "Use only workspace, access and check options with --validate-config.");
  if (inspect !== undefined) {
    if ((values.inspect !== undefined && values.metrics !== undefined) || values.prompt !== undefined || values.task !== undefined || values.resume !== undefined ||
        values["read-only"] || values.write || values["allow-write"] || values.review || values.check || values["check-path"] || values.workspace || values["max-tokens"])
      throw new Refusal("inspect-options", "Session inspection cannot be combined with a launch grant", "Use chipolata --inspect ID or --metrics ID.");
    const directory = join(realpathSync(process.env.HOME || homedir()), ".chipolata-sessions");
    const { events } = inspectSession(directory, inspect);
    if (values.metrics !== undefined) process.stdout.write(`${JSON.stringify(sessionMetrics(events))}\n`);
    else for (const event of events) process.stdout.write(`${JSON.stringify(event)}\n`);
    return;
  }
  const headless = values.prompt !== undefined;
  if (values.review && (headless || !values["allow-write"]?.length || values.write))
    throw new Refusal("review-options", "--review requires an interactive session with scoped writes", "Use --review with --allow-write PATH in a terminal.");
  if (values.task !== undefined && (headless || !values.task.trim()))
    throw new Refusal("interactive-task", "Supply one non-empty interactive or unattended task", "Use --task TEXT in a terminal or --prompt TEXT unattended, not both.");
  const bound = Number(values["max-tokens"]);
  if (headless ? (!Number.isSafeInteger(bound) || bound < 1 || bound > 100_000) : values["max-tokens"] !== undefined)
    throw new Refusal("token-budget", "Headless requests need an explicit token threshold between 1 and 100000", "Use --prompt TEXT --max-tokens N.");
  if (!validate && !headless && (!process.stdin.isTTY || !process.stdout.isTTY))
    throw new Refusal("terminal-required", "Chipolata needs an interactive terminal", "Run it in a terminal or use --prompt TEXT with --max-tokens N.");
  const workspace = realpathSync(values.workspace ?? process.cwd());
  if (Number(Boolean(values["read-only"])) + Number(Boolean(values.write)) + Number(Boolean(values["allow-write"])) > 1)
    throw new Refusal("write-grant", "Choose one workspace access mode", "Use --read-only, --write or one or more --allow-write PATH flags.");
  const paths = values["allow-write"] && [...new Set(values["allow-write"])].sort();
  const checkPaths = values["check-path"]?.sort();
  const commands = checkCommands(values.check);
  if (checkPaths && !commands.size) throw new Refusal("check-path", "--check-path needs an authorised check", "Add --check COMMAND or remove --check-path.");
  const access = paths ? { mode: "workspace-write", paths } as const : values.write ? writeAccess :
    values["read-only"] || validate || headless || values.resume ? readOnly : await trustFolder(workspace);
  if (!access) return;
  function admit(selected: Access): Admitted {
    const grant = { root: workspace, ...selected };
    return { grant, host: openHost(grant) };
  }
  let { grant, host } = admit(access);
  if (validate) {
    if (checkPaths) host.checkSnapshot(checkPaths);
    const scope = (paths: readonly string[]) => paths.map(path => printable(JSON.stringify(path))).join(", ");
    const writes = grant.mode === "workspace-write" ? `\nWrite scope: ${grant.paths ? scope(grant.paths) : "eligible workspace files"}` : "";
    process.stdout.write(`Configuration valid. No session started or checks run.\nWorkspace: ${scope([grant.root])}\nAccess: ${grant.mode}${writes}\n` +
      `Checks: ${[...commands.keys()].join(", ") || "none"}\nCheck inputs: ${checkPaths ? scope(checkPaths) : commands.size ? "workspace (default)" : "none"}\n`);
    return;
  }
  const directory = join(realpathSync(process.env.HOME || homedir()), ".chipolata-sessions");
  let resume = values.resume, initial = values.task, changed = false;
  for (;;) {
    const activeHost = host;
    const checks = new Map<string, Check>([...commands].map(([name, command]) => [name, signal => activeHost.run(shellArgs(command), { signal })]));
    const journal = openSession({ directory, workspace,
      grantIdentity: JSON.stringify([grant, [...commands].sort(), ...(checkPaths ? [checkPaths] : []), ...(values.review ? [{ review: true }] : [])]),
      id: resume });
    try {
      const next = await useWorkspace({ workspace, host, writable: grant.mode === "workspace-write",
        paths: grant.mode === "workspace-write" ? grant.paths : undefined, checkPaths, journal, directory, checks,
        snapshot: checks.size ? () => activeHost.checkSnapshot(checkPaths) : undefined, initial, review: values.review,
        request: headless ? { prompt: values.prompt!, bound } : undefined, resumed: resume !== undefined,
        changeAccess: values.review || headless ? undefined : admit, changed });
      if (!next) return;
      ({ grant, host } = next);
      resume = initial = undefined;
      changed = true;
    } finally { journal.close(); }
  }
}

async function useWorkspace({ workspace, host, writable, paths, checkPaths, journal, directory, checks, request, resumed, snapshot, initial, review,
  changeAccess, changed }: {
  workspace: string; host: ReturnType<typeof openHost>; writable: boolean; paths?: readonly string[]; checkPaths?: readonly string[];
  journal: Session; directory: string;
  checks: ReadonlyMap<string, Check>; request?: { prompt: string; bound: number }; resumed: boolean;
  snapshot?: () => string; initial?: string; review?: boolean;
  changeAccess?: (access: Access) => Admitted; changed: boolean;
}) {
  const { stdin, stdout } = process;
  const files = fileViews(host);
  const emit = request ? (event: SessionRecord) => { stdout.write(`${JSON.stringify(event)}\n`); } : undefined;
  const session = sessionRun(journal, emit);
  const logs = checkLogs(directory, journal.id);
  let subscription: Subscription | undefined;
  let ask: ReturnType<typeof codingSession> | undefined;
  let meter: Meter | undefined;
  let model: string | undefined;
  const turn: ReturnType<typeof codingSession> = async (prompt, signal, sink, plan) =>
    ((subscription?.signedIn && ask) || await connect(signal))(prompt, signal, sink, plan);
  if (request) {
    const controller = new AbortController();
    const interrupt = () => controller.abort();
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    try {
      const active = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      await session.run(active, () => session.turn(turn, request.prompt, active, { text() {}, tool() {}, usage() {} }, request.bound));
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      await subscription?.close();
    }
    return;
  }
  const colours = terminalPalette();
  const access = paths ? "Scoped writes" : writable ? "Write access" : "Read-only";
  const path = printable(workspace === process.env.HOME ? "~" :
    process.env.HOME && workspace.startsWith(`${process.env.HOME}/`) ? `~${workspace.slice(process.env.HOME.length)}` : workspace);
  let savedSignIn = hasSavedSubscription();
  const screen = colours ? terminalScreen(stdout, colours, {
    title, path, access, savedSignIn, mascot: readArt("sitting"),
    hasWorked: resumed && journal.history.some(message => message.role === "assistant"),
    badge: readArt(colourBadge() ? "status-pixels" : "status"),
  }) : undefined;
  const write = (text: string, kind: Message = "output") => { if (screen) screen.write(text, kind); else stdout.write(text); };
  const fileLabel = (action: FileCall["action"], target: string, suffix = ".", delta?: LineDelta) => {
    const path = printable(target).replaceAll("\n", "\\n");
    const tail = printable(suffix);
    const text = `${action} ${path}${tail}${delta ? " " + deltaLabel(delta) : ""}\n`;
    if (screen) screen.write(text, action === "Created" || action === "Edited" ? "update" : "tool", { action, path, tail, delta });
    else stdout.write(text);
  };
  if (!screen) write(`${title}\n${path}\nPonytail · ${journal.ponytail ?? "full"}  |  /help for commands\n\n`);
  if (changed) write(`New session · ${access}\n`, "tool");
  if (resumed) for (const message of journal.history) write(printable(message.text) + "\n", message.role === "user" ? "prompt" : "reply");
  const recovery = resumed ? journal.recovery : undefined;
  const lastFailedCheck = recovery?.failedChecks.at(-1);
  let recentLog: { id: string; stream?: "stdout" | "stderr" } | undefined = lastFailedCheck?.log;
  if (recovery) {
    write(`Previous task ${recovery.status === "interrupted" ? "was interrupted" : "did not verify"}.\n`, "tool");
    if (recovery.task) write(`Task: ${printable(recovery.task).slice(0, 500)}\n`, "tool");
    for (const { path } of recovery.writes.slice(0, 8)) if (path) write(`Already saved: ${printable(path)}\n`, "tool");
    if (lastFailedCheck) {
      const { check, status, code, log } = lastFailedCheck;
      write(`Last failed check: ${printable(check ?? "default")}${status === undefined ? "" : ` (exit ${status})`}${code ? ` · ${code}` : ""}${log ? " · /log to open" : ""}\n`, "tool");
    }
    write("Review the current files, then send a new instruction to continue. Nothing was replayed.\n", "tool");
  }
  const { promise: closed, resolve: closedNow } = Promise.withResolvers<void>();
  let isClosed = false;
  let draft: Draft | undefined;
  let nextAccess: Admitted | undefined;
  let proposal: readonly ProposedEdit[] | undefined;
  let latestPlan: TaskPlan = { items: [] };
  let command: { controller: AbortController; activity: "Running" | "Signing in" | "Working"; edits?: Map<string, LineDelta> } | undefined;
  let pending: Promise<void> | undefined;
  let shownActivity: Activity | undefined;
  const animateTrail = process.env.REDUCE_MOTION !== "1";
  let trailIndex = 0, trailTick = 0;
  let notice: Notice | undefined;

  const rl = screen ? undefined : createInterface({
    input: stdin, output: stdout, terminal: true, prompt: "Ask: ",
    completer(line: string) {
      const first = draft || command ? undefined : matches(line)[0];
      return [first ? [`${first[0]} `] : [], line];
    },
  });
  const composer = screen && terminalComposer(stdin, {
    change: refresh, submit: handleLine, cancel: interrupt, close: closeSession,
    scroll: (direction, rows) => screen.scroll(direction, rows), blocked: () => !!command && command.activity !== "Working",
    steer: steerTurn, working: () => command?.activity === "Working",
    select: (phase, column, row) => screen.select(phase, column, row),
    complete: line => !command && !draft && matches(line)[0] ? `${matches(line)[0]![0]} ` : undefined,
  });

  function present(next: Notice) {
    const previous = notice;
    notice = next;
    if (!screen) {
      if (previous?.title !== next.title) write(`${next.title}\n`);
      write(`${next.detail}\n${next.link ? `${next.link.url}\n` : ""}${next.note ? `${next.note}\n` : ""}`);
    }
    refresh();
  }

  async function showAuthUrl(url: string, signal: AbortSignal) {
    present({ title: "Connect ChatGPT", detail: "Opening your browser…", tone: "action" });
    let opened = false;
    try {
      const opener = Bun.spawn({
        cmd: ["/usr/bin/open", url], stdout: "ignore", stderr: "ignore",
        signal: AbortSignal.any([signal, AbortSignal.timeout(2_500)]),
      });
      opened = await opener.exited === 0;
    } catch { /* Keep the manual link if the browser launcher fails. */ }
    if (signal.aborted) return;
    present(opened ? {
      title: "Connect ChatGPT", detail: "Continue in your browser.", tone: "action",
      link: { url, label: "Open ChatGPT sign-in" },
    } : {
      title: "Browser didn’t open", detail: "Open this link to sign in.", tone: "danger", link: { url },
    });
  }

  async function connect(signal: AbortSignal, showUrl?: (url: string) => Promise<void>) {
    const connection = await openSubscription(workspace, ({ model: name }) => {
      model = printable(name).replace(/\s+/g, " ").trim();
      if (!request && screen) refresh();
    });
    try {
      await connection.login(signal, showUrl);
      if (request) await connection.admitUnattended(request.bound, signal);
    } catch (error) {
      await connection.close();
      throw error;
    }
    if (!request) savedSignIn = true;
    subscription = connection;
    meter = { contextTokens: null, totalTokens: 0 };
    return ask = codingSession(connection.turn, files, {
      write: writable, checks, logs, snapshot, history: session.history, mutate: session.mutate, ponytail: () => journal.ponytail ?? "full",
      propose: review ? showProposal : undefined,
    });
  }

  async function authenticate(signal: AbortSignal) {
    ask = undefined;
    if (meter) session.record({ type: "usage", contextTokens: null, totalTokens: 0 });
    meter = undefined;
    model = undefined;
    const previous = subscription;
    subscription = undefined;
    present({ title: "Connect ChatGPT", detail: "Checking sign-in…", tone: "action" });
    await previous?.close();
    try {
      await connect(signal, url => showAuthUrl(url, signal));
      present({
        title: "Codex connected", detail: "Type a task for this workspace.",
        note: "Sign-in is saved for new panes. Prompts and requested file excerpts go to OpenAI.", tone: "success",
      });
    } catch (error) {
      if (!signal.aborted) {
        notice = undefined;
        refresh();
        throw error;
      }
      present({ title: "Sign-in cancelled", detail: "Use /auth to try again.", tone: "action" });
    }
  }

  function closeSession() {
    isClosed = true;
    command?.controller.abort();
    closedNow();
  }

  function showStatus(activity: Activity) {
    shownActivity = activity;
    write(`${statusLines(activity, access, stdout.columns || 80, false, meter, model).join("\n")}\n`);
  }

  function diffRows({ removed, added }: FileChange, limit = 12) {
    const rows: string[] = [];
    if (removed !== added) {
      for (const [mark, text] of [["-", removed], ["+", added]] as const) {
        let count = 0;
        for (const [line] of text.matchAll(/[^\n]*\n|[^\n]+/g)) {
          if (count++ === limit) { rows.push(`… more ${mark === "+" ? "added" : "removed"} lines`); break; }
          rows.push(`${mark} ${printable(line.replace(/\r?\n$/, ""))}`);
        }
      }
    }
    return rows;
  }

  function showUpdate(action: FileUpdateAction, path: string, change: FileChange) {
    const { added, removed, diagnostics } = change;
    const delta = added === removed ? { added: 0, removed: 0 } : { added: lineCount(added), removed: lineCount(removed) };
    fileLabel(action, path, ".", delta);
    if (command && (action === "Created" || delta.added || delta.removed)) {
      const edits = command.edits ??= new Map();
      const prior = edits.get(path);
      edits.set(path, prior ? { added: prior.added + delta.added, removed: prior.removed + delta.removed } : delta);
    }
    const rows = diffRows(change);
    if (rows.length) write(rows.join("\n") + "\n", "diff");
    if (diagnostics?.length) {
      const issues = diagnostics.slice(0, 3).map(({ line, column, rule, message }) =>
        `${printable(path)}:${line}:${column} · ${rule}\n${printable(message)}`);
      if (diagnostics.length > 3) issues.push("More diagnostics in the tool result.");
      write(`${screen ? "" : "TypeScript\n"}${issues.join("\n\n")}\n`, "lint");
    }
  }

  function showChanges(edits: ReadonlyMap<string, LineDelta>) {
    let added = 0, removed = 0;
    const rows = [];
    for (const [path, delta] of edits) {
      added += delta.added;
      removed += delta.removed;
      rows.push(`${printable(path).replaceAll("\n", "\\n")} ${deltaLabel(delta)}`);
    }
    write(`Changes · ${edits.size} ${edits.size === 1 ? "file" : "files"} ${deltaLabel({ added, removed })}\n${rows.join("\n")}\n`, "changes");
  }

  function showProposal(edits: readonly ProposedEdit[]) {
    if (proposal)
      throw new Refusal("proposal-pending", "A proposal is already pending", "Use /apply or /discard before proposing another batch.");
    const previews = edits.map(({ plan, lines }) => ({ path: plan.path, rows: diffRows(files.preview(plan, lines), Infinity) }));
    proposal = edits;
    for (const { path, rows } of previews) {
      write(`Proposed ${printable(path).replaceAll("\n", "\\n")}.\n`, "tool");
      if (rows.length) write(rows.join("\n") + "\n", "diff");
    }
    write("Use /apply to save the proposal or /discard to drop it.\n", "tool");
  }

  function excerptText({ path, tag, total, lines }: Excerpt) {
    const label = `${printable(path)}#${tag}`;
    if (!lines.length) return `${label}: empty file. Use /edit ${label} +0 to insert.\n`;
    const content = lines.map(({ line, anchor, text }) => `${line}:${anchor} ${printable(text.replace(/\r?\n$/, ""))}`).join("\n");
    return `${label} · lines ${lines[0]!.line}-${lines.at(-1)!.line} of ${total}\n${content}\n`;
  }

  function display(page: Excerpt) {
    write(excerptText(page), "tool");
    files.expose(page);
  }

  function report(refusal: Refusal, retrying = false) {
    const { code, evidence } = refusal;
    if (screen && (code === "rule-protected-policy" || code === "rule-unverified-check")) {
      const claim = code === "rule-unverified-check";
      const title = claim ? "No passing check" : "AGENTS.md · Edit blocked";
      const next = retrying ? "↻ Retrying once" : `Retry stopped. ${printable(refusal.next)}`;
      write(`${title}\n${next}\n`, claim ? "ponytail" : "rule");
      return;
    }
    const reason = `Refused [${code}]: ${printable(refusal.message)}\n`;
    const next = `Next: ${printable(refusal.next)}\n`;
    write(reason + (evidence ? excerptText(evidence) : "") + next, "refusal");
    if (evidence) files.expose(evidence);
  }

  function beginEdit(arg: string) {
    const target = /^(.+)#([1-9]\d*)\s+(\+?)(\d+)(?::([a-f0-9]{4}))?(?:-([1-9]\d*)(?::([a-f0-9]{4}))?)?$/i.exec(arg);
    if (!target) throw new Refusal("edit-syntax", "The edit needs a file snapshot and range", "Use /read PATH, then /edit PATH#TAG FIRST-LAST or /edit PATH#TAG +LINE.");
    const [, path = "", expected, plus, start, startHash, end, endHash] = target;
    const first = Number(start), last = end === undefined ? first : Number(end);
    if (plus && end !== undefined)
      throw new Refusal("range-invalid", "Insertion needs one line, not a range", "Use +LINE after the snapshot tag.");
    draft = { plan: files.prepare(path, Number(expected), first, last, { insert: Boolean(plus), firstHash: startHash, lastHash: endHash }), lines: [], bytes: 0 };
    write(`Editing ${printable(path)}#${expected}. ${draftKeys}\n`);
  }

  function refresh() {
    if (isClosed) return;
    const activity = command?.activity === "Signing in" && notice?.link ? "Needs you" :
      command?.activity ?? (draft ? "Editing" : "Ready");
    if (screen) {
      const editable = !command || command.activity === "Working";
      const input = editable ? composer!.line.replaceAll("\t", " ") : "";
      screen.draw(activity, input, editable ? composer!.cursor : 0, activity === "Ready" ? matches(input) : [], meter, notice,
        activity === "Working" ? trail[trailIndex] + (animateTrail ? ".".repeat(1 + trailTick % 3) : "...") : undefined, latestPlan.items, model,
        subscription?.signedIn ? "signed in" : savedSignIn ? "sign-in saved" : "not signed in");
    } else {
      if (shownActivity !== activity) showStatus(activity);
      if (!command) rl?.prompt();
    }
  }

  function interrupt() {
    if (command) command.controller.abort();
    else if (draft) {
      draft = undefined;
      composer?.clear();
      rl?.write(null, { ctrl: true, name: "u" });
      write("\nDraft discarded.\n");
      refresh();
    } else if (composer?.line) { composer.clear(); refresh(); }
    else stopInput();
  }

  async function run(shell: string, signal: AbortSignal) {
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    const result = await host.run(shellArgs(shell), {
      signal,
      onOutput(stream, chunk) { write(printable(decoders[stream].write(chunk))); },
    });
    write(printable(decoders.stdout.end() + decoders.stderr.end()));
    if (!screen) write("\n");
    write(`${result.status === 0 ? "Command passed." : `Command exited ${result.status}.`}\n`, "tool");
  }

  function start(work: (signal: AbortSignal) => Promise<void>, activity: NonNullable<typeof command>["activity"] = "Running") {
    const controller = new AbortController();
    command = { controller, activity };
    refresh();
    if (!screen) write(`${cancelHint}.\n`);
    pending = finish(work, controller.signal, activity === "Working" && screen !== undefined);
  }

  async function finish(work: (signal: AbortSignal) => Promise<void>, signal: AbortSignal, showTrail: boolean) {
    const tick = showTrail && animateTrail ? setInterval(() => {
      trailTick = (trailTick + 1) % 12;
      if (!trailTick) trailIndex = (trailIndex + 1) % trail.length;
      refresh();
    }, 400) : undefined;
    try {
      await work(signal);
    } catch (e) {
      if (!screen) write("\n");
      if (e instanceof OperationFailure) write(`Connection issue: ${printable(e.message)}\n${printable(e.next)}\n`);
      else report(Refusal.from(e, "operation-failed", "Review the failure before retrying."));
    } finally {
      clearInterval(tick);
      if (showTrail) trailIndex = (trailIndex + 1) % trail.length;
      trailTick = 0;
      if (command?.edits) showChanges(command.edits);
      command = undefined;
      refresh();
    }
  }

  function terminate() {
    process.exitCode = 143;
    stopInput();
  }

  function stopInput() {
    if (rl) rl.close();
    else closeSession();
  }

  async function steerTurn(text: string) {
    const message = text.trim();
    const active = command;
    if (!message || active?.activity !== "Working") return;
    try {
      const scope = latestPlan.steering ? `${latestPlan.steering}\n${message}` : message;
      if (Buffer.byteLength(scope) > promptLimit)
        throw new Refusal("steer-size", "Steering messages exceed 12 KiB for this task", "Keep the draft for a new task or shorten it.");
      if (!subscription || active.controller.signal.aborted)
        throw new Refusal("steer-idle", "Codex is not accepting steering yet", "Your draft is saved in the composer. Try when the turn is running.");
      await subscription.steer(message, () => {
        latestPlan.steering = scope;
        latestPlan.revise = true;
        session.record({ type: "steer", text: message });
        if (composer?.line === text) composer.clear();
        screen?.scroll(0);
        write(`Steering sent: ${printable(message)}\n`, "prompt");
        refresh();
      });
    } catch (error) {
      if (!isClosed) report(Refusal.from(error, "steer-failed", "Codex did not confirm the message. Your draft is still in the composer."));
    }
  }

  function submitTask(text: string, job = false) {
    if (!ask && !hasSavedSubscription()) {
      report(new Refusal("model-unavailable", "No model connected", "Type /auth to connect Codex, or /help for offline commands."));
      return;
    }
    const plan: TaskPlan = { items: [] };
    latestPlan = plan;
    start(async signal => {
      for (let attempt = 1; ; attempt++) {
        try {
          await session.turn(turn, text, signal, turnSink, undefined, attempt > 1, plan);
          break;
        } catch (error) {
          if (!job || signal.aborted || !(error instanceof Refusal) || error.code !== "turn-tool-limit") throw error;
          if (attempt === 3) {
            throw new Refusal("job-turn-limit", "Job reached the three-turn limit", "Inspect the confirmed edits before deciding whether to continue.");
          }
          write(`Job: tool limit reached; continuing with turn ${attempt + 1}/3.\n`, "tool");
        }
      }
      if (!screen) write("\n");
    }, "Working");
  }

  function showTodos(items: TaskPlan["items"], reminder = false) {
    const done = items.filter(item => item.done).length;
    write(items.length ? `${reminder ? "Todo reminder" : "Todo"} · ${done}/${items.length} done\n` +
      items.map(item => `  ${item.done ? "✓" : "○"} ${printable(item.task)}`).join("\n") + "\n" : "No checklist for the latest task.\n");
  }

  const turnSink: TurnSink = {
    text: delta => write(printable(delta), "reply"),
    usage(next) { meter = next; if (screen) refresh(); },
    tool(result) {
      if (!screen) write("\n");
      if (result.refusal) report(result.refusal, result.name === "rules");
      else if (result.todos) {
        const reminder = result.name === "todo_reminder";
        if (!screen) showTodos(result.todos, reminder);
        else {
          if (reminder) write("Todo reminder: review the open items before finishing.\n", "tool");
          refresh();
        }
      } else if (result.sources) {
        for (const { source } of result.sources)
          fileLabel("Loaded", source, result.path ? ` for ${result.path}.` : " for this workspace.");
      } else if (result.status !== undefined) {
        const name = result.check && result.check !== "default" ? `Check ${result.check}` : "Check";
        const { elapsedMs, firstError, stream } = result.checkResult ?? { elapsedMs: 0, stream: "stdout" as const };
        if (result.log) recentLog = { id: result.log.id, stream };
        write(`${name} ${result.status === 0 ? "passed" : `exited ${result.status}`}. · ${elapsedMs} ms\n${
          firstError ? `${printable(firstError)}\n` : ""}${result.log ? `/log to open · ${result.log.bytes} bytes\n` : ""}`, "check");
      } else if (result.path && result.change) showUpdate(result.name === "create_file" ? "Created" : "Edited", result.path, result.change);
      else if (result.path) fileLabel(result.name === "search_files" ? "Searched" : result.name === "list_files" ? "Listed" : "Read", result.path);
    },
  };

  function handleLine(line: string) {
    if (command || isClosed) return;
    const trimmed = line.trim();
    if (!draft && !trimmed) return refresh();
    const signingIn = !draft && trimmed === "/auth";
    if (!signingIn && notice) {
      notice = undefined;
      if (screen) refresh();
    }
    if (screen && !signingIn) {
      screen.scroll(0);
      write(line + "\n", "prompt");
    }
    try {
      if (draft) {
        if (line === "/cancel") {
          draft = undefined;
          write("Draft discarded.\n");
        } else if (line === "/save") {
          const { plan, lines } = draft;
          draft = undefined;
          showUpdate(plan.snapshot === null ? "Created" : "Edited", plan.path, session.mutate("save", plan.path, () => files.apply(plan, lines)));
        } else {
          const text = line === "//save" || line === "//cancel" ? line.slice(1) : line;
          const bytes = Buffer.byteLength(text) + 1;
          if (draft.bytes + bytes > 1024 * 1024)
            throw new Refusal("draft-too-large", "Draft would exceed 1 MiB; line was not added", "Save the current draft or cancel and replace a smaller range.");
          draft.lines.push(...text.split("\n"));
        }
        return;
      }
      if (line.includes("\n")) { submitTask(line); return; }
      const [verb = ""] = trimmed.split(/\s+/, 1);
      const arg = trimmed.slice(verb.length).trimStart();
      switch (verb) {
        case "": break;
        case "/quit": stopInput(); break;
        case "/help": write(`${help}\n`); break;
        case "/apply": case "/discard": {
          if (arg) throw new Refusal("review-command-syntax", `${verb} takes no arguments`, `Use ${verb} on its own.`);
          const edits = proposal;
          if (!edits) { write("No pending proposal.\n", "tool"); break; }
          proposal = undefined;
          if (verb === "/discard") { write("Proposal discarded.\n", "tool"); break; }
          start(async signal => {
            for (const { plan, lines } of edits) files.preflight(plan, lines);
            for (const [index, { plan, lines }] of edits.entries()) {
              if (index) await new Promise<void>(resolve => setImmediate(resolve));
              if (signal.aborted)
                throw new Refusal("apply-cancelled", "Proposal application cancelled", "Files already saved were not rolled back.");
              showUpdate("Edited", plan.path, session.mutate("save", plan.path, () => files.apply(plan, lines)));
            }
          });
          break;
        }
        case "/job":
          if (!arg) throw new Refusal("job-syntax", "/job needs a task", "Use /job TASK.");
          submitTask(arg, true);
          break;
        case "/todo":
          if (arg) throw new Refusal("todo-command-syntax", "/todo takes no arguments", "Use /todo on its own.");
          showTodos(latestPlan.items);
          break;
        case "/status":
          if (screen) write(`${statusLines(undefined, access, stdout.columns, false, meter, model).join("\n")}\n`);
          else showStatus("Ready");
          break;
        case "/session":
          write(`Session ${journal.id}\nResume with --resume ${journal.id} and the same launch grant.\n`, "tool");
          break;
        case "/grant": {
          if (arg) {
            if (!changeAccess) throw new Refusal("grant-fixed", "This session has a fixed grant", "Start a new session with the access you need.");
            const choice = grantChoice(arg, paths);
            if ((choice.mode === "workspace-write") === writable &&
              JSON.stringify(choice.mode === "workspace-write" ? choice.paths : undefined) === JSON.stringify(paths)) {
              write("Workspace access is unchanged.\n", "tool");
              break;
            }
            nextAccess = changeAccess(choice);
            stopInput();
            break;
          }
          const details = [`Workspace access · ${access}`, `Workspace · ${printable(workspace)}`];
          if (paths) for (const path of paths)
            details.push(`Write scope · ${printable(path)} (${path.endsWith("/") ? "subtree" : "file"})`);
          details.push(`Authorised checks · ${checks.size ? [...checks.keys()].join(", ") : "none"}`);
          if (checks.size) {
            for (const path of checkPaths ?? []) details.push(`Check evidence scope · ${JSON.stringify(path)}`);
            if (!checkPaths) details.push("Check evidence scope · workspace");
          }
          if (changeAccess) details.push("Change access · /grant PATH, /grant add PATH, /grant write, /grant read-only");
          write(`${details.join("\n")}\n`, "grant");
          break;
        }
        case "/rules": {
          if (/[\\\x00-\x1f\x7f]/.test(arg))
            throw new Refusal("rule-path", "Invalid rule target", "Use /rules with a workspace-relative file path, or omit it for root rules.");
          const rules = files.rulesFor(arg || undefined, new Set());
          write(`Ponytail · ${journal.ponytail ?? "full"} (bundled)\n`, "tool");
          for (const rule of rules) {
            const root = rule.scope === ".";
            write(`${printable(rule.source)} · ${root ? "workspace" : printable(rule.scope)} scope\n`, "tool");
            write(`  Applies because ${root ? "it is the workspace root rule" : "the target is below this directory"}.\n`, "tool");
          }
          if (!rules.length) write("No project rules for this scope.\n", "tool");
          break;
        }
        case "/skills":
          if (arg) {
            const body = loadProjectSkill(files, arg);
            if (!body) throw new Refusal("skill-not-found", "No portable project skill has that name", "Use /skills to list available skills.");
            write(`${printable(body)}\n`);
          } else {
            const skills = listProjectSkills(files);
            write(skills.length ? skills.map(skill => `${skill.name} · ${printable(skill.description)}`).join("\n") + "\n" : "No portable project skills. Ponytail is built in.\n", "tool");
          }
          break;
        case "/ponytail":
          if (arg) {
            if (arg !== "lite" && arg !== "full" && arg !== "ultra")
              throw new Refusal("ponytail-level", "Choose lite, full or ultra", "Use /ponytail lite, /ponytail full or /ponytail ultra.");
            session.record({ type: "ponytail", level: arg });
          }
          write(`Ponytail · ${journal.ponytail ?? "full"}\n`, "tool");
          break;
        case "/ls": {
          const { entries, truncated } = files.list(arg || ".");
          for (const { path, kind } of entries) write(`${printable(path)}${kind === "directory" ? "/" : ""}\n`, "tool");
          if (truncated) write("Listing shortened. Open a subdirectory to see more.\n", "tool");
          if (!entries.length) write("No visible files here.\n", "tool");
          break;
        }
        case "/search": {
          const { matches, truncated } = files.search(arg);
          for (const page of matches) display(page);
          if (!matches.length) write("No matching lines.\n", "tool");
          if (truncated) write("Search shortened. Use more specific text.\n", "tool");
          break;
        }
        case "/log": {
          const fields = /^([a-f0-9-]+)\s+(stdout|stderr)\s+([1-9]\d*)\s+([1-9]\d*)$/.exec(arg);
          if (!fields && (arg || !recentLog))
            throw new Refusal("log-range", "No matching check log or line range", "Use /log after a check or /log ID stdout FIRST LAST.");
          let stream = fields ? (fields[2] === "stdout" ? "stdout" : "stderr") : recentLog!.stream ?? "stderr";
          const id = fields?.[1] ?? recentLog!.id;
          let page = logs.read(id, stream, fields ? Number(fields[3]) : 1, fields ? Number(fields[4]) : 20);
          if (!fields && !recentLog!.stream && page.total === 1 && page.lines[0] === "") {
            stream = "stdout";
            page = logs.read(id, stream, 1, 20);
          }
          const { first, lines, total } = page;
          write(`${stream} · ${total} lines\n${lines.map((line, i) => `${first + i}: ${printable(line)}`).join("\n")}\n`, "tool");
          if (first + lines.length <= total)
            write(`/log ${id} ${stream} ${first + lines.length} ${Math.min(total, first + lines.length + 19)} for more.\n`, "tool");
          break;
        }
        case "/auth":
          if (arg) throw new Refusal("auth-syntax", "/auth takes no arguments", "Type /auth and finish signing in through ChatGPT.");
          start(authenticate, "Signing in");
          break;
        case "/read": {
          const range = /^(.*):([1-9]\d*)(?:-([1-9]\d*))?$/.exec(arg);
          const path = range?.[1] ?? arg;
          display(files.read(path, range ? Number(range[2]) : undefined, range?.[3] ? Number(range[3]) : undefined));
          break;
        }
        case "/edit": case "/new": {
          if (!writable) throw new Refusal("read-only", "Read-only workspace", "Use /grant PATH to allow the edit.");
          if (!arg) throw new Error(`${verb} requires a workspace-relative path`);
          if (verb === "/edit") beginEdit(arg);
          else {
            draft = { plan: files.create(arg), lines: [], bytes: 0 };
            write(`Creating ${printable(arg)}. ${draftKeys}\n`);
          }
          break;
        }
        case "/run":
          if (!arg) throw new Refusal("invalid-command", "/run needs a command", "Use /run COMMAND.");
          start(signal => run(arg, signal));
          break;
        default:
          if (verb.startsWith("/")) throw new Refusal("unknown-command", `Unknown command ${verb}`, "Type /help for available commands.");
          submitTask(line);
      }
    } catch (e) {
      report(Refusal.from(e, "input-refused", "Use /help to check the command and its arguments."));
    } finally {
      refresh();
    }
  }
  rl?.on("line", handleLine);
  rl?.on("SIGINT", interrupt);
  rl?.once("close", closeSession);
  process.on("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  if (screen) {
    stdout.write("\x1b[?2004h\x1b[?1006h\x1b[?1002h");
    stdout.on("resize", refresh);
  }
  try {
    refresh();
    if (initial !== undefined) {
      write(printable(initial) + "\n", "prompt");
      submitTask(initial);
    }
    await closed;
    await pending;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (screen) {
      composer?.close();
      stdout.write("\x1b[?1002l\x1b[?1006l\x1b[?2004l");
      stdout.off("resize", refresh);
      screen.close();
    }
    await subscription?.close();
  }
  return nextAccess;
}

try {
  await main();
} catch (e) {
  if (e instanceof OperationFailure) {
    process.stderr.write(`Failed [${e.code}]: ${printable(e.message)}\nNext: ${printable(e.next)}\n`);
  } else {
    const refusal = Refusal.from(e, "launch-refused", "Check --help and the workspace path.");
    process.stderr.write(`Refused [${refusal.code}]: ${printable(refusal.message)}\nNext: ${printable(refusal.next)}\n`);
  }
  process.exitCode = 2;
}
