// Proof that a card change came through the card library, and that a change only a human makes carries the
// owner's key. Plain Node, no dependencies: the display, jstack's CLI and the git commit gate
// (jstack/git-hooks/gate.ts) all load it.
//
// The keys live in <git common dir>/jstack/: outside the working tree, never committed, shared by every worktree.
//   card.key   32 random bytes (hex), made by the first card write. Each card commit carries
//              `Card-Write: <old blob> <new blob> <hmac> <path>`, an HMAC over the change, so the gate can tell a
//              write by `jstack card` or the display from a hand edit.
//   owner.pub  the owner key's Ed25519 public half (hex). The private half (the seed) lives only in the Keychain,
//              made with an empty trust list so every read asks the human (`dash install` makes it, `dash open`
//              reads it). A human-only change carries `Card-Owner: <old blob> <new blob> <signature> <path>`.
// Anything running as the user can read card.key, so its HMAC stops a hand edit, not a forger. The owner
// signature is the one an agent cannot make without the human at the keyboard.
//
// Requirement: CARD-1 A card write lands as its own commit, with its proof
// A card write in a kitchen that keeps its cards in git MUST land as one commit of that card alone, subject
// `card: <ID> <what>`, carrying the Card-Write proof (and Card-Owner, when the owner's key came with it). When git
// refuses the commit, the card MUST go back to what it was. A card with edits nobody committed is refused
// before anything is written. A write of several steps (an approval accepting every proposed check and moving the
// card to Ready, an edit of its title and words) MUST land as one commit, its subject naming each step.
// Scenario: WHEN the human moves a card through the display THEN one commit holds that card and its proof.
// Scenario: WHEN the commit gate refuses the commit THEN the card file is as it was before the write.
// Scenario: WHEN the human approves an idea with five proposed checks THEN one commit accepts them and moves it.
// Relied on: CARD-1 a write lands as one commit of the card, with its proof
// Relied on: CARD-1 a refused commit puts the card back
// Relied on: CARD-1 a card with uncommitted edits is refused
// Relied on: CARD-1 a write of several steps lands as one commit: an approval of five checks, an edit of title and words
import { spawnSync } from "node:child_process";
import { createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Refused } from "./rules.ts";

// Ed25519 keys as DER: these prefixes then the 32 raw bytes.
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const HEX32 = /^[0-9a-f]{64}$/;

/** git in `root`, with none of a running hook's GIT_* settings: a writer always means the kitchen's own repo. */
function git(root: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX"]) delete env[k];
  return spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env, input });
}

/** <git common dir>/jstack, or null when `root` is in no repo. */
export function keyDir(root: string): string | null {
  const r = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.status === 0 ? path.join(r.stdout.trim(), "jstack") : null;
}

/** The card key, made on first use when `make`; null when there is none (or no repo). */
export function cardKey(root: string, make = false): Buffer | null {
  const dir = keyDir(root);
  if (!dir) return null;
  const file = path.join(dir, "card.key");
  if (make && !fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
    } catch (e) {
      // Another writer made it first: use theirs.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  const hex = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
  return HEX32.test(hex) ? Buffer.from(hex, "hex") : null;
}

/** The owner key's public half for this seed (hex), or null when the seed is not 32 bytes of hex. */
export function publicOf(seed: string): string | null {
  if (!HEX32.test(seed)) return null;
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
  return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

/** A new owner seed (hex). */
export const newSeed = () => randomBytes(32).toString("hex");

export function ownerPublic(root: string): string | null {
  const dir = keyDir(root);
  const hex = dir && fs.existsSync(path.join(dir, "owner.pub")) ? fs.readFileSync(path.join(dir, "owner.pub"), "utf8").trim() : "";
  return HEX32.test(hex) ? hex : null;
}

export function writeOwnerPublic(root: string, pub: string) {
  const dir = keyDir(root);
  if (!dir) throw new Error(`${root} is in no git repo, so there is nowhere to keep owner.pub`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, "owner.pub"), `${pub}\n`);
}

/** True when `seed` is the owner key this repo knows. */
export function isOwner(root: string, seed: string): boolean {
  const want = ownerPublic(root);
  const got = publicOf(seed);
  return !!want && !!got && timingSafeEqual(Buffer.from(want, "hex"), Buffer.from(got, "hex"));
}

const said = (what: string, rel: string, old: string, next: string) => Buffer.from(`${what}\0${rel}\0${old}\0${next}`);

export const macOf = (key: Buffer, rel: string, old: string, next: string) => createHmac("sha256", key).update(said("card-write", rel, old, next)).digest("hex");

export function signOwner(seed: string, rel: string, old: string, next: string): string {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
  return sign(null, said("card-owner", rel, old, next), key).toString("hex");
}

export function ownerSigned(pub: string, rel: string, old: string, next: string, sig: string): boolean {
  if (!/^[0-9a-f]{128}$/.test(sig)) return false;
  const key = createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub, "hex")]), format: "der", type: "spki" });
  return verify(null, said("card-owner", rel, old, next), key, Buffer.from(sig, "hex"));
}

/** One proof line of a commit message: kind, old blob, new blob, mac or signature, path. */
export type Proof = { kind: "Card-Write" | "Card-Owner"; old: string; next: string; seal: string; rel: string };
export function proofs(message: string): Proof[] {
  return [...message.matchAll(/^(Card-Write|Card-Owner): ([0-9a-f]+) ([0-9a-f]+) ([0-9a-f]+) (.+)$/gm)].map((m) => ({ kind: m[1] as Proof["kind"], old: m[2]!, next: m[3]!, seal: m[4]!, rel: m[5]! }));
}

/** How the kitchen keeps the card at `rel`: in git (tracked, or new and not ignored), or not at all. Only a
 *  repo whose top level is `root` counts: a sample kitchen inside another repo commits nothing. */
export function kept(root: string, rel: string): { tracked: boolean } | null {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(root)) return null;
  if (git(root, ["ls-files", "--error-unmatch", "--", rel]).status === 0) return { tracked: true };
  return git(root, ["check-ignore", "-q", "--", rel]).status === 0 ? null : { tracked: false };
}

/** Refuses a tracked card whose file is not what HEAD holds: a hand edit would ride in on the next write. */
export function clean(root: string, rel: string) {
  const k = kept(root, rel);
  if (!k?.tracked) return;
  if (git(root, ["diff", "--quiet", "HEAD", "--", rel]).status !== 0)
    throw new Refused(`${rel} has edits nobody committed; a card changes only through jstack card or the display. See them with git diff -- ${rel}, drop them with git restore -- ${rel}`, "card-dirty");
}

/** Commits the card at `rel` alone, as `card: <ID> <what>`, with its proof; the owner's signature too when
 *  `owner` (the seed) is given. Does nothing when the kitchen keeps no cards in git. Throws Refused with git's
 *  words when the commit fails; the caller puts the card back. */
export async function commitCard(root: string, rel: string, subject: string, owner?: string): Promise<void> {
  const k = kept(root, rel);
  if (!k) return;
  const next = git(root, ["hash-object", "--", rel]).stdout.trim();
  const head = git(root, ["rev-parse", "--verify", "-q", `HEAD:${rel}`]);
  const old = head.status === 0 ? head.stdout.trim() : "0".repeat(next.length);
  const key = cardKey(root, true);
  if (!key) throw new Refused(`no card key in ${keyDir(root)}`, "no-card-key");
  const lines = [`Card-Write: ${old} ${next} ${macOf(key, rel, old, next)} ${rel}`];
  if (owner) lines.push(`Card-Owner: ${old} ${next} ${signOwner(owner, rel, old, next)} ${rel}`);
  // Another commit in this checkout holds index.lock for a moment: wait for it, up to about 3 s.
  for (let tries = 0; ; tries++) {
    if (!k.tracked) git(root, ["add", "--", rel]);
    const r = git(root, ["commit", "-q", "--only", "-F", "-", "--", rel], `${subject}\n\n${lines.join("\n")}\n`);
    if (r.status === 0) return;
    const why = `${r.stderr}${r.stdout}`.trim();
    if (/index\.lock/.test(why) && tries < 30) {
      await sleep(100);
      continue;
    }
    if (!k.tracked) git(root, ["rm", "-q", "--cached", "--", rel]);
    throw new Refused(`git refused to commit ${rel}: ${why}`, "commit-refused");
  }
}
