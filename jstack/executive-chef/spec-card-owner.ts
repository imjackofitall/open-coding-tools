import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { refuseBound } from "../dashboard/core/cards/binding.ts";
import { ownerSigned, signOwner } from "../dashboard/core/cards/proof.ts";
import { prepareSpecCard, type PreparedSpecCard } from "./spec-card-admission.ts";
type Signatures = { checkout: string; outcome: string };
type RecordFile = { kind: keyof Signatures; payload: string; file: string; verifies: (signature: unknown) => boolean };
type Installed = { file: string; dev: bigint; ino: bigint };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const domain = (kind: keyof Signatures) => `spec-card-${kind}`;
const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

function records(prepared: PreparedSpecCard): RecordFile[] {
  return (["outcome", "checkout"] as const).map(kind => {
    const name = domain(kind);
    const payload = prepared[`${kind}Payload`];
    const hash = sha(payload);
    return {
      kind, payload,
      file: path.join(prepared.directory, `${name}.json`),
      verifies: (signature: unknown) => typeof signature === "string" && ownerSigned(prepared.publicKey, name, "", hash, signature),
    };
  });
}

function matching(record: RecordFile): boolean {
  const { file, payload, verifies } = record;
  const current = stat(file);
  if (!current) return false;
  if (current.isFile()) {
    const text = fs.readFileSync(file, "utf8");
    let value: unknown;
    try { value = JSON.parse(text); } catch { /* Invalid JSON is a conflict. */ }
    if (value && typeof value === "object" && "payload" in value && "signature" in value &&
        value.payload === payload && Object.keys(value).length === 2 && verifies(value.signature)) return true;
  }
  throw new Error(`Conflicting approval at ${file}; resolve the existing record before approving`);
}

function install(record: RecordFile, signature: string): Installed | null {
  if (matching(record)) return null;
  const temp = fs.mkdtempSync(path.join(path.dirname(record.file), ".spec-card-"));
  const draft = path.join(temp, "record.json");
  try {
    fs.writeFileSync(draft, JSON.stringify({ payload: record.payload, signature }) + "\n", { flag: "wx", mode: 0o600 });
    const identity = fs.lstatSync(draft, { bigint: true });
    try {
      fs.linkSync(draft, record.file);
      return { file: record.file, dev: identity.dev, ino: identity.ino };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST" && matching(record))) throw error;
      return null;
    }
  } finally {
    if (stat(draft)) fs.unlinkSync(draft);
    fs.rmdirSync(temp);
  }
}

export function approveSpecCard(request: unknown, digest: string, sign: (prepared: PreparedSpecCard) => Signatures): PreparedSpecCard {
  const prepared = Object.freeze(prepareSpecCard(request));
  // A bound kitchen's approval and binding records are the chef's signed operations through the broker, so this
  // script writes none there, and asks the Keychain for nothing.
  refuseBound(prepared.code, "spec-card-owner.ts approve", "Approve the outcome with jstack approve spec, sign the binding and its scope with jstack binding sign and jstack binding scope, and set protected destinations with jstack destinations set, from jstack level 1.");
  if (digest !== prepared.digest) throw new Error("Approval digest does not match; rerun preview and review the current scope");
  const files = records(prepared);
  if (files.map(matching).every(Boolean)) return prepared;

  const { checkout, outcome } = sign(prepared);
  const signatures = { checkout, outcome };
  const assertCurrent = () => {
    let current: PreparedSpecCard;
    try { current = prepareSpecCard(request); }
    catch (cause) { throw new Error("Approval scope changed; rerun preview", { cause }); }
    if (current.digest !== prepared.digest) throw new Error("Approval scope or owner key changed; rerun preview");
  };
  assertCurrent();
  for (const file of files) {
    if (!file.verifies(signatures[file.kind])) throw new Error("Signatures do not match the checkout's owner key; use the account from the code checkout's initialisation");
    matching(file);
  }
  const installed: Installed[] = [];
  try {
    for (const file of files) {
      const entry = install(file, signatures[file.kind]);
      if (entry) installed.push(entry);
    }
    assertCurrent();
  } catch (error) {
    for (const { file, dev, ino } of installed.reverse()) {
      const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (current?.dev === dev && current.ino === ino) fs.unlinkSync(file);
    }
    throw error;
  }
  return prepared;
}

function show(prepared: PreparedSpecCard) {
  const { project, code, plans, ref, spec, revision, requirement, check, body, digest, managed } = prepared;
  const permissions = managed ? `Integration ref: ${managed.integrationRef}\nPaths: ${JSON.stringify(managed.paths)}\nActions: ${managed.actions.join(", ")}\nAccepted check revision: ${managed.checkRevision}\n` : "";
  const scope = `Project: ${project}\nCode: ${code}\nPlans: ${plans}\nRef: ${ref}\n${permissions}Revision: ${revision}\nSpec: ${spec}\nCheck: ${JSON.stringify(check)}\n\n${requirement}\n${body}\n\nDigest: ${digest}\n`;
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(scope)) throw new Error("Approval scope contains terminal control characters; remove them and preview again");
  process.stdout.write(scope);
}

function keychainSign(account: string, prepared: PreparedSpecCard): Signatures {
  const result = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "jstack dash owner", "-a", account, "-w"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 120_000, maxBuffer: 1024,
  });
  if (result.status !== 0) throw new Error("Keychain did not release the owner key; check the account and allow access to its 'jstack dash owner' item");
  const seed = result.stdout.trim();
  if (!/^[0-9a-f]{64}$/.test(seed)) throw new Error("The Keychain item is not a valid jstack owner key; use the account from the code checkout's initialisation");
  return {
    checkout: signOwner(seed, domain("checkout"), "", sha(prepared.checkoutPayload)),
    outcome: signOwner(seed, domain("outcome"), "", sha(prepared.outcomePayload)),
  };
}

function main(args: string[]) {
  const [command, file, digest, account] = args;
  if (!file || !(command === "preview" && args.length === 2 || command === "approve" && args.length === 4 && digest && account?.trim())) {
    throw new Error("Usage: spec-card-owner.ts preview REQUEST.json | approve REQUEST.json DIGEST ACCOUNT");
  }
  const text = fs.readFileSync(file, "utf8");
  let request: unknown;
  try { request = JSON.parse(text); } catch { throw new Error(`Fix invalid JSON in ${file}`); }
  if (command === "preview") return show(prepareSpecCard(request));
  if (!digest || !account) throw new Error("Supply the preview digest and Keychain account to approve");
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Run approve in an interactive terminal so you can review scope before accessing Keychain");
  if (process.platform !== "darwin") throw new Error("Run approve on the owner's Mac with the existing jstack owner key in Keychain");
  const approved = approveSpecCard(request, digest, prepared => {
    show(prepared);
    return keychainSign(account, prepared);
  });
  console.log(`Signed approval records are ready in ${approved.directory}`);
}

if (import.meta.main) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
