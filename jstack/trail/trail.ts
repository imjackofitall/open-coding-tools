#!/usr/bin/env -S bun --no-install --no-env-file
// The decision trail: one TSV per order, one row per decision. Bun 1.4.5, no build, no deps.
//
// Why it exists: the executive chef's step 6 asks for a row per decision, so a later reader (the chef, the sous
// chef, the dashboard) can see what was decided, why, on what evidence, and how it went. Several cooks append to
// the same file at once, so a new file appears already holding its header (written aside, then linked into
// place), and each row goes on in one append-mode write.
//
//   trail.ts append <file> --phase P --decision D --why W --evidence E --result R [--slice S] [--operation O]
//   trail.ts show <file> [--json]
//
// `slice` may be empty: a decision about no slice leaves it blank. `operation` came after it: the operation ID an
// agent's decision is acted on under, so a planned row and its result row share it (jstack's api-contract,
// "Every write"). Each column came last in its turn, so a file started under an older header (six or seven
// columns) still reads and takes new rows, and readers take a row's cells by position: an older row has no slice
// or no operation at all, and a row with an operation has its eighth cell whatever header its file started with.
//
// Values are escaped so a row is always one line: backslash, tab, newline and carriage return become
// \\, \t, \n and \r. `show --json` undoes that.
//
// Requirement: TRAIL-1 Every row's time carries its zone
// Every row's ts SHALL end in a zone (+00:00 or Z), as append writes it, so every reader orders rows by one clock.
// `show` and `show --json` MUST name each row without one by its line and exit 1.
// Scenario: WHEN line 3 reads 2026-12-02T07:34 THEN show names line 3 and exits 1.
// Relied on: TRAIL-1 show names a row with no time zone by its line and exits 1
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { isMain } from "../cli/entry.ts";

export const FIELDS = ["ts", "phase", "decision", "why", "evidence", "result", "slice", "operation"];
const REQUIRED = FIELDS.slice(1, -2);
const HEADER = `${FIELDS.join("\t")}\n`;
const OLD_HEADERS = [FIELDS.slice(0, -1), FIELDS.slice(0, -2)].map((f) => `${f.join("\t")}\n`);
/** The columns a reader takes: the broker's rows for Chiperus add `request`, which this CLI never writes. */
const READ = [...FIELDS, "request"];
const ESC: Record<string, string> = { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" };
const UNESC: Record<string, string> = { "\\": "\\", t: "\t", n: "\n", r: "\r" };
const USAGE = `usage: trail.ts append <file> --phase P --decision D --why W --evidence E --result R [--slice S] [--operation O]
       trail.ts show <file> [--json]`;

export const escape = (value: string) => value.replace(/[\\\t\n\r]/g, (c) => ESC[c]);
export const unescape = (value: string) => value.replace(/\\(.?)/gs, (_, c: string) => UNESC[c] ?? `\\${c}`);

/** `values` are every column after ts, in FIELDS order; leave slice "" for a decision about no slice, and leave
 *  operation out (or "") for a decision acted on under no operation ID: its row then ends at slice, as before. */
export function append(file: string, values: string[]) {
  const ts = new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
  const cells = values[6] ? values.slice(0, 7) : values.slice(0, 6);
  const row = `${[ts, ...cells].map(escape).join("\t")}\n`;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  if (!fs.existsSync(file)) {
    // Linking fails when the name is taken, so only the first cook's header lands, and no row comes before it.
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tmp, HEADER);
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  fs.appendFileSync(file, row);
}

/** The rows; an older row, written before the slice or operation column, has no `slice` or `operation` key. A row
 *  jstack's broker wrote for Chiperus also has `request`, its own request ID, after the operation it is about. A row
 *  whose time has no zone exits 1, naming its line: readers order rows by time, and a local time beside UTC ones sorts wrong. */
export function readRows(file: string): Record<string, string>[] {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  if (![`${READ.join("\t")}\n`, HEADER, ...OLD_HEADERS].includes(`${lines[0]}\n`)) {
    console.error(`trail: ${file} has no trail header`);
    process.exit(1);
  }
  const zoneless = lines.flatMap((line, i) => (i && line && !/([+-]\d\d:\d\d|Z)$/.test(line.split("\t")[0]) ? [i + 1] : []));
  if (zoneless.length) {
    for (const n of zoneless) console.error(`trail: ${file} line ${n} has time ${lines[n - 1].split("\t")[0]} with no time zone; write it in UTC, as +00:00`);
    process.exit(1);
  }
  return lines.slice(1).filter(Boolean).map((line) => Object.fromEntries(line.split("\t").slice(0, READ.length).map((v, i) => [READ[i], unescape(v)])));
}

function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  const options =
    cmd === "append"
      ? Object.fromEntries(FIELDS.slice(1).map((f) => [f, { type: "string" as const }]))
      : { json: { type: "boolean" as const } };
  let parsed: { values: Record<string, unknown>; positionals: string[] };
  try {
    if (cmd !== "append" && cmd !== "show") throw new Error(cmd ? `no command ${cmd}` : "say append or show");
    parsed = parseArgs({ args: rest, options, allowPositionals: true, strict: true });
    const missing = cmd === "append" ? REQUIRED.filter((f) => parsed.values[f] === undefined) : [];
    if (parsed.positionals.length !== 1) throw new Error("name one trail file");
    if (missing.length) throw new Error(`the following arguments are required: ${missing.map((f) => `--${f}`).join(", ")}`);
  } catch (e) {
    console.error(`${USAGE}\ntrail.ts: error: ${(e as Error).message}`);
    process.exit(2);
  }
  const [file] = parsed.positionals;
  if (cmd === "append") append(file, FIELDS.slice(1).map((f) => String(parsed.values[f] ?? "")));
  else if (parsed.values.json) console.log(JSON.stringify(readRows(file), null, 2));
  else {
    readRows(file); // refuse a file that is not a trail
    process.stdout.write(fs.readFileSync(file, "utf8"));
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
