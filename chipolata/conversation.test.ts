import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { sketchbookDark, synthwave84 } from "../packages/design/kit/terminal.ts";
import { conversation } from "./conversation.ts";
import { terminalTokens } from "./tui.ts";

const palette = sketchbookDark();
const tokens = terminalTokens(palette);

test("Python fences colour tokens without changing source or leaking past a multiline string", () => {
  const source = [
    '@cache',
    'def total():',
    '    """Keep the sum.',
    '    # This stays inside the docstring.',
    '    """',
    '    return f"# {42}"  # inline comment',
    '    flags = [True, None, 0x2a]',
  ];
  for (const language of ["python", "py", "python3"]) {
  const transcript = conversation(tokens);
    transcript.append("reply", `\`\`\`${language}\n${source.join("\n")}\n\`\`\`\n\nPlain reply.`);
    const rows = transcript.layout(100);
    const code = rows.filter(row => stripVTControlCharacters(row).startsWith(" │ "));
    assert.deepEqual(code.map(row => stripVTControlCharacters(row).slice(3)), source);
    const includesColour = (row: number, text: string, colour: string) =>
      assert.ok(code[row]!.includes(`\x1b[38;2;${colour}m${text}`), `${language}: ${text}`);
    includesColour(0, "@cache", synthwave84.bracket);
    includesColour(1, "def", synthwave84.keyword);
    includesColour(1, "total", synthwave84.tag);
    includesColour(3, "    # This stays inside the docstring.", synthwave84.string);
    includesColour(5, 'f"# {42}"', synthwave84.string);
    includesColour(5, "# inline comment", synthwave84.comment);
    includesColour(6, "True", synthwave84.pink);
    includesColour(6, "0x2a", synthwave84.pink);
    assert.ok(rows.some(row => row.trimStart().startsWith("Plain reply.")));
  }
});

test("Shell fences colour tokens without changing source", () => {
  const source = ['if test "$name" = "# literal"; then', "  echo ${name} '# also literal' # comment", "fi"];
  for (const language of ["bash", "sh", "shell"]) {
  const transcript = conversation(tokens);
    transcript.append("reply", `\`\`\`${language}\n${source.join("\n")}\n\`\`\``);
    const code = transcript.layout(100).filter(row => stripVTControlCharacters(row).startsWith(" │ "));
    assert.deepEqual(code.map(row => stripVTControlCharacters(row).slice(3)), source);
    const includesColour = (row: number, text: string, colour: string) =>
      assert.ok(code[row]!.includes(`\x1b[38;2;${colour}m${text}`), `${language}: ${text}`);
    includesColour(0, "if", synthwave84.keyword);
    includesColour(0, '"# literal"', synthwave84.string);
    includesColour(1, "'# also literal'", synthwave84.string);
    includesColour(1, "${name}", synthwave84.pink);
    includesColour(1, "# comment", synthwave84.comment);
  }
});

test("wrapped code and diff rows reopen their RGB colours without colouring the next paragraph", () => {
  const transcript = conversation(tokens);
  const word = "quartz-".repeat(14);
  transcript.append("reply", `\`\`\`bash\necho "${word}"\n\`\`\`\n\nPlain paragraph.`);
  transcript.append("diff", `+ ${word}\n`);
  const rows = transcript.layout(31);
  const marked = rows.filter(row => row.includes("quartz"));
  const code = marked.filter(row => row.includes(`\x1b[48;2;${synthwave84.paper}m`));
  const additions = marked.filter(row => row.includes(`\x1b[38;2;${synthwave84.add}m`));
  assert.ok(code.length > 1 && additions.length > 1);
  assert.equal(code.length + additions.length, marked.length);
  assert.ok(code.every(row => row.includes(`\x1b[38;2;${synthwave84.string}m`)));
  assert.equal(rows.find(row => row.includes("Plain paragraph.")), " Plain paragraph.\x1b[0m");
});

test("edit result and diff share a muted card without raising the preceding tool call", () => {
  const transcript = conversation(tokens);
  const path = "src/version.ts";
  transcript.append("tool", `Read ${path}.`, { action: "Read", path, tail: "." });
  transcript.append("update", `Edited ${path}. [+1/−1]`, { action: "Edited", path, tail: ".", delta: { added: 1, removed: 1 } });
  transcript.append("diff", "- old\n+ new\n");
  const rows = transcript.layout(42);
  const read = rows.find(row => stripVTControlCharacters(row).includes("Read src/version.ts."))!;
  assert.ok(read.includes(`\x1b[38;2;${palette.lilac}m Read `) && read.includes(`\x1b[38;2;${palette.lilac}m\x1b[1mversion.ts`));
  const cards = rows.filter(row => stripVTControlCharacters(row).startsWith(" ▏ "));
  assert.deepEqual(cards.map(row => stripVTControlCharacters(row).trimEnd()),
    [" ▏  Edited src/version.ts. [+1/−1]", " ▏ - old", " ▏ + new"]);
  assert.ok(cards[0]!.includes(`\x1b[38;2;${synthwave84.add}m+1`) &&
    cards[0]!.includes(`\x1b[38;2;${synthwave84.remove}m−1`));
  for (const [row, ink] of [[cards[1], synthwave84.remove], [cards[2], synthwave84.add]] as const)
    assert.ok(row!.includes(`\x1b[48;2;${palette.paper}m \x1b[38;2;${ink}m`));
});

test("sent messages use a blue bubble; the response stays neutral apart from its link", () => {
  const transcript = conversation(tokens);
  transcript.append("prompt", "Can you check this?");
  transcript.append("reply", "## Checked\n\nSee [the docs](https://example.com).");
  const rows = transcript.layout(76);
  const prompt = rows.find(row => row.includes("Can you check this?"))!;
  assert.ok(prompt.includes(`\x1b[38;2;${palette.inkOnPastel}m\x1b[48;2;${palette.sky}m`));
  assert.deepEqual(rows.filter(row => row.includes(`\x1b[38;2;${palette.sky}m`)).map(row => stripVTControlCharacters(row).trim()),
    ["You", "See the docs (https://example.com)."]);
  assert.equal(rows.filter(row => row.includes(`\x1b[48;2;${palette.sky}m`)).length, 1);
});

test("verification outcomes and change totals are coloured without colouring an example as a pass", () => {
  const transcript = conversation(tokens);
  transcript.append("reply", "```text\nVerification: passed.\n```\n\nVerification: failed.\n\nVerification: not run.\n\nVerification: passed.");
  transcript.append("changes", "Changes · 1 file [+2/−1]\nchipolata/how-it-works.md [+2/−1]\n");
  const rows = transcript.layout(100);
  assert.equal(rows.filter(row => row.includes("Verification: ") && row.includes(`\x1b[38;2;${palette.mint}mpassed.`)).length, 1);
  assert.ok(rows.some(row => row.includes(`\x1b[38;2;${palette.rose}mfailed.`)));
  assert.ok(rows.some(row => row.includes(`\x1b[38;2;${palette.ink}mnot run.`)));
  const totals = rows.filter(row => stripVTControlCharacters(row).endsWith("[+2/−1]"));
  assert.equal(totals.length, 2);
  assert.ok(totals.every(row => row.includes(`\x1b[38;2;${synthwave84.add}m+2`) &&
    row.includes(`\x1b[38;2;${synthwave84.remove}m−1`)));
});
