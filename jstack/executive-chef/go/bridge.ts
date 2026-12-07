import fs from "node:fs";
import { station } from "../../cli/jstack.ts";
import { legacyLandingRefusal, type LegacyLandingFence } from "../../cli/legacy-destination.ts";
import path from "node:path";
import { kitchenConfig } from "../measure.ts";

type BridgeRequest = { Verb?: string; Slice?: string; ExpectedHead?: string } | null;

// This is the existing private read/station protocol, not landing authority.
export function runBridge(root: string, verb: string, args: BridgeRequest, fence: LegacyLandingFence = legacyLandingRefusal) {
  switch (verb) {
    case "station": {
      const { Verb, Slice, ExpectedHead } = args ?? {};
      if (!Verb || !["list", "land", "done"].includes(Verb) || (Verb === "land" && !/^[a-f0-9]{40,64}$/.test(ExpectedHead ?? "")))
        throw new Error("invalid station request");
      return station(Verb, { cwd: root, slice: Slice || undefined, expectedHead: ExpectedHead || undefined }, fence);
    }
    case "config": {
      const file = path.join(root, "kitchen.config");
      return kitchenConfig(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
    }
    default:
      throw new Error(`unknown framework operation ${verb}`);
  }
}

if (import.meta.main) {
  try {
    const args = JSON.parse(fs.readFileSync(0, "utf8"));
    console.log(JSON.stringify(runBridge(process.cwd(), process.argv[2]!, args)));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
