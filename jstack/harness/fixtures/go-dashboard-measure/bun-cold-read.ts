import { readFileSync } from "node:fs";
import { answerOf, median, score } from "../../../dashboard/scripts/cold-read.ts";

try {
  const { truth, readers, screenshot } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as {
    truth: unknown; readers: string[]; screenshot?: string;
  };
  const gold = answerOf(JSON.stringify(truth));
  if (gold === null) throw new Error("invalid cold-read truth");
  const runs = readers.map((reply) => score(answerOf(reply), gold));
  console.log(JSON.stringify({ screenshot, runs, median: median(runs.map((r) => r.total)) }, null, 2));
} catch (error) {
  console.error(`cold-read: ${(error as Error).message}`);
  process.exitCode = 1;
}
