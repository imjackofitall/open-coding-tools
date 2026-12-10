import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { MAX_SCREEN_BYTES, readTerminalScreen, withChip, type ChipSlot } from "../packages/design/kit/terminal-screen.ts";
import { contentScenes } from "./native/tests/screen-content.ts";
import { exampleMeter, stateScenes } from "./native/tests/screen-states.ts";
import { checkToolRows, screenSizes, standardPaneRows } from "./native/tests/screen-consistency.ts";
import { screenStatus } from "./native/tests/screen-status.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const specification = join(here, "../specifications/chipolata");
const prototypes = join(specification, "prototypes");
const provider = join(here, "native/tests/screen_provider.mjs");
const sizes = { wide: 100, narrow: 56 } as const;
const current = ["launch", "working", "refusal"] as const;
const utf8 = new TextDecoder("utf-8", { fatal: true });
export const replyScenes = ["opening", "replies", "markdown", "reply-streaming"] as const;
type ReplyScene = typeof replyScenes[number];

type JournalRecord =
  | { type: "prompt" | "text"; text: string }
  | { type: "tool"; name: string }
  | { type: "usage"; totalTokens: number; contextTokens: number; contextWindow: number; apiPriceMicrousd: number };

export function replyFixture(scenario: ReplyScene) {
  if (scenario === "opening") return {
    prompt: "Propose clearer refusal wording for the work guide.",
    reply: readFileSync(join(prototypes, "opening-reply.txt"), "utf8"),
    meter: exampleMeter, streaming: false,
    review: {
      path: "docs/chipolata/work.md",
      diff: "-Could not finish\n+One checklist item is still open\n",
    },
  };
  const file = scenario === "markdown" ? "replies.txt" : "replies.jsonl";
  const source = readFileSync(join(prototypes, file), "utf8");
  if (scenario === "markdown") return { prompt: "", reply: source, meter: exampleMeter, streaming: false };
  const records = source.trimEnd().split("\n").map((line): JournalRecord => JSON.parse(line));
  const prompt = records.find((record) => record.type === "prompt")?.text;
  const reply = records.find((record) => record.type === "text")?.text;
  const usage = records.find((record) => record.type === "usage");
  if (!prompt || !reply || !usage) throw new Error(`${file}: expected a prompt, reply and usage record`);
  if (records.some((record) => record.type === "tool")) throw new Error(`${file}: the excerpt must not omit tool activity`);
  if (scenario === "reply-streaming") return { prompt, reply: reply.split(" ").slice(0, 5).join(" "), meter: exampleMeter, streaming: true };
  return {
    prompt, reply, streaming: false,
    meter: {
      total_tokens: usage.totalTokens, context_tokens: usage.contextTokens,
      model_context_window: usage.contextWindow, api_price_microusd: usage.apiPriceMicrousd,
    },
  };
}
const taskPrompt = "Checklist demo: plan a tea break.";
const progress = "On the scent...";
const tasks = "Tasks · 1/2 done";
const evidence = {
  launch: ["ChatGPT: sign-in saved", "Ready · Read-only"],
  anchors: ["Chat anchor 40"],
  working: ["Tea is picked. Next, choose a time.", tasks],
  refusal: ["◆ Refusal", "The break still needs a time.", tasks],
};
type Block = {
  kind: string;
  text: string;
  file: null | { action: string; path: string; tail: string; delta: null | { added: number; removed: number } };
};
type CatalogueScene = {
  name: string;
  rows?: number;
  blocks: readonly Block[];
  markers: readonly string[];
  state?: {
    activity?: string;
    sign_in?: string;
    notice?: { tone: string } | null;
    todos?: readonly { task: string; done: boolean }[];
    queue?: { text: string; error: string | null };
    progress?: string;
    meter?: unknown;
  };
  config?: { access?: string; card?: unknown; kitchen?: unknown; path?: string };
};
const catalogue: readonly CatalogueScene[] = [...contentScenes, ...stateScenes];
type Scenario = keyof typeof evidence | ReplyScene | CatalogueScene;

function isReply(scenario: Scenario): scenario is ReplyScene {
  return replyScenes.some((name) => name === scenario);
}

function options() {
  const [mode, ...args] = process.argv.slice(2);
  if ((mode === "coverage" || mode === "consistency") && args.length === 0) return { mode } as const;
  if (mode !== "capture" && mode !== "check" && mode !== "lock") {
    throw new Error("Usage: node chipolata/capture-screen.ts coverage|consistency | capture|check|lock [--scene NAME] [--binary PATH] [--output DIR]");
  }
  let binary = join(here, "native/target/debug/chipolata");
  let output: string | undefined;
  let scene: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}`);
    if (key === "--binary") binary = resolve(value);
    else if (key === "--output" && mode === "capture") output = resolve(value);
    else if (key === "--scene") scene = value;
    else throw new Error(`Unexpected option: ${key}`);
  }
  const proposals = [...replyScenes, "refusal" as const];
  const available: readonly Scenario[] = mode === "lock" ? proposals : [...current, ...catalogue, ...(mode === "check" ? ["anchors" as const] : [])];
  const selected = available.find((entry) => (typeof entry === "string" ? entry : entry.name) === scene);
  const allFigures = mode === "lock" && scene === "all";
  if (scene && !selected && !allFigures && !(mode === "capture" && scene === "catalogue")) {
    throw new Error(`Unknown ${mode} scene: ${scene}`);
  }
  const scenarios = allFigures ? ["launch", "working", ...catalogue, ...proposals] as const
    : selected ? [selected] : scene === "catalogue" ? catalogue : mode === "lock" ? proposals : current;
  return { mode, binary, output: output ?? join(here, "../.scratch/chipolata-captures"), scenarios } as const;
}

function run(tool: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const result = spawnSync(tool, args, { cwd, env, timeout: 5000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${tool} ${args[0]}: ${result.stderr.toString().trim() || result.signal || result.status}`);
  return result.stdout;
}

function quoted(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

async function until<T>(description: string, sample: () => T | false | undefined, detail?: () => string): Promise<T> {
  const deadline = performance.now() + 5000;
  for (;;) {
    const value = sample();
    if (value) return value;
    if (performance.now() >= deadline) throw new Error(`${description} did not appear${detail ? `:\n${detail().trimEnd()}` : ""}`);
    await setTimeout(25);
  }
}

function kittyPlacement(output: string, direct: boolean): ChipSlot | undefined {
  const packet = direct ? /\x1b\[(\d+);(\d+)H\x1b_G(a=[Tp],[^;\x1b]+);[^\x1b]*\x1b\\/g
    // tmux doubles the escape bytes inside its DCS wrapper.
    : /\x1bPtmux;\x1b\x1b\[(\d+);(\d+)H\x1b\x1b_G(a=[Tp],[^;\x1b]+);[^\x1b]*\x1b\x1b\\\x1b\\/g;
  let last: RegExpMatchArray | undefined;
  for (const match of output.matchAll(packet)) last = match;
  if (!last) return;
  const [, row, column, parameters] = last;
  const image = parameters.match(/,i=(\d+)(?:,|$)/)?.[1];
  const cols = parameters.match(/,c=(\d+)(?:,|$)/)?.[1];
  const rows = parameters.match(/,r=(\d+)(?:,|$)/)?.[1];
  if (!image || !cols || !rows) throw new Error("Kitty placement is missing its image ID or cell dimensions");
  // Chip's Kitty IDs start at 0x43484900. The eight walking poses follow the sitting pose.
  const pose = Number(image) - 0x43484900;
  return { state: pose >= 1 && pose <= 8 ? "working" : "idle",
    row: Number(row), column: Number(column), cols: Number(cols), rows: Number(rows) };
}

function replayView(blocks: readonly Block[], state?: CatalogueScene["state"], config?: CatalogueScene["config"]) {
  return {
    config: { path: "~/demo", access: "Read-only", saved_sign_in: true, card: null, kitchen: null, ...config },
    state: {
      activity: "Ready", model: "gpt-6.2-sol", sign_in: "signed in", notice: null,
      meter: null, todos: [], progress: null, queue: null, ...state,
    },
    blocks,
    dimensions: [0, 0],
  };
}

function repliesView({ prompt, reply, meter, streaming, review }: ReturnType<typeof replyFixture>) {
  const block = (kind: string, text: string): Block => ({ kind, text, file: null });
  const activity: Block[] = review ? [
    { ...block("Tool", ""), file: { action: "Read", path: review.path, tail: "", delta: null } },
    { ...block("Update", ""), file: { action: "Proposed", path: review.path, tail: "", delta: { added: 1, removed: 1 } } },
    block("Diff", review.diff),
  ] : [];
  return replayView(
    [...(prompt ? [block("Prompt", prompt)] : []), ...activity, block("Chef", reply)],
    {
      activity: streaming ? "Working" : "Ready",
      progress: streaming ? progress : null,
      meter,
    },
    { access: "Executive chef", kitchen: { name: "Demo", switch: "on", working: review ? 2 : 0, parked: 0 } },
  );
}

function checkCoverage() {
  const native = readFileSync(join(here, "native/src/ui.rs"), "utf8");
  const display = readFileSync(join(specification, "display.md"), "utf8");
  const locks = readFileSync(join(here, "native/tests/screen_capture.rs"), "utf8");
  const sources = new Map<string, number>();
  for (const { source } of screenSizes(display)) sources.set(source, (sources.get(source) ?? 0) + 1);
  const figures = [
    ...["launch", "working", ...catalogue.map(({ name }) => name)].map((name) =>
      [name, name, `${name.replaceAll("-", "_")}_matches_tmux_capture`, "check"] as const),
    ["opening", "opening", "opening_exchange_matches_approved_prototype", "lock"],
    ["replies", "replies", "her_replies_matches_approved_prototype", "lock"],
    ["markdown", "markdown", "every_markdown_form_matches_approved_prototype", "lock"],
    ["reply-streaming", "reply-streaming", "streaming_bubble_matches_approved_prototype", "lock"],
    ["refusal-card", "refusal", "refusal_card_matches_approved_prototype", "lock"],
  ] as const;
  const missing: string[] = [];
  for (const [name, scene, test, mode] of figures) {
    for (const size of Object.keys(sizes)) {
      const source = `prototypes/${name}-${size}.ansi`;
      if (sources.get(source) !== 1) missing.push(`display.md must show ${source} exactly once`);
    }
    if (!display.includes(`test: ${test} }`) ||
        !locks.includes(`fn ${test}() {\n    capture_scene(${JSON.stringify(mode)}, ${JSON.stringify(scene)});`)) {
      missing.push(`${name} has no per-figure requirement and capture test`);
    }
  }

  const messages = new Set<string>(["Refusal"]);
  const actions = new Set<string>();
  for (const { blocks } of [...catalogue, ...replyScenes.map((name) => repliesView(replyFixture(name)))]) {
    for (const block of blocks) {
      messages.add(block.kind);
      if (block.file) actions.add(block.file.action);
    }
  }
  for (const [name, covered] of [["Message", messages], ["FileAction", actions]] as const) {
    const body = native.match(new RegExp(`^pub enum ${name} \\{([\\s\\S]*?)^\\}`, "m"))?.[1];
    const variants = body?.replace(/\/\/[^\n]*/g, "").split(",").map((part) => part.trim()).filter(Boolean);
    if (!variants?.length || variants.some((variant) => !/^[A-Z]\w*$/.test(variant))) {
      throw new Error(`Cannot read unit variants from native/src/ui.rs: ${name}`);
    }
    const declared = new Set(variants);
    for (const variant of declared) {
      if (!covered.has(variant)) missing.push(`${name}::${variant} has no catalogue fixture block`);
    }
    for (const variant of covered) {
      if (!declared.has(variant)) missing.push(`Catalogue fixture uses unknown ${name}::${variant}`);
    }
  }
  if (missing.length) throw new Error(missing.join("\n"));
}

export async function captureScreens(
  binary: string, scenarios: readonly Scenario[],
  save: (name: string, width: number, height: number, source: string) => void,
  figureSize?: (name: string) => { cols: number; rows: number } | undefined,
): Promise<void> {
  const root = realpathSync(mkdtempSync("/tmp/chip-screen-"));
  const home = join(root, "home");
  const workspace = join(home, "demo");
  const profile = join(home, ".chipolata-codex");
  const libexec = join(root, "libexec");
  const stagedBinary = join(root, "bin/chipolata");
  const env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: root, TERM: "xterm-256color", LC_ALL: "en_US.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  };
  try {
    mkdirSync(workspace, { recursive: true });
    if (scenarios.some((scenario) => typeof scenario === "string" && !isReply(scenario))) {
      mkdirSync(profile, { mode: 0o700 });
      mkdirSync(libexec);
      writeFileSync(join(profile, "auth.json"), "{}\n", { mode: 0o600 });
      writeFileSync(join(libexec, "codex-code-mode-host"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    }
    mkdirSync(join(root, "bin"));
    copyFileSync(binary, stagedBinary);

    for (const scenario of scenarios) {
      const name = typeof scenario === "string" ? scenario : scenario.name;
      const fixture = typeof scenario !== "string" ? replayView(scenario.blocks, scenario.state, scenario.config)
        : isReply(scenario) ? repliesView(replyFixture(scenario)) : null;
      const direct = scenario === "launch";
      const launch = fixture
        ? [stagedBinary, "--managed-idle"]
        // The native welcome art is only drawn for a direct Ghostty host.
        : [...(direct ? ["/usr/bin/env", "-u", "TMUX", "-u", "TMUX_PANE", "TERM=xterm-ghostty"] : []),
          stagedBinary, "--workspace", workspace];
      const saved = fixture ? JSON.stringify(fixture, null, 2) : null;
      const markers = typeof scenario !== "string" ? scenario.markers
        : scenario === "opening" ? ["Chiperus", "+One checklist item is still open", "Choose a time", "Open"]
        : scenario === "replies" ? ["Chiperus", "You", "Hi, chef. What can I help with?"]
        : scenario === "markdown" ? ["Chiperus", "printf", "0ecaa744e"]
        : scenario === "reply-streaming" ? ["Chiperus", "You", "Hi, chef. What can I"] : evidence[scenario];
      if (!fixture) {
        const exec = [process.execPath, provider, name].map(quoted).join(" ");
        writeFileSync(join(libexec, "codex"), `#!/bin/sh\nexec ${exec} "$@"\n`, { mode: 0o700 });
      }
      for (const [size, defaultWidth] of Object.entries(sizes)) {
        const capture = `${name}-${size}`;
        const design = figureSize?.(capture);
        const width = design?.cols ?? defaultWidth;
        const height = design?.rows ?? (typeof scenario !== "string" ? scenario.rows ?? standardPaneRows
          : scenario === "markdown" ? 48 : scenario === "opening" || scenario === "refusal" ? 32 : standardPaneRows);
        const wire = join(root, `${capture}.wire`);
        // The previous server may still be shutting down when the next capture starts.
        const tmuxArgs = ["-u", "-f", "/dev/null", "-S", join(root, `${capture}.sock`)];
        const tmux = (...args: string[]) => run("tmux", [...tmuxArgs, ...args], workspace, env);
        const view = () => tmux("capture-pane", "-p", "-t", "screen:0.0").toString("utf8");
        const waitForPane = (description: string, ready: (pane: string) => boolean) =>
          until(`${description} in the Chipolata pane`, () => {
            const pane = view();
            return ready(pane) && pane;
          }, view);
        const send = (text: string) => {
          tmux("send-keys", "-t", "screen:0.0", "-l", "--", text);
          tmux("send-keys", "-t", "screen:0.0", "Enter");
        };
        let closeClient: (() => Promise<void>) | undefined;
        try {
          tmux("new-session", "-d", "-s", "screen", "-x", String(width), "-y", String(height), "/bin/sleep", "30",
            ";", "set-option", "-t", "screen", "status", "off",
            ";", "set-option", "-w", "-t", "screen", "window-size", "manual",
            ";", "set-option", "-w", "-t", "screen", "remain-on-exit", "on",
            ";", "resize-window", "-t", "screen", "-x", String(width), "-y", String(height));
          const client = spawn("tmux", [...tmuxArgs, "-C", "attach", "-f", "ignore-size", "-t", "screen"], {
            cwd: workspace, env: { ...env, TERM: "xterm-ghostty" }, stdio: ["pipe", "ignore", "inherit"],
          });
          let attachError: Error | undefined;
          client.once("error", (error) => { attachError = error; });
          const { promise: closed, resolve: clientClosed } = Promise.withResolvers<void>();
          client.once("close", () => clientClosed());
          closeClient = () => {
            client.stdin.destroy();
            return closed;
          };
          await until(`${capture}: private Ghostty control client`, () => {
            if (attachError) throw attachError;
            if (client.exitCode !== null || client.signalCode !== null) throw new Error(`${capture}: Ghostty control client exited`);
            return tmux("list-clients", "-t", "screen", "-F", "#{client_pid}:#{client_termname}").toString().trim()
              === `${client.pid}:xterm-ghostty`;
          });
          writeFileSync(wire, "");
          tmux("pipe-pane", "-O", "-t", "screen:0.0", `cat > ${quoted(wire)}`,
            ";", "respawn-pane", "-k", "-t", "screen:0.0", ...launch);
          const dimensions = tmux("display-message", "-pt", "screen:0.0", "#{pane_width}x#{pane_height}").toString().trim();
          if (dimensions !== `${width}x${height}`) throw new Error(`${capture}: unexpected tmux pane size ${dimensions}`);
          if (saved !== null) {
            // The composer layout requires tty stdin even after --managed-idle has read its JSON handoff.
            send(saved);
            tmux("send-keys", "-t", "screen:0.0", "C-d");
          } else if (scenario !== "launch") {
            await waitForPane(`${capture} launch`, (pane) => pane.includes("Ready · Read-only"));
            send(taskPrompt);
          }
          const activity = fixture?.state.activity ?? (scenario === "working" || scenario === "anchors" ? "Working" : "Ready");
          const expected = activity === "NeedsYou" ? "Needs you"
            : activity === "Done" && fixture?.config.card && fixture.state.notice?.tone === "Danger" ? "Blocked" : activity;
          const proposed = screenStatus(name).label;
          const placement = () => kittyPlacement(readFileSync(wire, "utf8"), direct);
          const slot = await until(`${capture}: native status and Kitty placement`, () => {
            const chip = placement();
            if (!chip) return;
            const pane = view();
            const line = pane.split("\n")[chip.row - 1];
            if ((line?.startsWith(` ${expected}`) || line?.startsWith(` ${proposed}`)) &&
                markers.every((marker) => pane.includes(marker))) return chip;
          }, view);
          if (scenario === "anchors") {
            const keys = (...keys: string[]) => tmux("send-keys", "-t", "screen:0.0", ...keys);
            tmux("send-keys", "-t", "screen:0.0", "-l", "--", "Keep this draft");
            let cols = width;
            let rows = height;
            const paint = async (step: string, chat: (pane: string) => boolean, state: ChipSlot["state"]) => {
              const pane = await waitForPane(step, (pane) => pane.split("\n").length === rows + 1 && chat(pane));
              const lines = pane.split("\n");
              const strip = rows - 2;
              if (!lines[0].includes("Chipolata") || !lines[1].includes("~/demo") ||
                  !lines[strip - 3].includes("Keep this draft") || lines[strip - 2] !== "─".repeat(cols)) {
                throw new Error(`${capture} ${step}: header or composer moved\n${pane.trimEnd()}`);
              }
              await until(`${capture} ${step}: Chip ${state} in the strip`, () => {
                const chip = placement();
                return chip?.state === state && chip.row === strip && chip.column === cols - 15;
              }, view);
            };
            await paint("live turn", (pane) => pane.includes("Keep this draft") && pane.includes("Chat anchor 40"), "working");
            keys("PageUp");
            await paint("scrolled chat", (pane) => !pane.includes("Chat anchor 40") && pane.includes("Chat anchor"), "working");
            cols = width === sizes.wide ? sizes.narrow : sizes.wide;
            rows -= 3;
            tmux("resize-window", "-t", "screen", "-x", String(cols), "-y", String(rows));
            await paint("resized pane", (pane) => pane.includes("Chat anchor 40"), "working");
            keys("C-c");
            await paint("ended turn", (pane) => pane.includes("\n Ready"), "idle");
            continue;
          }
          const screen = utf8.decode(tmux("capture-pane", "-e", "-p", "-N", "-t", "screen:0.0"));
          if (screen.split("\n").length !== height + 1) throw new Error(`${capture}: expected ${height} captured rows`);
          save(capture, width, height, withChip(screen, slot));
          if (scenario === "working") {
            tmux("send-keys", "-t", "screen:0.0", "C-c");
            await waitForPane(`${capture} cancellation`, (pane) => pane.includes("\n Ready"));
          }
          tmux("send-keys", "-t", "screen:0.0", fixture ? "C-c" : "C-d");
        } finally {
          // The server may already have exited because its only pane closed.
          spawnSync("tmux", [...tmuxArgs, "kill-server"], { env, timeout: 5000 });
          await closeClient?.();
        }
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const parsed = options();
  if (!("binary" in parsed)) {
    return parsed.mode === "coverage" ? checkCoverage() : checkToolRows(join(specification, "display.md"));
  }
  const { mode, binary, output, scenarios } = parsed;
  if (mode === "capture") {
    mkdirSync(output, { recursive: true });
    await captureScreens(binary, scenarios, (name, _width, _height, source) => writeFileSync(join(output, `${name}.ansi`), source));
    return;
  }

  function parse(name: string, width: number, height: number, source: string | Buffer) {
    try {
      if (Buffer.byteLength(source) > MAX_SCREEN_BYTES) throw new Error(`exceeds ${MAX_SCREEN_BYTES} bytes`);
      return readTerminalScreen(typeof source === "string" ? source : utf8.decode(source), width, height);
    } catch (error) {
      throw new Error(`${name}: ${String(error)}`);
    }
  }
  const mismatches: string[] = [];
  const dimensions = new Map(screenSizes(readFileSync(join(specification, "display.md"), "utf8"))
    .map(({ source, cols, rows }) => [source, { cols, rows }]));
  const sourceFile = (name: string) => `${mode === "lock" ? name.replace(/^refusal-/, "refusal-card-") : name}.ansi`;
  await captureScreens(binary, scenarios, (name, width, height, source) => {
    const file = join(prototypes, sourceFile(name));
    const expected = parse(file, width, height, readFileSync(file));
    const actual = parse(`live ${name}`, width, height, source);
    const fields = ["state", "row", "column", "cols", "rows"] as const;
    if (fields.some((field) => expected.chip?.[field] !== actual.chip?.[field])) {
      mismatches.push(`${name}: Chip placement\n  expected ${JSON.stringify(expected.chip)}\n  actual   ${JSON.stringify(actual.chip)}`);
    }
    for (let row = 0; row < height; row++) {
      let column = 1;
      for (const [index, cell] of expected.cells[row].entries()) {
        const live = actual.cells[row][index];
        if (!live || cell.text !== live.text || cell.width !== live.width || cell.fg !== live.fg || cell.bg !== live.bg
          || cell.bold !== live.bold || cell.italic !== live.italic || cell.underline !== live.underline || cell.link !== live.link) {
          mismatches.push(`${name}: row ${row + 1}, column ${column}\n  expected ${JSON.stringify(cell)}\n  actual   ${JSON.stringify(live)}`);
          return;
        }
        column += cell.width;
      }
    }
  }, (name) => dimensions.get(`prototypes/${sourceFile(name)}`));
  if (mismatches.length) throw new Error(mismatches.join("\n"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
