import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { git, ownerPublic, ownerSigned } from "../dashboard/core/cards/proof.ts";

export type Admission = { project: string; plans: string; spec: string; revision: string; requirement: string; check: string };

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const gitAt = (root: string, ...args: string[]) => git(root, ["--no-replace-objects", "--no-lazy-fetch", "--literal-pathspecs", ...args]);
const requirementId = "REQ-[A-Z0-9]+(?:-[A-Z0-9]+)*";
const idPattern = new RegExp(`^${requirementId}$`);
const marker = new RegExp(`^Requirement:[ \\t]+(${requirementId})[ \\t]*$`);
const fullCommit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const managedActions = ["publish", "assign", "review", "land", "stage"] as const;
type ManagedAction = typeof managedActions[number];
type ManagedScope = { integrationRef: string; paths: string[]; actions: ManagedAction[]; checkRevision: string };

const checkoutKeys = ["project", "code", "plans", "ref", "spec", "check"] as const;
const signedCheckoutKeys = [...checkoutKeys, "codeIdentity", "plansIdentity"] as const;
type Checkout = Record<(typeof checkoutKeys)[number], string>;
export type PreparedSpecCard = Checkout & {
  revision: string; requirement: string; body: string; directory: string; publicKey: string; managed?: ManagedScope;
  checkoutPayload: string; outcomePayload: string; digest: string;
};

function standalone(root: string, kind: string) {
  if (!isAbsolute(root) || resolve(root) !== root || !stat(root)?.isDirectory() || realpathSync(root) !== root)
    throw new Error(`use the canonical ${kind} Git checkout root`);
  const dotGit = join(root, ".git");
  const identity = lstatSync(dotGit, { bigint: true, throwIfNoEntry: false });
  if (!identity?.isDirectory()) throw new Error(`${kind} must have its own .git directory`);
  const found = gitAt(root, "rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir", "--show-superproject-working-tree");
  if (found.status !== 0 || found.stdout.trimEnd() !== `${root}\n${dotGit}\n${dotGit}`)
    throw new Error(`${kind} must be a standalone Git checkout`);
  return `${identity.dev}:${identity.ino}`;
}

function fields<K extends string>(value: unknown, keys: readonly K[], label: string): Record<K, string> {
  if (!value || typeof value !== "object" || Object.keys(value).length !== keys.length ||
      !keys.every(key => Object.hasOwn(value, key) && typeof (value as Record<string, unknown>)[key] === "string"))
    throw new Error(`${label} must contain ${keys.join(", ")} strings`);
  return value as Record<K, string>;
}

function signed(dir: string, pub: string, name: string) {
  const file = join(dir, `${name}.json`);
  if (!stat(file)?.isFile()) throw new Error(`install the owner's signed ${name}.json record as a regular file`);
  const { payload, signature } = fields(JSON.parse(readFileSync(file, "utf8")), ["payload", "signature"], name);
  const hash = sha(payload);
  if (!ownerSigned(pub, name, "", hash, signature)) throw new Error(`${name} has no valid owner signature; obtain a signed decision`);
  return { payload: JSON.parse(payload) as unknown, hash };
}

function codePath(path: string): boolean {
  return !/[\\\x00-\x1f\x7f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function checkoutRecord<K extends string>(value: unknown, keys: readonly K[], label: string) {
  if (!value || typeof value !== "object" || !("managed" in value)) return { ...fields(value, keys, label), managed: undefined };
  const { managed, ...base } = value;
  const record = fields(base, keys, label);
  if (!managed || typeof managed !== "object" || Object.keys(managed).length !== 4 ||
      !("integrationRef" in managed && "paths" in managed && "actions" in managed && "checkRevision" in managed))
    throw new Error("managed scope must name the integration ref, paths, actions and check revision");
  const { integrationRef, paths, actions, checkRevision } = managed;
  if (typeof integrationRef !== "string" || !integrationRef.startsWith("refs/heads/"))
    throw new Error("managed integration ref must be a full local branch ref");
  if (!Array.isArray(paths) || !paths.length || new Set(paths).size !== paths.length ||
      !paths.every((path: unknown): path is string => typeof path === "string" && codePath(path)))
    throw new Error("managed paths must be unique literal repository-relative paths without traversal");
  if (!Array.isArray(actions) || !actions.length || new Set(actions).size !== actions.length ||
      !actions.every((action: unknown): action is ManagedAction => managedActions.some(allowed => allowed === action)))
    throw new Error(`managed actions must be unique and chosen from ${managedActions.join(", ")}`);
  if (typeof checkRevision !== "string" || !fullCommit.test(checkRevision))
    throw new Error("managed check revision must be a full commit ID");
  return { ...record, managed: { integrationRef, paths, actions, checkRevision } };
}

function currentManagedScope(code: string, { integrationRef, checkRevision }: ManagedScope): void {
  const tip = gitAt(code, "show-ref", "--verify", "--hash", "--", integrationRef);
  if (tip.status !== 0 || gitAt(code, "cat-file", "-t", tip.stdout.trim()).stdout?.trim() !== "commit")
    throw new Error("register an existing integration ref that points to a commit");
  if (checkRevision.length !== tip.stdout.trim().length ||
      gitAt(code, "cat-file", "-t", checkRevision).stdout?.trim() !== "commit" ||
      gitAt(code, "merge-base", "--is-ancestor", checkRevision, tip.stdout.trim()).status !== 0)
    throw new Error("pin the accepted check revision to a full commit on the integration ref");
}

function requirementBody(text: string, id: string, revision: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const seen = new Set<string>();
  let fence = "", heading = -2, level = 0, start = -1, end = lines.length, approvedLevel = 0;
  let comment = false;
  for (const [i, line] of lines.entries()) {
    if (comment) {
      comment = !line.includes("-->");
      continue;
    }
    const ticks = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (ticks?.[1]?.startsWith(fence) && !ticks[2]!.trim()) fence = "";
      continue;
    }
    if (ticks && (ticks[1]![0] === "~" || !ticks[2]!.includes("`"))) {
      fence = ticks[1]!;
      continue;
    }
    const opening = line.indexOf("<!--");
    if (opening >= 0) {
      if (!/^ {0,3}$/.test(line.slice(0, opening)))
        throw new Error(`${revision}: place HTML comments on their own lines in the registered spec`);
      comment = !line.includes("-->", opening + 4);
      continue;
    }
    if (/^ {0,3}<(?:\/?[a-z][\w:-]*(?=[ \t/>]|$)|[!?])/i.test(line))
      throw new Error(`${revision}: use Markdown rather than raw HTML blocks in the registered spec`);
    const depth = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line)?.[1]?.length;
    if (depth) {
      if (start >= 0 && end === lines.length && depth <= approvedLevel) end = i;
      heading = i;
      level = depth;
    }
    const found = marker.exec(line)?.[1];
    if (!found) continue;
    if (seen.has(found)) throw new Error(`${revision}: duplicate requirement ${found}; give each section a unique ID`);
    seen.add(found);
    if (found === id && i === heading + 1) {
      start = i + 1;
      approvedLevel = level;
    }
  }
  const body = start < 0 ? "" : lines.slice(start, end).join("\n").trim();
  if (!body) throw new Error(`${revision}: put ${id} directly below a heading with a non-empty requirement body`);
  return body;
}

function committedSpec(root: string, revision: string, spec: string) {
  const tree = gitAt(root, "ls-tree", "-z", revision, "--", spec);
  const blob = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(tree.stdout ?? "")?.[1];
  if (tree.status !== 0 || !blob) throw new Error(`${revision}: commit ${spec} as a regular Markdown file`);
  const content = gitAt(root, "cat-file", "blob", blob);
  if (content.status !== 0) throw new Error(`${revision}: cannot read the committed ${spec} blob`);
  return content.stdout;
}

function owner(codeRoot: string, project: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(project) || project === "menus") throw new Error("use a canonical project namespace, not a path or menus");
  const codeIdentity = standalone(codeRoot, "code");
  const directory = join(codeRoot, ".git", "jstack");
  if (!stat(directory)?.isDirectory() || !stat(join(directory, "owner.pub"))?.isFile()) throw new Error("install the code checkout's owner public key in .git/jstack/owner.pub");
  const publicKey = ownerPublic(codeRoot);
  if (!publicKey) throw new Error("install a valid code checkout owner public key");
  return { directory, publicKey, codeIdentity };
}

function inspectPlans(code: string, plans: string, project: string): string {
  if (plans === code || plans.startsWith(`${code}${sep}`) || code.startsWith(`${plans}${sep}`))
    throw new Error("grant a separate plans checkout outside the code checkout");
  const plansIdentity = standalone(plans, "plans");
  for (const path of [".plans", `.plans/${project}`, `.plans/${project}/cards`, ".plans/menus"]) {
    const board = join(plans, path);
    const exists = stat(board);
    if (exists && (!exists.isDirectory() || realpathSync(board) !== board)) throw new Error(`replace ${path} with a plain directory in the plans checkout`);
  }
  return plansIdentity;
}

function planningTip({ code, project, plans, ref, spec, check }: Checkout) {
  const plansIdentity = inspectPlans(code, plans, project);
  if (!spec.endsWith(".md") || !codePath(spec))
    throw new Error("grant a repository-relative .md file without traversal");
  if (!check.trim() || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(check))
    throw new Error("include one focused check on a single line in the checkout grant");
  const tip = ref.startsWith("refs/") && gitAt(code, "show-ref", "--verify", "--hash", "--", ref);
  if (!tip || tip.status !== 0 || gitAt(code, "cat-file", "-t", tip.stdout.trim()).stdout?.trim() !== "commit")
    throw new Error("register an existing full planning ref that points to a commit");
  return { revision: tip.stdout.trim(), plansIdentity };
}

export function prepareSpecCard(request: unknown): PreparedSpecCard {
  const { requirement, project, code, plans, ref, spec, check, managed } = checkoutRecord(request, [...checkoutKeys, "requirement"], "Spec-card request");
  const grant = { project, code, plans, ref, spec, check };
  const { directory, publicKey, codeIdentity } = owner(code, project);
  if (!idPattern.test(requirement)) throw new Error("approve a valid stable requirement ID");
  const { revision, plansIdentity } = planningTip(grant);
  const body = requirementBody(committedSpec(code, revision, spec), requirement, revision);
  if (managed) currentManagedScope(code, managed);
  const checkoutPayload = JSON.stringify({ ...grant, codeIdentity, plansIdentity, managed });
  const outcomePayload = JSON.stringify({ grant: sha(checkoutPayload), revision, requirement, digest: sha(body) });
  const digest = sha(`${publicKey}\0${checkoutPayload}\0${outcomePayload}`);
  return { ...grant, revision, requirement, body, directory, publicKey, checkoutPayload, outcomePayload, digest, managed };
}

function verifiedCheckout(codeRoot: string, project: string, issuer?: string) {
  const { directory, publicKey, codeIdentity } = owner(codeRoot, project);
  if (issuer !== undefined && publicKey !== issuer) throw new Error("the code owner does not match the installed checkout issuer");
  const { payload, hash } = signed(directory, publicKey, "spec-card-checkout");
  const grant = checkoutRecord(payload, signedCheckoutKeys, "spec-card-checkout payload");
  if (grant.code !== codeRoot || grant.project !== project || grant.codeIdentity !== codeIdentity)
    throw new Error("checkout grant names a different code checkout or project; obtain the matching grant");
  return { directory, publicKey, grant, hash };
}

export function managedProject(code: string, project: string, issuer?: string) {
  const { grant } = verifiedCheckout(code, project, issuer);
  if (!grant.managed) throw new Error("owner must approve an explicit managed scope");
  const { plans, plansIdentity } = grant;
  if (inspectPlans(code, plans, project) !== plansIdentity)
    throw new Error("the approved plans checkout was replaced; obtain a fresh grant");
  return { code, project, plans, integrationRef: grant.managed.integrationRef };
}

function verifiedAdmission(codeRoot: string, project: string, issuer?: string) {
  const { directory, publicKey, grant, hash } = verifiedCheckout(codeRoot, project, issuer);
  const outcome = fields(signed(directory, publicKey, "spec-card-outcome").payload, ["grant", "revision", "requirement", "digest"], "spec-card-outcome payload");
  if (outcome.grant !== hash) throw new Error("outcome was approved for a different checkout grant; obtain fresh approval");

  const { plans, ref, spec, check } = grant;
  const { revision, requirement, digest } = outcome;
  if (!idPattern.test(requirement) || !/^[0-9a-f]{64}$/.test(digest) || !fullCommit.test(revision))
    throw new Error("approve a valid requirement ID, full commit ID and SHA-256 body digest");
  const { revision: current, plansIdentity } = planningTip(grant);
  if (grant.plansIdentity !== plansIdentity) throw new Error("the approved plans checkout was replaced; obtain a fresh grant");
  if (revision.length !== current.length || gitAt(codeRoot, "cat-file", "-t", revision).stdout?.trim() !== "commit" ||
      gitAt(codeRoot, "merge-base", "--is-ancestor", revision, current).status !== 0)
    throw new Error(`approve a full commit on the registered ref ${ref}`);
  if (sha(requirementBody(committedSpec(codeRoot, revision, spec), requirement, revision)) !== digest)
    throw new Error(`approval digest does not match ${requirement} at ${revision}; obtain corrected approval`);
  if (current !== revision && sha(requirementBody(committedSpec(codeRoot, current, spec), requirement, current)) !== digest)
    throw new Error(`${requirement} changed on ${ref}; obtain fresh outcome approval`);
  return {
    plans, spec, revision, requirement, check, managed: grant.managed,
    planningRef: ref, requirementDigest: digest, grantDigest: hash,
  };
}

export function admit(codeRoot: string, project: string): Admission {
  const { managed, plans, spec, revision, requirement, check } = verifiedAdmission(codeRoot, project);
  if (managed) throw new Error("a managed grant cannot use the owner-operated one-card publication route");
  return { project, plans, spec, revision, requirement, check };
}

export type ManagedAdmission = Omit<Admission, "check"> & ManagedScope & {
  code: string;
  planningRef: string;
  requirementDigest: string;
  grantDigest: string;
};

export function admitManaged(code: string, project: string, action: ManagedAction, issuer?: string): ManagedAdmission {
  const { managed, check: _check, ...admission } = verifiedAdmission(code, project, issuer);
  if (!managed) throw new Error("owner must approve an explicit managed scope");
  if (!managed.actions.includes(action)) throw new Error(`managed scope does not permit ${action}`);
  currentManagedScope(code, managed);
  return { code, project, ...admission, ...managed };
}
