// How a module reads every card: one allowlisted command prints them, and readDeck parses its output.
// Pure apart from the command. find runs grep on the cards, never a
// shell. grep -z reads each file as one record, so it prints the file's bytes as they are, with or without a
// last newline; --null puts a NUL after each file name, and -z a NUL after each record, so a name with a colon
// or space still splits cleanly. A file holding a NUL comes as several records, each under its name.
import type { CommandSpec, Ran } from "../contract.ts";
import { type Card, ID, parseCard } from "./card.ts";

/** `bound`: the kitchen's binding is live, so its cards are the plans branch's, which only the owner key reads
 *  (plans-client.ts's cardsGet); the stream, which has no key, holds none. */
export type Deck =
  | { ok: true; cards: Card[]; problems: { file: string; why: string }[]; bound?: true }
  | { ok: false; pending: boolean; file: string; why: string };

/** Prints the kitchen's Git common folder, which holds its binding record. Register it as `plans-binding`. */
export const BINDING_COMMAND: CommandSpec = { argv: ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], ttl: 5_000 };

/** Whether the binding BINDING_COMMAND found is live, or the Deck to show while that cannot be told: never the
 *  in-repo cards before it is known. Outside Git there is no binding. Server only. */
export function boundBy(ran: Ran): boolean | Deck {
  const file = ".git/jstack/binding.json";
  if (!ran.done) return { ok: false, pending: true, file, why: "Reading the binding…" };
  if (ran.code !== 0) return false;
  // Not a static import: the page's bundle holds this file, and has no node:fs.
  const fs = process.getBuiltinModule("node:fs");
  try {
    return JSON.parse(fs.readFileSync(`${ran.stdout.trim()}/jstack/binding.json`, "utf8"))?.state === "live";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    return { ok: false, pending: false, file, why: `cannot tell whether this kitchen is bound: ${(e as Error).message}` };
  }
}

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
/** Cards by area, then number. */
export const byArea = (a: Card, b: Card) => a.area.localeCompare(b.area) || (ID.test(a.id) && ID.test(b.id) ? num(a.id) - num(b.id) : 0) || a.id.localeCompare(b.id);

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
  cards.sort(byArea);
  return { ok: true, cards, problems };
}
