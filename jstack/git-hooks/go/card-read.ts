import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Only front-matter decoding stays with the shared card format library. Go checks the proofs and approval rules.
if (process.versions.bun !== "1.4.5") throw new Error("the card reader requires Bun 1.4.5");
const input: { Text: string; Rel: string }[] = JSON.parse(readFileSync(0, "utf8"));
try {
  // The dashboard is next to jstack in this repo, but one level above kitchen in an installed kitchen.
  const { parseCard } = await import(pathToFileURL(process.argv[2]!).href);
  console.log(JSON.stringify({ cards: input.map(({ Text, Rel }) => parseCard(Text, Rel)) }));
} catch (e) {
  console.log(JSON.stringify({ error: (e as Error).message.split("\n")[0] }));
}
