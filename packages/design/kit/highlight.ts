// Build-time syntax highlighting using the non-glow SynthWave '84 token roles from kit/terminal.ts.
// Pure and deterministic: every input character is preserved verbatim (HTML-escaped), wrapped only
// in <span class="tok-*"> elements so no client JS or external highlighter is needed.
import { escapeHtml } from "./header.ts";

const wrap = (cls: string, text: string) => `<span class="tok-${cls}">${escapeHtml(text)}</span>`;

const CODE_KW = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "fn", "for", "from",
  "func", "function", "if", "impl", "import", "in", "interface", "let", "match", "mut", "new",
  "nil", "null", "of", "package", "private", "pub", "public", "readonly", "return", "self",
  "static", "struct", "switch", "this", "throw", "trait", "true", "try", "type", "typeof",
  "undefined", "use", "var", "void", "where", "while", "yield",
]);

const PRIMITIVE_TYPES = new Set([
  "any", "bool", "boolean", "byte", "char", "error", "f32", "f64", "i32", "i64", "int",
  "never", "number", "object", "str", "string", "symbol", "u8", "u16", "u32", "u64", "unknown", "usize",
]);

const SH_KW = new Set(["case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "if", "in", "local", "then", "until", "while"]);

function tokenize(source: string, pattern: RegExp, classify: (match: RegExpExecArray) => string | null): string {
  let out = "";
  let at = 0;
  pattern.lastIndex = 0;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
    if (m.index > at) out += escapeHtml(source.slice(at, m.index));
    const cls = classify(m);
    out += cls ? wrap(cls, m[0]) : escapeHtml(m[0]);
    at = m.index + m[0].length;
    if (m[0].length === 0) pattern.lastIndex++;
  }
  if (at < source.length) out += escapeHtml(source.slice(at));
  return out;
}

function highlightCodeLike(source: string): string {
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][\w$]*\b)(?=\s*\()|(\b[A-Za-z_$][\w$]*\b)/g;
  return tokenize(source, re, (m) => {
    if (m[1]) return "cmt";
    if (m[2] || m[3]) return "str";
    if (m[4]) return CODE_KW.has(m[4]) ? "kw" : "fn";
    const word = m[5];
    if (CODE_KW.has(word)) return "kw";
    if (PRIMITIVE_TYPES.has(word) || /^[A-Z][A-Za-z0-9_]*$/.test(word)) return "type";
    return null;
  });
}

function highlightShell(source: string): string {
  return source.split("\n").map((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) return wrap("cmt", line);
    const re = /(#.*$)|("(?:\\.|[^"\\])*"|'[^']*')|(\$\{?[A-Za-z_][\w]*\}?)|((?:^|(?<=\s))--?[A-Za-z0-9][A-Za-z0-9_-]*)|(\b[A-Za-z_][\w.-]*\b)/g;
    let sawCmd = false;
    return tokenize(line, re, (m) => {
      if (m[1]) return "cmt";
      if (m[2]) return "str";
      if (m[3]) return "fn";
      if (m[4]) return "type";
      const word = m[5];
      if (SH_KW.has(word)) return "kw";
      if (!sawCmd) { sawCmd = true; return "tag"; }
      return null;
    });
  }).join("\n");
}

function highlightConfig(source: string, isJson: boolean): string {
  const re = isJson
    ? /("(?:\\.|[^"\\\n])*")(?=\s*:)|("(?:\\.|[^"\\\n])*")|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?\b)/g
    : /(#[^\n]*)|(\[[^\n\]]+\])|("(?:\\.|[^"\\\n])*"|'[^'\n]*')|((?:^|(?<=\n))[ \t]*[A-Za-z0-9_.-]+)(?=\s*[:=])|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?\b)/g;
  return tokenize(source, re, (m) => {
    if (isJson) {
      if (m[1]) return "fn";
      if (m[2] || m[4]) return "str";
      if (m[3]) return "kw";
      return null;
    }
    if (m[1]) return "cmt";
    if (m[2]) return "type";
    if (m[3] || m[6]) return "str";
    if (m[4]) return "fn";
    if (m[5]) return "kw";
    return null;
  });
}

function highlightHtml(source: string): string {
  const re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\/?>)|(\b[A-Za-z_:][\w:.-]*)(?==)|("(?:\\.|[^"\\])*"|'[^']*')/g;
  return tokenize(source, re, (m) => {
    if (m[1]) return "cmt";
    if (m[2] || m[3]) return "tag";
    if (m[4]) return "fn";
    if (m[5]) return "str";
    return null;
  });
}

function highlightCss(source: string): string {
  const re = /(\/\*[\s\S]*?\*\/)|(@[a-z-]+)|("(?:\\.|[^"\\\n])*"|'[^'\n]*')|(--[a-z0-9-]+|\b[a-z-]+)(?=\s*:)|([.#][A-Za-z_-][\w-]*)/g;
  return tokenize(source, re, (m) => {
    if (m[1]) return "cmt";
    if (m[2]) return "kw";
    if (m[3]) return "str";
    if (m[4]) return "fn";
    if (m[5]) return "type";
    return null;
  });
}

function highlightDiff(source: string): string {
  return source.split("\n").map((line) => {
    if (line.startsWith("@@")) return wrap("fn", line);
    if (line.startsWith("+") && !line.startsWith("+++")) return wrap("add", line);
    if (line.startsWith("-") && !line.startsWith("---")) return wrap("del", line);
    if (line.startsWith("+++") || line.startsWith("---")) return wrap("cmt", line);
    return escapeHtml(line);
  }).join("\n");
}

/** Highlights a fenced code block for HTML output; plain or unknown languages are HTML-escaped only. */
export function highlightCode(source: string, lang: string): string {
  const id = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (/^(ts|tsx|typescript|js|jsx|javascript|mjs|mts|go|rust|rs|swift)$/.test(id)) return highlightCodeLike(source);
  if (/^(sh|bash|zsh|shell)$/.test(id)) return highlightShell(source);
  if (id === "json" || id === "jsonc") return highlightConfig(source, true);
  if (/^(yaml|yml|toml)$/.test(id)) return highlightConfig(source, false);
  if (/^(html|xml|svg|njk)$/.test(id)) return highlightHtml(source);
  if (id === "css") return highlightCss(source);
  if (id === "diff") return highlightDiff(source);
  return escapeHtml(source);
}
