import { spawnSync } from "node:child_process";
import { readSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { isOwner } from "../dashboard/core/cards/proof.ts";
import { readDeck } from "../dashboard/core/cards/deck.ts";
import { managedCardsGet } from "../dashboard/core/cards/managed-read.ts";
import { OWNER_HEADER } from "../dashboard/core/writes.ts";
import { admitManaged, managedProject } from "../executive-chef/spec-card-admission.ts";
import { legacyLandingRefusal, managedDestinationStatus } from "./legacy-destination.ts";
import { planManagedPublication, proveManagedPublication } from "../executive-chef/spec-card-publish.ts";
import { kitchenReport, push, Refused, trailScope } from "../executive-chef/chiperus.ts";

type Checkout = { code: string; issuer: string };
type Routes = { selected: Checkout; installed: Checkout[] };

function readOwnerFrame(): string {
  const frame = Buffer.alloc(64);
  try {
    for (let offset = 0; offset < frame.length;) {
      const n = readSync(0, frame, offset, frame.length - offset, null);
      if (n === 0) throw new Error("a complete owner proof is required");
      offset += n;
    }
    return frame.toString("utf8");
  } finally {
    frame.fill(0);
  }
}

function installedBinding(project: string, routes: Routes) {
  const binding = managedProject(routes.selected.code, project, routes.selected.issuer);
  const identity = statSync(path.join(binding.plans, ".git"), { bigint: true });
  for (const row of routes.installed) {
    if (row.code === binding.code) continue;
    let alternate;
    try { alternate = managedProject(row.code, project, row.issuer); } catch { continue; }
    const other = statSync(path.join(alternate.plans, ".git"), { bigint: true });
    if (other.dev === identity.dev && other.ino === identity.ino) throw new Error("more than one installed checkout owns this project namespace");
  }
  return binding;
}

function read(project: string, raw: string) {
  const routes: Routes = JSON.parse(raw);
  const binding = installedBinding(project, routes);
  if (!isOwner(binding.plans, readOwnerFrame())) throw new Error("the plans checkout owner key is required");
  const cards = `.plans/${binding.project}/cards/*.md`;
  const ran = spawnSync("/usr/bin/find", [".plans", "-mindepth", "3", "-maxdepth", "3", "-type", "f", "-path", cards,
    "-exec", "/usr/bin/grep", "-H", "--null", "-z", "", "{}", "+"], { cwd: binding.plans, encoding: "utf8", timeout: 5_000, maxBuffer: 4 << 20 });
  if (ran.error || ran.status !== 0) throw new Error("could not read the signed plans namespace");
  const deck = readDeck({ done: true, code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr, at: 0 });
  if (!deck.ok) throw new Error(deck.why);
  console.log(JSON.stringify({ project: binding.project, cards: deck.cards, problems: deck.problems }));
}

function readJSON(limit: number) {
  const data = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < data.length) {
    const n = readSync(0, data, size, data.length - size, null);
    if (n === 0) break;
    size += n;
  }
  if (size === data.length) throw new Error(`Request exceeds ${limit} bytes`);
  return JSON.parse(data.toString("utf8", 0, size));
}

async function publication(verb: string, project: string, raw: string, base?: string, tree?: string) {
  const routes: Routes = JSON.parse(raw);
  if (verb === "publish-admit") installedBinding(project, routes);
  const scope = admitManaged(routes.selected.code, project, "publish", routes.selected.issuer);
  if (verb === "publish-admit" && base) console.log(JSON.stringify({ scope, destination: managedDestinationStatus(scope.plans, base) }));
  else if (verb === "publish-plan" && base) {
    const next = await planManagedPublication(scope, readJSON(65536), base);
    console.log(JSON.stringify({ scope, next }));
  } else if (verb === "publish-prove" && base && tree) {
    console.log(JSON.stringify({ scope, proof: proveManagedPublication(scope, base, tree, readJSON(128 << 10)) }));
  } else throw new Error("Missing installed publication state");
}

function serve(registration: string, project: string, port: string, launcher: string) {
  const get = managedCardsGet(registration, project, launcher);
  const server = createServer(async (request, response) => {
    if (request.method !== "GET" || request.url?.split("?", 1)[0] !== "/api/private-cards") {
      response.writeHead(404, { "Cache-Control": "no-store" }).end();
      return;
    }
    const proof = request.headers[OWNER_HEADER];
    const result = await get(new Request("http://127.0.0.1/api/private-cards", { headers: typeof proof === "string" ? { [OWNER_HEADER]: proof } : {} }));
    response.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
  });
  server.listen(Number(port), "127.0.0.1", () => console.log(JSON.stringify(server.address())));
}

/** Chiperus's reads for the broker's __project-chef routes: one JSON answer, or a refusal with its next step. */
async function chef(verb: string, raw: string, sessions?: string) {
  const routes: Routes = JSON.parse(raw);
  const code = routes.selected.code;
  const bind = (project: string) => installedBinding(project, routes);
  try {
    const answer = verb === "chef-kitchen" ? kitchenReport(code, bind)
      : verb === "chef-trail" ? trailScope(code, bind)
      : verb === "chef-push" && sessions ? await push(code, sessions)
      : null;
    if (!answer) throw new Error("Missing installed chef state");
    console.log(JSON.stringify(answer));
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.log(JSON.stringify({ status: "refused", code: e.code, reason: e.message, next: e.next }));
    process.exitCode = 3;
  }
}

const [verb, ...args] = process.argv.slice(2);
try {
  if (verb === "read" && args.length === 2) read(args[0]!, args[1]!);
  else if (verb === "destination" && args.length === 2) {
    console.log(JSON.stringify(managedDestinationStatus(args[0]!, args[1]!)));
  }
  else if (verb === "legacy-destination" && args.length === 3) {
    console.log(JSON.stringify({ refusal: legacyLandingRefusal(args[0]!, args[1]!, args[2]!) }));
  }
  else if (verb === "publish-input" && args.length === 0) console.log(JSON.stringify(readJSON(65536)));
  else if (verb === "publish-admit" || verb === "publish-plan" || verb === "publish-prove") {
    await publication(verb, args[0]!, args[1]!, args[2], args[3]);
  } else if (verb?.startsWith("chef-") && (args.length === 1 || args.length === 2)) await chef(verb, args[0]!, args[1]);
  else if (verb === "orders-yaml" && args.length === 0) {
    try { console.log(JSON.stringify({ value: parseYaml(readJSON(128 << 10)) })); }
    catch (error) { console.log(JSON.stringify({ error: error instanceof Error ? error.message : "Invalid front matter" })); }
  } else if (verb === "serve" && args.length === 4) serve(args[0]!, args[1]!, args[2]!, args[3]!);
  else throw new Error("use the installed project launcher");
} catch (error) {
  console.error(/^(publish|chef)-/.test(verb ?? "") && error instanceof Error ? error.message : "jstack project read: owner approval or installed project routing could not be verified");
  process.exitCode = 3;
}
