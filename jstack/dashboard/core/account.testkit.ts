// A stand-in login account for tests, preloaded into a Bun process (bun --preload): account.ts's accountHome answers
// JSTACK_ACCOUNT_STAND_IN. jstack reads the account from its user record and never from $HOME (DEST-1), so a test
// that needs its own installation swaps the account module itself, here, and nowhere in jstack.
import fs from "node:fs";

declare const Bun: {
  plugin(p: { name: string; setup(b: { onLoad(o: { filter: RegExp }, f: (a: { path: string }) => { contents: string; loader: "ts" }): void }): void }): void;
};

const home = process.env.JSTACK_ACCOUNT_STAND_IN;
if (!home) throw new Error("account.testkit.ts needs JSTACK_ACCOUNT_STAND_IN, the stand-in account's home");
const START = "export function accountHome(): string {";
Bun.plugin({
  name: "stand-in account",
  setup(b) {
    b.onLoad({ filter: /\/dashboard\/core\/account\.ts$/ }, ({ path }) => {
      const source = fs.readFileSync(path, "utf8");
      if (!source.includes(START)) throw new Error(`${path} no longer declares accountHome as this stand-in expects`);
      return { loader: "ts", contents: source.replace(START, `${START}\n  return ${JSON.stringify(home)};`) };
    });
  },
});
