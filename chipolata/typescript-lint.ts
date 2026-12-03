export type TypeScriptIssue = Readonly<{ rule: string; line: number; column: number; message: string }>;

type Loader = "ts" | "tsx";
type Scanner = { scan(text: string): unknown };
declare const Bun: { Transpiler: new (options: { loader: Loader }) => Scanner };

const scanners: Partial<Record<Loader, Scanner>> = {};
const limit = 8;
const extensions = /\.(?:[cm]?ts|tsx)$/i;
const advice = {
  "ts-nocheck": "Keep TypeScript checking on. Fix the type error or narrow the suppression to one line.",
  "ts-ignore": "Fix the type error, or use a ts-expect-error directive with a reason so TypeScript catches stale suppressions.",
  "ts-expect-error": "Explain why this directive is necessary.",
} as const;

function parserIssues(error: unknown): TypeScriptIssue[] {
  const messages: readonly unknown[] = error instanceof AggregateError ? error.errors : [error];
  const issues: TypeScriptIssue[] = [];
  for (const message of messages) {
    if (!(message instanceof Error) || message.name !== "BuildMessage" || !("position" in message)) continue;
    const p = message.position;
    if (!p || typeof p !== "object" || !("line" in p) || !("column" in p) ||
        typeof p.line !== "number" || typeof p.column !== "number") continue;
    issues.push({ rule: "syntax", line: p.line, column: p.column, message: message.message.slice(0, 240) });
    if (issues.length === limit) break;
  }
  return issues.length ? issues : [{ rule: "lint-unavailable", line: 1, column: 1, message: "The TypeScript parser did not return a source diagnostic." }];
}

export function lintTypeScript(path: string, text: string): readonly TypeScriptIssue[] | undefined {
  if (!extensions.test(path)) return;
  const loader = /\.tsx$/i.test(path) ? "tsx" : "ts";
  try {
    (scanners[loader] ??= new Bun.Transpiler({ loader })).scan(text);
  } catch (error) {
    return parserIssues(error);
  }
  const issues: TypeScriptIssue[] = [];
  if (!text.includes("@ts-")) return issues;

  const tokens = /#![^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|[\/`<]/g;
  let line = 1, start = 0;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    // Without a full lexer, stop at ambiguous slash, template or JSX syntax rather than linting data.
    if (token === "/" || token === "`" || (token === "<" && loader === "tsx")) break;
    const pragma = /^\/\/[ \t]*@(ts-(?:nocheck|ignore|expect-error))(?=$|[ \t:])(.*)$/.exec(token);
    if (!pragma) continue;
    const [, name, reason = ""] = pragma;
    if (name === "ts-expect-error" && /[\p{L}\p{N}]/u.test(reason)) continue;
    const rule = name as keyof typeof advice;
    const offset = match.index + token.indexOf("@");
    for (let next = text.indexOf("\n", start); next >= 0 && next < offset; next = text.indexOf("\n", start)) {
      start = next + 1;
      line++;
    }
    issues.push({ rule, line, column: offset - start + 1, message: advice[rule] });
    if (issues.length === limit) break;
  }
  return issues;
}
