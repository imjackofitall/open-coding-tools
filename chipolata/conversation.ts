import { stripVTControlCharacters } from "node:util";
import { synthwave84 } from "../packages/design/kit/terminal.ts";
import { background, badge, foreground as fg, padCells, reset, type TerminalTokens } from "./tui.ts";

type MarkdownCallbacks = Partial<Record<"text" | "heading" | "paragraph" | "strong" | "emphasis" | "codespan" | "list" | "blockquote" | "td" | "th" | "tr", (text: string) => string>> & {
  code(text: string, meta?: { language?: string }): string;
  listItem(text: string, meta: { ordered: boolean; index: number; start?: number; depth: number }): string;
  link(text: string, meta: { href: string }): string;
};
declare const Bun: {
  stringWidth(text: string): number;
  wrapAnsi(text: string, columns: number, options: { hard: boolean; trim: boolean }): string;
  markdown: { render(text: string, callbacks: MarkdownCallbacks, options: { noHtmlBlocks: boolean; noHtmlSpans: boolean }): string };
};

export type Message = "prompt" | "reply" | "tool" | "update" | "diff" | "rule" | "ponytail" | "lint" | "check" | "refusal" | "grant" | "changes" | "output";
export type FileUpdateAction = "Created" | "Edited";
export type LineDelta = Readonly<{ added: number; removed: number }>;
export type FileCall = { action: "Read" | "Searched" | "Listed" | "Loaded" | FileUpdateAction; path: string; tail: string; delta?: LineDelta };
type Block = { kind: Message; text: string; first: number; file?: FileCall };
const titles = { prompt: "You", reply: "Chipolata", tool: "", update: "", diff: "", rule: "◆ Rule guard", ponytail: "◆ Ponytail · Full",
  lint: "◆ TypeScript", check: "◆ Verification", refusal: "◆ Refusal", grant: "◇ Workspace grant", changes: "", output: "" };
const clean = (text: string) => stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").replaceAll("\t", "    ");
const synth = synthwave84;
const codeInk = fg(synth.text);
const codePaper = background(synth.paper);
const token = (text: string, colour: string) => `${fg(colour)}${text}${codeInk}`;

function wrapPaint(text: string, columns: number) {
  const rows = Bun.wrapAnsi(text, columns, { hard: true, trim: false }).split("\n");
  if (rows.length === 1 || !text.includes("\x1b[")) return rows;
  // Each transcript row is painted independently. Bun wraps the text but does not reopen RGB colours.
  let ink = "", paper = "";
  for (let row = 0; row < rows.length; row++) {
    const line = rows[row]!;
    if (line) rows[row] = ink + paper + line;
    for (const [, params] of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
      const codes = params!.split(";");
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        if (code === "" || code === "0") ink = paper = "";
        else if (code === "39") ink = "";
        else if (code === "49") paper = "";
        else if ((code === "38" || code === "48") && codes[i + 1] === "2" && i + 4 < codes.length) {
          const colour = `\x1b[${codes.slice(i, i + 5).join(";")}m`;
          if (code === "38") ink = colour;
          else paper = colour;
          i += 4;
        }
      }
    }
  }
  return rows;
}

function diffLine(line: string) {
  const colour = /^\+(?!\+\+ )/.test(line) ? synth.add : /^-(?!-- )/.test(line) ? synth.remove : undefined;
  return colour ? `${fg(colour)}${line}${reset}` : line;
}

const pythonTokens = new RegExp([
  String.raw`((?:\b(?:[bB][rR]|[rR][bBfF]|[fF][rR]|[bBfFrRuU]))?(?:"""(?:\\[\s\S]|"(?!"")|[^"\\])*(?:"""|$)|'''(?:\\[\s\S]|'(?!'')|[^'\\])*(?:'''|$)|"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'))`,
  String.raw`(#[^\n]*)`,
  String.raw`\b(def|class)([ \t]+)([\p{ID_Start}_][\p{ID_Continue}]*)`,
  String.raw`(\b(?:True|False|None)\b|(?<![\w.])(?:0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?[jJ]?)(?!\w))`,
  String.raw`@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*`,
  String.raw`\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b`,
].join("|"), "gu");

function python(source: string) {
  return source.replace(pythonTokens, (part, string, comment, declaration, gap, name, literal) => {
    if (declaration) return token(declaration, synth.keyword) + gap + token(name, synth.tag);
    // Each displayed code row resets the foreground, including rows inside a docstring.
    if (string) return token(string.replaceAll("\n", `\n${fg(synth.string)}`), synth.string);
    return token(part, comment ? synth.comment : literal ? synth.pink : part.startsWith("@") ? synth.bracket : synth.keyword);
  });
}

function shell(source: string) {
  // shortcut: lexical highlighting only; use a shell parser if heredocs or nested expansions need highlighting.
  return source.replace(/\\[\s\S]|("(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$))|((?<![^\s;|&()<>])#[^\n]*)|(\$(?:\{[^}\n]+\}|[a-zA-Z_]\w*|[\d@*#?$!_-]))|(?<![^\s;|&()<>])(?:if|then|elif|else|fi|for|in|do|done|while|until|case|esac|select|function|time|coproc|!)(?![^\s;|&()<>])/g,
    (part, string, comment, variable) => part.startsWith("\\") ? part :
      token(string ? part.replaceAll("\n", "\n" + fg(synth.string)) : part,
        string ? synth.string : comment ? synth.comment : variable ? synth.pink : synth.keyword));
}

function syntax(line: string, language: string) {
  if (/^(?:html|xml|svg)$/i.test(language)) {
    return line.replace(/<[/!]?[a-z](?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, tag =>
      tag.replace(/(<[/!]?)([\w:-]+)|"[^"]*"|'[^']*'|[\w:-]+(?=\s*=)|\/?>/g,
        (part, open?: string, name = "") => open ? token(open, synth.bracket) + token(name, synth.tag) :
          token(part, /^["']/.test(part) ? synth.string : part.endsWith(">") ? synth.bracket : synth.keyword)));
  }
  if (/^(?:js|jsx|ts|tsx|javascript|typescript|json|css)$/i.test(language)) {
    return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|function|return|import|export|from|await|async|if|else|type|interface|class|new)\b|\b(?:\d+(?:\.\d+)?|true|false|null)\b/g,
      part => token(part, /^["'`]/.test(part) ? synth.string : /^(?:\d|true$|false$|null$)/.test(part) ? synth.pink : synth.keyword));
  }
  return line;
}

export function conversation(tokens: TerminalTokens) {
  const blocks: Block[] = [];
  const rows: string[] = [];
  let rendered = 0, width = 0, size = 0, omitted = false;
  const quiet = fg(tokens.quiet), strong = fg(tokens.text);
  const shadow = fg(tokens.shadow);
  const cardPaper = background(tokens.surface);
  const editRail = ` ${cardPaper}${fg(tokens.edge)}▏${reset}${cardPaper} `;
  const verification = { passed: tokens.success, failed: tokens.danger, "not run": tokens.quiet };
  const deltaCounts = (added: number | string, removed: number | string) =>
    `[${fg(synth.add)}+${added}${quiet}/${fg(synth.remove)}−${removed}${quiet}]`;
  const markdown = {
    text: clean,
    heading: (text: string) => `\x1b[1m${strong}${text}${reset}\n\n`,
    paragraph: (text: string) => text.replace(/(^|\n)(Verification: )(passed|failed|not run)(\.?)(?=\n|$)/g,
      (_match, start: string, label: string, outcome: keyof typeof verification, punctuation: string) =>
        `${start}${strong}\x1b[1m${label}${fg(verification[outcome])}${outcome}${punctuation}${reset}`) + "\n\n",
    strong: (text: string) => `\x1b[1m${text}\x1b[22m`,
    emphasis: (text: string) => `\x1b[3m${text}\x1b[23m`,
    codespan: (text: string) => `${fg(synth.pink)}${clean(text)}\x1b[39m`,
    code: (text: string, meta?: { language?: string }) => {
      const lang = clean(meta?.language ?? "").trim().split(/\s+/, 1)[0] ?? "";
      const isPython = /^(?:python3?|py)$/i.test(lang);
      const source = clean(text).replace(/\n$/, "");
      const isShell = /^(?:bash|sh|shell)$/i.test(lang);
      const lines = (isPython ? python(source) : isShell ? shell(source) : source).split("\n");
      return `${fg(synth.pink)}┌─${lang ? ` ${lang}` : ""}${reset}\n${lines.map(line =>
        `${fg(synth.pink)}│${reset}${codePaper}${codeInk} ${isPython || isShell ? line : lang === "diff" ? diffLine(line) : syntax(line, lang)}${reset}`).join("\n")}\n\n`;
    },
    listItem: (text: string, meta: { ordered: boolean; index: number; start?: number; depth: number }) =>
      `${"  ".repeat(meta.depth)}${meta.ordered ? `${(meta.start ?? 1) + meta.index}.` : "•"} ${text.trimEnd()}\n`,
    list: (text: string) => `${text}\n`,
    blockquote: (text: string) => `${quiet}${text.trimEnd().split("\n").map(line => `│ ${line}`).join("\n")}${reset}\n\n`,
    td: (text: string) => `${text}  │  `,
    th: (text: string) => `\x1b[1m${text}\x1b[22m  │  `,
    tr: (text: string) => `${text}\n`,
    link: (text: string, { href }: { href: string }) => `${fg(tokens.link)}${text === href ? text : `${text} (${clean(href)})`}${reset}`,
  };

  function bubble(rows: string[], width: number, kind: "prompt" | "rule" | "ponytail" | "lint" | "check" | "refusal",
    text: string, queued?: { label: string; maxRows: number; tone: "action" | "danger" }) {
    const prompt = kind === "prompt";
    const title = queued ? queued.label.slice(0, width - 6) : titles[kind];
    const tint = queued ? tokens[queued.tone] : prompt ? tokens.chat : tokens.danger;
    const fill = prompt && !queued ? fg(tokens.onAccent) + background(tokens.chat) : strong + background(queued ? tokens.surface : tokens.raised);
    const columns = kind === "refusal" ? width - 5 : Math.max(3, Math.floor(width * 0.72) - 2);
    let body = clean(text).replace(/\n+$/, "");
    const label = (value: string, accent: string) => badge(value, tokens.onAccent, accent) + fill;
    if (kind === "refusal") {
      body = body.replace(/^[^\n]+/, reason => fg(tokens.danger) + reason + strong)
        .replace(/^\d+:[A-F0-9]{4}(?= |$)/gm, anchor => quiet + anchor + strong)
        .replace(/^Next:[^\n]*/gm, next => fg(tokens.action) + next + strong);
    } else if (kind === "rule" || kind === "ponytail") {
      body = body.replace(/^(↻ Retrying once|Retry stopped\.)/m, next =>
        label(next, next.startsWith("↻") ? tokens.action : tokens.danger));
    }
    const lines = wrapPaint(body, columns);
    if (queued) {
      if (queued.maxRows < 3) {
        const label = title.slice(0, Math.min(15, width - 10));
        const preview = wrapPaint(body.replaceAll("\n", " "), width - Bun.stringWidth(label) - 5)[0] ?? "";
        rows.push(` ${fill} ${preview} ${reset}${fg(tint)} ${label}${reset}`);
        return;
      }
      const limit = queued.maxRows - 2;
      if (lines.length > limit) {
        lines.length = limit;
        lines[limit - 1] = wrapPaint(lines[limit - 1]!, columns - 1)[0] + "…";
      }
    }
    const inner = lines.reduce((max, line) => Math.max(max, Bun.stringWidth(line)), Bun.stringWidth(title));
    const left = " ".repeat(prompt ? width - inner - 5 : 1);
    rows.push(`${left} ${fg(tint)}\x1b[1m${title}${reset}`);
    const offset = kind === "refusal" ? fg(tokens.danger) : shadow;
    for (const [i, line] of lines.entries()) {
      rows.push(`${left}${fill}${!prompt && i === 0 ? "\x1b[1m" : ""} ${padCells(line, inner)} ${reset}${offset}▌${reset}`);
    }
    rows.push(`${left} ${offset}${"▀".repeat(inner + 2)}${reset}`);
  }

  function fileLabel({ action, path, tail, delta }: FileCall, kind: Message) {
    const tint = kind === "update" ? tokens.success : action === "Read" ? tokens.read : tokens.quiet;
    const plainPath = clean(path);
    const split = plainPath.lastIndexOf("/", plainPath.endsWith("/") ? plainPath.length - 2 : undefined) + 1;
    const label = kind === "update" ? badge(` ${action} `, tokens.onAccent, tint) : `\x1b[1m${fg(tint)} ${action} ${reset}`;
    const numbers = delta ? ` ${deltaCounts(delta.added, delta.removed)}` : "";
    return `${label}${quiet}${plainPath.slice(0, split)}${fg(kind === "update" || action === "Read" ? tint : tokens.text)}\x1b[1m${plainPath.slice(split)}\x1b[22m${quiet}${clean(tail)}${numbers}${reset}`;
  }

  function layout(columns: number) {
    if (columns !== width) {
      width = columns;
      rendered = 0;
      rows.length = 0;
    }
    if (!rendered && omitted) rows[0] = ` ${quiet}[Earlier output omitted]${reset}`;
    for (; rendered < blocks.length; rendered++) {
      const block = blocks[rendered]!;
      block.first = rows.length;
      const { kind, text, file } = block;
      if (!file && kind !== "diff" && blocks[rendered - 1]?.file) rows.push("");
      const notice = kind === "rule" || kind === "ponytail" || kind === "lint" || kind === "check" || kind === "refusal";
      if ((kind === "prompt" && width >= 8) || (notice && width >= 20)) {
        bubble(rows, width, kind, text);
      } else {
        const tint = kind === "check" ? /^[^\n]* passed\./.test(text) ? tokens.success : tokens.danger : notice ? tokens.danger : tokens.text;
        if (titles[kind]) rows.push(` ${fg(tint)}\x1b[1m${titles[kind]}${reset}`);
        let body = file ? fileLabel(file, kind) :
          kind === "reply" ? Bun.markdown.render(text, markdown, { noHtmlBlocks: true, noHtmlSpans: true }) : clean(text);
        if (kind === "tool" && !file) body = `${quiet}· ${body}${reset}`;
        if (kind === "diff") body = body.split("\n").map(diffLine).join("\n");
        if (kind === "refusal") body = `${fg(tokens.danger)}${body}${reset}`;
        if (kind === "grant") body = `${strong}${body.replace(/^[^\n]+? · /gm, label => `${quiet}${label}${strong}`)}`;
        if (kind === "changes") {
          body = strong + body.replace(/^Changes ·/, `${fg(tokens.action)}\x1b[1mChanges${reset}${quiet} ·`)
            .replace(/\[\+(\d+)\/−(\d+)\]$/gm, (_count, added, removed) => quiet + deltaCounts(added, removed) + strong);
        }
        const inset = kind === "grant" || kind === "check" || kind === "update" || (kind === "diff" && blocks[rendered - 1]?.kind === "update");
        const columns = Math.max(1, width - (inset ? 6 : 3));
        const lines = wrapPaint(body.replace(/\n+$/, ""), columns);
        const inner = kind === "grant" ? lines.reduce((max, line) => Math.max(max, Bun.stringWidth(line)), 0) : columns;
        for (const line of lines) {
          if (!inset) {
            rows.push(` ${line}${reset}`);
            continue;
          }
          const padding = " ".repeat(Math.max(0, inner - Bun.stringWidth(line)) + 1);
          rows.push(`${editRail}${line.replaceAll(reset, reset + cardPaper)}${padding}${reset}`);
        }
      }
      if (!file) rows.push("");
    }
    return rows;
  }

  return {
    get empty() { return blocks.length === 0; },
    queued(text: string, columns: number, maxRows: number, error?: string) {
      const rows: string[] = [];
      bubble(rows, columns, "prompt", text, { maxRows, label: error ?? "⌘Enter Send now", tone: error ? "danger" : "action" });
      return rows;
    },
    append(kind: Message, text: string, file?: FileCall) {
      if (!text) return false;
      const last = blocks.at(-1);
      if (last && last.kind === kind && (kind === "reply" || kind === "output")) {
        last.text += text;
        if (rendered === blocks.length) { rendered--; rows.length = last.first; }
      } else {
        blocks.push({ kind, text, first: 0, file });
      }
      size += text.length;
      if (size <= 2_000_000) return false;
      let drop = 0;
      while (drop < blocks.length - 1 && size > 1_000_000) size -= blocks[drop++]!.text.length;
      if (drop) blocks.splice(0, drop);
      if (size > 1_000_000) {
        blocks[0]!.text = blocks[0]!.text.slice(-1_000_000);
        size = blocks[0]!.text.length;
      }
      rows.length = rendered = 0;
      omitted = true;
      return true;
    },
    layout,
    plain() {
      return blocks.map(({ kind, text }) => `${titles[kind] ? `${titles[kind]}\n` : ""}${text.replace(/\n+$/, "")}\n`).join("\n");
    },
  };
}
