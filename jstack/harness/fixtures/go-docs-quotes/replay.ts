import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import cases from "../docs-quotes/cases.json" with { type: "json" };

assert.equal(process.versions.bun, "1.4.5");
const [binary, work] = process.argv.slice(2);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const legacy = join(root, "jstack/harness/fixtures/docs-quotes/reference.mjs");
const live = join(root, "docs/scripts/go-quotes/live.js");
const markdown = join(root, "jstack/harness/fixtures/docs-quotes/chefs.md");
const captures = join(root, "jstack/harness/fixtures/docs-quotes/captures.json");
const pages = JSON.parse(readFileSync(captures, "utf8"));
const urls = Object.keys(pages);
const [first, second] = urls;
const env: NodeJS.ProcessEnv = { PATH: "", HOME: work, TMPDIR: work, NODE_ENV: "test", LC_ALL: "C", TZ: "UTC", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
const transcript = (lines: string[]) => lines.length ? `${lines.join("\n")}\n` : "";
type Transcript = { exit: number; stdout: string; stderr: string };
const result = (exit: number, stdout: string[] = [], stderr: string[] = []) => ({
  exit, stdout: transcript(stdout), stderr: transcript(stderr),
});
const file = (name: string, content: string) => {
  const path = join(work, name);
  writeFileSync(path, content);
  return path;
};
const noFetch = file("no-fetch.js", 'globalThis.fetch = () => { console.error("replay attempted a fetch"); process.exit(99); };\n');
const bun = [process.execPath, "run", "--no-env-file", "--no-install"];
const run = ([command, ...args]: string[], cwd = work, extraEnv = {}) => {
  const { status, stdout, stderr, error, signal } = spawnSync(command, args, {
    cwd, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 5000,
  });
  if (error) throw error;
  assert.equal(signal, null, [command, ...args].join(" "));
  return { exit: status, stdout, stderr };
};
const pair = (args: string[], cwd = work) => [
  run([...bun, "--preload", noFetch, legacy, ...args], cwd),
  run([binary, ...args], cwd),
];
function parity(name: string, args: string[], expected: Transcript, cwd = work) {
  for (const actual of pair(args, cwd)) assert.deepEqual(actual, expected, name);
  console.log(`parity: ${name} (exit ${expected.exit})`);
}

for (const fixture of cases) {
  const input = fixture.replace
    ? file("changed.md", readFileSync(markdown, "utf8").replace(fixture.replace[0], fixture.replace[1]))
    : markdown;
  const saved = { ...pages };
  if (fixture.omit) delete saved[fixture.omit];
  const capture = fixture.omit ? file("missing.json", JSON.stringify(saved)) : captures;
  parity(fixture.name, ["--replay", capture, input], result(fixture.exit, fixture.stdout, fixture.stderr));
}
const passing = result(cases[0].exit, cases[0].stdout, cases[0].stderr);
parity("default Docs page", ["--replay", captures], passing, root);
parity("non-string capture", ["--replay", file("null-source.json", JSON.stringify({ ...pages, [first]: null })), markdown],
  result(1, [], [`${first}: missing or invalid replay capture; nothing is checked`]));
parity("non-object capture", ["--replay", file("array.json", "[]"), markdown],
  result(1, [], ["replay capture must be a JSON object mapping source URLs to HTML"]));
parity("missing section", ["--replay", captures, file("no-section.md", "## Elsewhere\n")],
  result(1, [], ['no "## The respect between chefs" section in docs/chefs/index.md']));
const section = "## The respect between chefs\n\n";
parity("empty section", ["--replay", captures, file("no-quotes.md", section + "No quoted text.\n")],
  result(1, [], ["no quotes found under The respect between chefs"]));
parity("unnamed source", ["--replay", captures, file("unnamed.md", section + '> "An unsourced quote."\n')],
  result(1, ['no source named: "An unsourced quote."', "1 quote and source pairs do not match"]));

const url = "https://fixture.invalid/story";
const long = "a".repeat(56) + "💡abcdef";
const source = `${section}[source](${url})\n\n`;
const html = `<p>Room &ldquo;B&rdquo; isn&apos;t &hellip; &mdash; &ndash; A &gt;</p><p>${long}</p>`;
parity("entities, multiline quote, UTF-16 preview and section boundary", [
  "--replay", file("typography.json", JSON.stringify({ [url]: html, unused: false })),
  file("typography.md", source + `> "Room\ufeff“B”\r\n> isn’t … — – &#65f; &gt;"\n\nIt also says "${long}".\n\n## Outside\n\n"Ignored."`),
], result(0, [`ok   "Room "B" isn't … — – A &gt;" in ${url}`, `ok   "${"a".repeat(56)}�..." in ${url}`,
  "ok: 2 quotes match their named sources word for word"]));
parity("script and style are not visible text", [
  "--replay", file("hidden.json", JSON.stringify({ [url]: "<ScRiPt>noise</style>only hidden</sCrIpT><style>only hidden</style>" })),
  file("hidden.md", source + '> "only hidden"\n'),
], result(1, [`FAIL "only hidden" in ${url}`, "1 quote and source pairs do not match"]));
const invalidEntity = file("invalid-entity.json", JSON.stringify({ ...pages, [first]: "&#x110000;" }));
assert.deepEqual(pair(["--replay", invalidEntity, markdown]), [
  result(1, [], ["Arguments contain a value that is out of range of code points"]),
  result(1, [], ["Invalid code point 1114112"]),
]);
console.log("negative: invalid numeric entity (exit 1, empty stdout; runtime-specific stderr)");
for (const path of [join(work, "absent.json"), file("malformed.json", "{broken")]) {
  for (const actual of pair(["--replay", path, markdown])) {
    assert.equal(actual.exit, 1, path);
    assert.equal(actual.stdout, "", path);
    assert.notEqual(actual.stderr, "", path);
  }
  console.log(`negative: ${path.split("/").at(-1)} (exit 1, empty stdout)`);
}

const fetchFixture = file("fetch-fixture.mjs", `
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
const pages = ${JSON.stringify(pages)};
const urls = ${JSON.stringify(urls)};
const refusal = process.env.REFUSE_HTTP === "1";
let calls = 0;
globalThis.fetch = async (url, options) => {
  assert.equal(url, urls[calls++]);
  assert.deepEqual(options, { headers: { "user-agent": "Mozilla/5.0 (open-coding-tools quote check)" } });
  if (calls === 1 && process.env.EDIT_MARKDOWN) writeFileSync(process.env.EDIT_MARKDOWN, "## Edited during collection\\n");
  return new Response(pages[url], { status: refusal && calls === 2 ? 503 : 200 });
};
process.on("exit", () => assert.equal(calls, refusal ? 2 : urls.length));
`);
for (const [name, refusal, expected] of [
  ["saved HTTP responses", "0", passing],
  ["HTTP 503 stops collection", "1", result(1, [], [`${second}: HTTP 503; the source cannot be read, so nothing is checked`])],
] as const) {
  for (const command of [[...bun, "--preload", fetchFixture, legacy], [...bun, "--preload", fetchFixture, live, binary]]) {
    assert.deepEqual(run(command, work, { REFUSE_HTTP: refusal }), expected, name);
  }
  console.log(`live adapter parity: ${name} (no HTTP traffic, exit ${expected.exit})`);
}
const mutable = file("mutable.md", readFileSync(markdown, "utf8"));
assert.deepEqual(run([...bun, "--preload", fetchFixture, live, binary, mutable], work, { EDIT_MARKDOWN: mutable }), passing);
assert.equal(readFileSync(mutable, "utf8"), "## Edited during collection\n");
console.log("live adapter: compares the Markdown snapshot even if the input changes during collection");

const args = ["--replay", captures, markdown];
const commands = [[...bun, "--preload", noFetch, legacy, ...args], [binary, ...args]];
const samples = commands.map(() => [] as number[]);
const warmups = 3;
const launches = 20;
for (let i = 0; i < warmups + launches; i++) {
  for (let turn = 0; turn < commands.length; turn++) {
    const runtime = (i + turn) % commands.length;
    const start = performance.now();
    const observed = run(commands[runtime]);
    const wall = performance.now() - start;
    assert.deepEqual(observed, passing);
    if (i >= warmups) samples[runtime].push(wall);
  }
}
console.log(`timing: ${warmups} warm-ups and ${launches} rotating launches per runtime; 5 s per-child bound`);
for (const [i, label] of ["Bun", "Go"].entries()) {
  const raw = samples[i];
  const sorted = [...raw].sort((a, b) => a - b);
  const median = (sorted[launches / 2 - 1] + sorted[launches / 2]) / 2;
  const p90 = sorted[Math.ceil(launches * 0.9) - 1];
  console.log(`${label} median ${median.toFixed(3)} ms; p90 ${p90.toFixed(3)} ms; raw ms: ${raw.map(n => n.toFixed(3)).join(", ")}`);
}
