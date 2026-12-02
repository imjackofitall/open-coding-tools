import fs from "node:fs";
import { station } from "../../cli/jstack.ts";
import { kitchenConfig } from "../measure.ts";

// Private worker protocol. The driver orders the approvals and threads the exact tested head to station land.
const root = process.cwd();
const verb = process.argv[2];
try {
  const args = JSON.parse(fs.readFileSync(0, "utf8"));
  let result;
  switch (verb) {
    case "station": {
      const { Verb, Slice, ExpectedHead } = args;
      if (!["list", "land", "done"].includes(Verb) || (Verb === "land" && !/^[a-f0-9]{40,64}$/.test(ExpectedHead)))
        throw new Error("invalid station request");
      result = station(Verb, { cwd: root, slice: Slice || undefined, expectedHead: ExpectedHead || undefined });
      break;
    }
    case "config":
      result = kitchenConfig(fs.existsSync("kitchen.config") ? fs.readFileSync("kitchen.config", "utf8") : "");
      break;
    default:
      throw new Error(`unknown framework operation ${verb}`);
  }
  console.log(JSON.stringify(result));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
