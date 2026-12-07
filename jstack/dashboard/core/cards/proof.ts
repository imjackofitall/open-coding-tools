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
//   chef.key   32 random bytes (hex), made by the executive chef's first write. A change only the human makes, but
//              made by the executive chef for him (CARD-5), carries `Card-Chef: <old> <new> <hmac> <path>` and
//              `Card-By: <name>` in place of the owner's signature; a verdict never does.
// Anything running as the user can read card.key and chef.key, so their HMACs stop a hand edit and mark who made
// a change, not a forger. The owner signature is the one an agent cannot make without the human at the keyboard;
// what the executive chef does shows in the board's History, where the human can undo it.
//
// Requirement: CARD-1 A card write lands as its own commit, with its proof
// A card write in a Git kitchen MUST land as one commit of that card alone, subject
// `card: <ID> <what>`, carrying the Card-Write proof (and Card-Owner, when the owner's key came with it). When git
// refuses the commit, the card MUST go back to what it was. A card with edits nobody committed is refused
// before anything is written. A write of several steps (an approval accepting every proposed check and moving the
// card to Ready, an edit of its title and words, a split's new card and the card it came from) MUST land as one
// commit, its subject naming each step.
// Scenario: WHEN the human moves a card through the display THEN one commit holds that card and its proof.
// Scenario: WHEN the commit gate refuses the commit THEN the card file is as it was before the write.
// Scenario: WHEN the human approves an idea THEN one signed commit records the decision and keeps the lane and checks.
// Relied on: CARD-1 a write lands as one commit of the card, with its proof
// Relied on: CARD-1 a refused commit puts the card back
// Relied on: CARD-1 a card with uncommitted edits is refused
// Relied on: CARD-1 approval and editing title and words each land as one signed commit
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
export function git(root: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX"]) delete env[k];
  // A whole board's blobs come through one cat-file: more than spawnSync's 1 MiB default.
  return spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env, input, maxBuffer: 1 << 28 });
}

/** <git common dir>/jstack, or null when `root` is in no repo. */
export function keyDir(root: string): string | null {
  const r = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.status === 0 ? path.join(r.stdout.trim(), "jstack") : null;
}

/** A key file in keyDir, made on first use when `make`; null when there is none (or no repo). */
function keyFile(root: string, name: string, make: boolean): Buffer | null {
  const dir = keyDir(root);
  if (!dir) return null;
  const file = path.join(dir, name);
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

/** The card key, made on first use when `make`; null when there is none (or no repo). */
export const cardKey = (root: string, make = false) => keyFile(root, "card.key", make);
/** The executive chef's key, made on his first write when `make`. */
export const chefKey = (root: string, make = false) => keyFile(root, "chef.key", make);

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
export const cardWriteLine = (key: Buffer, rel: string, old: string, next: string) =>
  `Card-Write: ${old} ${next} ${macOf(key, rel, old, next)} ${rel}`;
export const chefMacOf = (key: Buffer, rel: string, old: string, next: string) => createHmac("sha256", key).update(said("card-chef", rel, old, next)).digest("hex");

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
export type Proof = { kind: "Card-Write" | "Card-Owner" | "Card-Chef"; old: string; next: string; seal: string; rel: string };
export function proofs(message: string): Proof[] {
  return [...message.matchAll(/^(Card-Write|Card-Owner|Card-Chef): ([0-9a-f]+) ([0-9a-f]+) ([0-9a-f]+) (.+)$/gm)].map((m) => ({ kind: m[1] as Proof["kind"], old: m[2]!, next: m[3]!, seal: m[4]!, rel: m[5]! }));
}
/** The executive chef named in a commit message (`Card-By: <name>`), or null. */
export const chefOf = (message: string) => /^Card-By: (.+)$/m.exec(message)?.[1]?.trim() ?? null;

function isRoot(root: string) {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  return top.status === 0 && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(root);
}

/** Ignored plans keep their own history. A read never creates a repository. */
export function cardRepo(root: string, dir: string, init = false): string {
  const plans = path.join(root, dir);
  if (fs.existsSync(path.join(plans, ".git")) && isRoot(plans)) return plans;
  if (!init || !isRoot(root) || git(root, ["check-ignore", "-q", "--", `${dir}/`]).status !== 0) return root;
  // A kitchen may have tracked cards even after adding an ignore rule.
  const tracked = git(root, ["ls-files", "--", `:(glob)${dir}/*/cards/*.md`]);
  if (tracked.status === 0 && tracked.stdout) return root;
  const r = git(plans, ["init", "-q", "--template="]);
  if (r.status !== 0) throw new Refused(`cannot initialise private card Git history in ${dir}: ${r.stderr.trim()}`, "commit-refused");
  return plans;
}

/** How the kitchen keeps the card at `rel`: tracked, new and not ignored, or outside Git. */
function kept(root: string, rel: string): { tracked: boolean } | null {
  if (!isRoot(root)) return null;
  if (git(root, ["ls-files", "--error-unmatch", "--", rel]).status === 0) return { tracked: true };
  return git(root, ["check-ignore", "-q", "--", rel]).status === 0 ? null : { tracked: false };
}

/** Refuses a tracked card whose file is not what HEAD holds: a hand edit would ride in on the next write. */
export function clean(root: string, rel: string) {
  const k = kept(root, rel);
  if (!k?.tracked) return false;
  if (git(root, ["diff", "--quiet", "HEAD", "--", rel]).status !== 0)
    throw new Refused(`${rel} has edits nobody committed; a card changes only through jstack card or the display. See them with git diff -- ${rel}, drop them with git restore -- ${rel}`, "card-dirty");
  return true;
}

/** Commits the cards at `rels` and nothing else, as `card: <ID> <what>`, each with its proof: the owner's
 *  signature too when `sign.owner` (the seed) is given, or the executive chef's proof and name when `sign.chef`
 *  is. Several cards (a merge) land as one commit. Does nothing outside Git. Throws Refused with git's words
 *  when the commit fails; the caller puts the cards back. */
export async function commitCard(
  root: string, rels: string | readonly string[], subject: string, sign: { owner?: string; chef?: string } = {}, kitchen = root,
): Promise<void> {
  const all = typeof rels === "string" ? [rels] : rels;
  const files = all.map((rel) => ({ rel, k: kept(root, rel) }));
  if (files.some((x) => !x.k)) {
    if (kitchen !== root) throw new Refused(`private card Git history cannot track ${all.join(", ")}`, "commit-refused");
    return;
  }
  const key = cardKey(root, true);
  if (!key) throw new Refused(`no card key in ${keyDir(root)}`, "no-card-key");
  const chef = sign.chef ? chefKey(root, true) : null;
  const lines: string[] = [];
  for (const { rel } of files) {
    const next = git(root, ["hash-object", "--", rel]).stdout.trim();
    const head = git(root, ["rev-parse", "--verify", "-q", `HEAD:${rel}`]);
    const old = head.status === 0 ? head.stdout.trim() : "0".repeat(next.length);
    lines.push(cardWriteLine(key, rel, old, next));
    if (sign.owner) lines.push(`Card-Owner: ${old} ${next} ${signOwner(sign.owner, rel, old, next)} ${rel}`);
    if (chef) lines.push(`Card-Chef: ${old} ${next} ${chefMacOf(chef, rel, old, next)} ${rel}`);
  }
  if (sign.chef) lines.push(`Card-By: ${sign.chef}`);
  const identity = kitchen === root ? [] : ["user.name", "user.email"].flatMap((name) => {
    const { status, stdout } = git(kitchen, ["config", "--get", name]);
    return status === 0 ? ["-c", `${name}=${stdout.trimEnd()}`] : [];
  });
  const added = files.filter((x) => !x.k!.tracked).map((x) => x.rel);
  // Another commit in this checkout holds index.lock for a moment: wait for it, up to about 3 s.
  for (let tries = 0; ; tries++) {
    if (added.length) git(root, ["add", "--", ...added]);
    const r = git(root, [...identity, "commit", "-q", "--only", "-F", "-", "--", ...all], `${subject}\n\n${lines.join("\n")}\n`);
    if (r.status === 0) return;
    const why = `${r.stderr}${r.stdout}`.trim();
    if (/index\.lock/.test(why) && tries < 30) {
      await sleep(100);
      continue;
    }
    if (added.length) git(root, ["rm", "-q", "--cached", "--", ...added]);
    throw new Refused(`git refused to commit ${all.join(", ")}: ${why}`, "commit-refused");
  }
}
