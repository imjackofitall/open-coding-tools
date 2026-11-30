// How a module reads every card: one allowlisted command prints them, and readDeck parses its output.
// Pure apart from the command, like the orders module's plans adapter. find runs grep on the cards, never a
// shell. grep -z reads each file as one record, so it prints the file's bytes as they are, with or without a
// last newline; --null puts a NUL after each file name, and -z a NUL after each record, so a name with a colon
// or space still splits cleanly. A file holding a NUL comes as several records, each under its name.
import type { CommandSpec, Ran } from "../contract.ts";
import { type Card, ID, parseCard } from "./card.ts";

export type Deck =
  | { ok: true; cards: Card[]; problems: { file: string; why: string }[] }
  | { ok: false; pending: boolean; file: string; why: string };

const clean = (dir: string) => {
  const d = dir.replace(/\/+$/, "");
  // The folder is find's first argument: refuse anything find could take as an option, or that leaves the repo.
  if (!d || d.startsWith("-") || d.startsWith("/") || d.split("/").includes("..")) throw new Error(`cards: dir "${dir}" must be a path inside the repo`);
  return d;
};

// One spec per folder: the command registry refuses a second, different spec under the same name, and
// every module that reads cards registers `cards`.
const specs = new Map<string, CommandSpec>();

/** The command that prints every card under `<dir>/<area>/cards/`. Register it as `cards`. */
export function cardsCommand(dir = ".plans"): CommandSpec {
  const d = clean(dir);
  const spec = specs.get(d) ?? { argv: ["find", d, "-mindepth", "3", "-maxdepth", "3", "-type", "f", "-path", "*/cards/*.md", "-exec", "grep", "-H", "--null", "-z", "", "{}", "+"], ttl: 5_000 };
  specs.set(d, spec);
  return spec;
}

const num = (id: string) => Number(id.slice(id.lastIndexOf("-") + 1));

/** The cards from the command's output, by area then number. A file that is not a card is a problem, named. */
export function readDeck(ran: Ran, dir = ".plans"): Deck {
  const d = clean(dir);
  if (!ran.done) return { ok: false, pending: true, file: `${d}/`, why: `Reading ${d}/…` };
  const err = ran.stderr.trim().split("\n")[0] ?? "";
  // grep exits 1 when every file was empty: no lines is not a failure.
  if (ran.code !== 0 && !ran.stdout && err) return { ok: false, pending: false, file: `${d}/`, why: err };
  const files = new Map<string, string[]>();
  const parts = ran.stdout.split("\0");
  for (let n = 0; n + 1 < parts.length; n += 2) files.set(parts[n]!, [...(files.get(parts[n]!) ?? []), parts[n + 1]!]);
  const cards: Card[] = [];
  const problems = err ? [{ file: `${d}/`, why: err }] : [];
  for (const [file, records] of files) {
    const parsed = parseCard(records.join("\0"), file);
    if (parsed.ok) cards.push(parsed.card);
    else problems.push({ file, why: parsed.why });
  }
  cards.sort((a, b) => a.area.localeCompare(b.area) || (ID.test(a.id) && ID.test(b.id) ? num(a.id) - num(b.id) : 0) || a.id.localeCompare(b.id));
  return { ok: true, cards, problems };
}
