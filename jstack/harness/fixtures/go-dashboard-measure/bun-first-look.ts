import { readFileSync } from "node:fs";
import { median } from "../../../dashboard/scripts/cold-read.ts";
import { answerOf, scoreReplies, type Truth } from "../../../dashboard/scripts/first-look.ts";

try {
  const { truth, readers, marker } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as {
    truth: Truth; readers: string[]; marker: string | null;
  };
  const runs = scoreReplies(truth, readers.map(answerOf), marker);
  const middle = median(runs.map((r) => r.total));
  console.log(JSON.stringify({ runs, median: middle, pass: middle === 3 }, null, 2));
} catch (error) {
  console.error(`first-look: ${(error as Error).message}`);
  process.exitCode = 2;
}
