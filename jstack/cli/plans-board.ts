// The board as the broker hands it to Chiperus (specifications/chiperus/api-contract.md, read_board): every card of a
// namespace with its slices, its named checks and the paths it owns, read with the card library's own parser. Pure:
// the broker reads the records from the plans branch and passes them in.
//
// In:  { dir, records: {path: {text, blob}} }   dir is the namespace folder, such as .plans/pilot; records are every
//      card file under it, keyed by repo path, with the blob the plans branch holds each as.
// Out: { cards: [...] } sorted by ID, or { refused: {code, message} } for a record outside dir's cards. A card that
//      does not read is listed with why, so one bad file never hides the rest of the board.
import { parseCard, type Slice } from "../dashboard/core/cards/card.ts";
import { isMain } from "./entry.ts";
import { readStdin } from "./plans-apply.ts";

export type BoardInput = { dir: string; records: Record<string, { text: string; blob: string }> };
export type BoardCard =
  | {
      id: string;
      area: string;
      version: string;
      title: string;
      words: string;
      lane: string;
      priority: string | null;
      created: string;
      archived: string | null;
      agent: string | null;
      depends_on: string[];
      slices: Slice[];
      /** Whether the card lists its slices, rather than being one slice by its ID. */
      slices_declared: boolean;
      checks: { id: string; slice: string | null; item: string }[];
      unnamed_checks: string[];
      /** Every acceptance item, command or look, that names no check-list entry. */
      unchecked_items: string[];
      owned_paths: string[];
    }
  | { id: string; version: string; unreadable: string };

export function readBoard(input: BoardInput): { cards: BoardCard[] } | { refused: { code: string; message: string } } {
  // A namespace is one area, with cards/ directly in it, or holds areas, each with its own cards/.
  const card = (p: string) => /^(?:[^/]+\/)?cards\/[^/]+\.md$/.test(p.slice(input.dir.length + 1)) && p.startsWith(`${input.dir}/`);
  const stray = Object.keys(input.records).find((p) => !card(p));
  if (stray) return { refused: { code: "bad-record", message: `${stray} is not a card of ${input.dir}` } };
  const cards = Object.entries(input.records).map(([path, { text, blob }]): BoardCard => {
    const parsed = parseCard(text, path);
    if (!parsed.ok) return { id: path.slice(path.lastIndexOf("/") + 1, -3), version: blob, unreadable: parsed.why };
    const c = parsed.card;
    // A card without slices is one slice, named by its ID, taken while a cook works it in Doing.
    const slices = c.slices ?? [{ id: c.id, title: c.title, words: c.body, state: c.status === "doing" && c.agent !== null ? "taken" : "open", allocation: null }];
    const only = slices.length === 1 ? slices[0]!.id : null;
    return {
      id: c.id,
      area: c.area,
      version: blob,
      title: c.title,
      words: c.body,
      lane: c.status,
      priority: c.priority,
      created: c.created,
      archived: c.archived,
      agent: c.agent,
      depends_on: c.dependsOn ?? [],
      slices,
      slices_declared: c.slices !== undefined,
      checks: c.acceptance.flatMap((i) => (i.check ? [{ id: i.check, slice: i.slice ?? only, item: i.id }] : [])),
      unnamed_checks: c.acceptance.filter((i) => i.how === "command" && !i.check).map((i) => i.id),
      unchecked_items: c.acceptance.filter((i) => !i.check).map((i) => i.id),
      owned_paths: c.owns ?? [],
    };
  });
  return { cards: cards.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true })) };
}

// PLANS-1 (plans-apply.ts): bundled into jstack-project-read.js, import.meta.url is the bundle's, so only the file
// name tells this main from the bundle's own, which would otherwise find stdin already read.
if (process.argv[1]?.endsWith("/plans-board.ts") && isMain(import.meta.url)) console.log(JSON.stringify(readBoard(JSON.parse(readStdin(8 << 20)))));
