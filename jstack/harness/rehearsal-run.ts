import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { renderPage } from "../../packages/design/kit/page.ts";
export type RehearsalRun = {
  root: string; code: string; plans: string; home: string; keys: string; socket: string;
  bun: string; tmux: string; sourceCode: string; sourcePlans: string; codeRef: string;
  plansRef: string; codeRevision: string; plansRevision: string; liveHome: string;
};

type StepOptions = { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number };
export type RehearsalStep = (name: string, command: string, argv: string[], options?: StepOptions) => Promise<string>;

export class RehearsalFailure extends Error {
  readonly step: string;
  readonly command: readonly string[];
  readonly output: string;
  readonly status: "failed" | "timed-out";
  readonly next: string | undefined;

  constructor(step: string, command: readonly string[], output: string, status: "failed" | "timed-out" = "failed", next?: string) {
    super(`${step}: ${output.trim()}`);
    this.step = step;
    this.command = command;
    this.output = output;
    this.status = status;
    this.next = next;
  }
}

type Operation = {
  caller: string;
  route: string;
  request?: { request?: string; operation?: string; phase?: string; card?: string };
  outcome?: { status: string; code?: string; reason?: string; next?: string };
};

export function firstBrokerFailure(records: readonly Operation[]): RehearsalFailure | undefined {
  for (const { caller, route, request, outcome } of records) {
    if (caller !== "chiperus" || !outcome || !["refused", "blocked", "failed", "interrupted"].includes(outcome.status)) continue;
    // Chiperus's host accepts a conflicting replay only when a different request already closed this exact row.
    if (route === "trail_append" && outcome.code === "conflict" && request?.phase === "result" && records.some(other =>
      other.caller === caller && other.route === route && other.outcome?.status === "done" &&
      other.request?.request !== request.request && other.request?.operation === request.operation &&
      other.request?.phase === request.phase && other.request?.card === request.card)) continue;
    return new RehearsalFailure(`Chiperus ${route}`, [route], outcome.reason ?? JSON.stringify(outcome), "failed", outcome.next);
  }
}

export function within(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Resolve the parent before creating anything; never create a run inside a live checkout. */
export function rehearsalParent(candidate: string, sources: readonly string[]): string {
  const parent = fs.realpathSync(candidate);
  if (!fs.statSync(parent).isDirectory() || sources.some(source => within(parent, source))) {
    throw new RehearsalFailure("Choose a disposable folder", ["realpath", candidate], "The rehearsal folder cannot be inside a live checkout.");
  }
  const uid = process.getuid?.();
  for (let dir = parent; ; dir = path.dirname(dir)) {
    const stat = fs.statSync(dir);
    if ((stat.uid !== uid && stat.uid !== 0) || (stat.mode & 0o022)) {
      throw new RehearsalFailure("Choose a disposable folder", ["stat", dir], `${dir} is not trusted by the installed broker. Use a folder that other users cannot write to.`);
    }
    if (dir === path.dirname(dir)) break;
  }
  return parent;
}

const cleanEnv: NodeJS.ProcessEnv = {
  PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: "test", HOME: "/nonexistent",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
};

export const rehearsalStep: RehearsalStep = (name, command, argv, options = {}) => {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const child = spawn(command, argv, { cwd: options.cwd, env: options.env ?? cleanEnv, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  const out: Buffer[] = [], err: Buffer[] = [];
  let timedOut = false, error: Error | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") error = e as Error; }
  }, options.timeout ?? 20_000);
  child.stdout.on("data", (b: Buffer) => out.push(b));
  child.stderr.on("data", (b: Buffer) => err.push(b));
  child.once("error", e => { error = e; });
  child.stdin.on("error", e => { if ((e as NodeJS.ErrnoException).code !== "EPIPE") error = e; });
  child.stdin.end(options.input);
  child.once("close", (exit, signal) => {
    clearTimeout(timer);
    const stdout = Buffer.concat(out).toString();
    if (!timedOut && !error && exit === 0) { resolve(stdout); return; }
    const output = stdout + Buffer.concat(err).toString();
    reject(new RehearsalFailure(name, [command, ...argv], output || error?.message || `Exited ${signal ?? exit}`, timedOut ? "timed-out" : "failed"));
  });
  return promise;
};

function html(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const REHEARSAL_LIMITS = "Uses a debug Chipolata build, a go test -c fixture broker, pre-created owned slice folders, file-backed keys, and no Play Pen.";

export interface LiveManifest {
  capturedAt: string;
  codeStatusSha256: string;
  codeRefsSha256: string;
  plansStatusSha256: string;
  plansRefsSha256: string;
  liveOwnerPubSha256: string | null;
  watchedRoots: string[];
  markerFile: string;
}

export interface LiveIsolationDetails {
  liveCodeStatusUnchanged: true;
  liveCodeRefsUnchanged: true;
  livePlansStatusUnchanged: true;
  livePlansRefsUnchanged: true;
  differentOwnerKey: true;
  watchedRootsUnchanged: true;
  watchedRoots: string[];
  keychainNote: string;
}

const sha256Text = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const manifestFile = (run: Pick<RehearsalRun, "root">) => path.join(run.root, "records", "live-manifest.json");

async function gitDigest(step: RehearsalStep, label: string, cwd: string, argv: string[]): Promise<string> {
  return sha256Text(await step(label, "/usr/bin/git", ["-C", cwd, "--no-optional-locks", ...argv]));
}

async function gitCommonDir(step: RehearsalStep, cwd: string): Promise<string> {
  const dir = (await step("Resolve live Git directory without writing", "/usr/bin/git", ["-C", cwd, "rev-parse", "--git-common-dir"])).trim();
  return fs.realpathSync(path.resolve(cwd, dir));
}

/** Snapshot live checkout and watched runtime roots before the clone is prepared (R-JSTK-55). */
export async function captureLiveManifest(
  run: Pick<RehearsalRun, "root" | "sourceCode" | "sourcePlans" | "liveHome">,
  step: RehearsalStep,
): Promise<LiveManifest> {
  const [codeGit, plansGit, codeStatusSha256, codeRefsSha256, plansStatusSha256, plansRefsSha256] = await Promise.all([
    gitCommonDir(step, run.sourceCode),
    gitCommonDir(step, run.sourcePlans),
    gitDigest(step, "Snapshot live code status", run.sourceCode, ["status", "--porcelain"]),
    gitDigest(step, "Snapshot live code refs", run.sourceCode, ["for-each-ref"]),
    gitDigest(step, "Snapshot live Plans status", run.sourcePlans, ["status", "--porcelain"]),
    gitDigest(step, "Snapshot live Plans refs", run.sourcePlans, ["for-each-ref"]),
  ]);
  const livePubPath = path.join(codeGit, "jstack", "owner.pub");
  const liveOwnerPubSha256 = fs.existsSync(livePubPath) ? sha256Text(fs.readFileSync(livePubPath, "utf8").trim()) : null;
  const candidates = [
    path.join(codeGit, "jstack"),
    path.join(plansGit, "jstack"),
    path.join(run.sourcePlans, ".plans"),
    path.join(run.sourceCode, ".scratch", "dash"),
    path.join(run.liveHome, "Library", "Application Support", "jstack"),
    path.join(run.liveHome, "Library", "Application Support", "node-terminal", "canvas-control"),
    path.join(run.liveHome, ".chipolata"),
  ];
  const watchedRoots = candidates.filter(dir => fs.existsSync(dir)).map(dir => fs.realpathSync(dir));
  const recordsDir = path.join(run.root, "records");
  fs.mkdirSync(recordsDir, { recursive: true, mode: 0o700 });
  const markerFile = path.join(recordsDir, "live-marker");
  fs.writeFileSync(markerFile, `${new Date().toISOString()}\n`, { mode: 0o600 });
  const manifest: LiveManifest = {
    capturedAt: new Date().toISOString(),
    codeStatusSha256,
    codeRefsSha256,
    plansStatusSha256,
    plansRefsSha256,
    liveOwnerPubSha256,
    watchedRoots,
    markerFile,
  };
  fs.writeFileSync(manifestFile(run), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return manifest;
}

export function readLiveManifest(run: Pick<RehearsalRun, "root">): LiveManifest {
  const file = manifestFile(run);
  if (!fs.existsSync(file)) {
    throw new RehearsalFailure("Check live kitchen manifest", ["read", file], "Missing pre-run live manifest; start a fresh rehearsal.");
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as LiveManifest;
}

/** Verify live checkouts, watched directories and owner key stayed isolated (R-JSTK-55; never runs macOS security CLI). */
export async function verifyLiveManifest(
  run: Pick<RehearsalRun, "root" | "code" | "sourceCode" | "sourcePlans">,
  step: RehearsalStep,
  manifest: LiveManifest,
): Promise<LiveIsolationDetails> {
  const [codeStatus, codeRefs, plansStatus, plansRefs] = await Promise.all([
    gitDigest(step, "Verify live code status unchanged", run.sourceCode, ["status", "--porcelain"]),
    gitDigest(step, "Verify live code refs unchanged", run.sourceCode, ["for-each-ref"]),
    gitDigest(step, "Verify live Plans status unchanged", run.sourcePlans, ["status", "--porcelain"]),
    gitDigest(step, "Verify live Plans refs unchanged", run.sourcePlans, ["for-each-ref"]),
  ]);
  if (codeStatus !== manifest.codeStatusSha256) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["/usr/bin/git", "-C", run.sourceCode, "status", "--porcelain"], "Live code working tree status changed during the rehearsal.");
  }
  if (codeRefs !== manifest.codeRefsSha256) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["/usr/bin/git", "-C", run.sourceCode, "for-each-ref"], "Live code Git refs changed during the rehearsal.");
  }
  if (plansStatus !== manifest.plansStatusSha256) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["/usr/bin/git", "-C", run.sourcePlans, "status", "--porcelain"], "Live Plans working tree status changed during the rehearsal.");
  }
  if (plansRefs !== manifest.plansRefsSha256) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["/usr/bin/git", "-C", run.sourcePlans, "for-each-ref"], "Live Plans Git refs changed during the rehearsal.");
  }
  const clonePubPath = path.join(run.code, ".git", "jstack", "owner.pub");
  if (!fs.existsSync(clonePubPath)) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["read", clonePubPath], "The disposable clone has no owner.pub.");
  }
  const clonePubHash = sha256Text(fs.readFileSync(clonePubPath, "utf8").trim());
  if (manifest.liveOwnerPubSha256 && clonePubHash === manifest.liveOwnerPubSha256) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["compare", clonePubPath], "The disposable clone shares the live kitchen's owner.pub.");
  }
  const dashDir = path.join(run.sourceCode, ".scratch", "dash");
  const dashRoot = fs.existsSync(dashDir) ? fs.realpathSync(dashDir) : null;
  const touched: string[] = [];
  for (const dir of manifest.watchedRoots) {
    if (!fs.existsSync(dir)) {
      touched.push(`removed: ${dir}`);
      continue;
    }
    // The live display's idle sampler appends hourly points to .scratch/dash/history while the server runs.
    const args = dir === dashRoot
      ? [dir, "-path", path.join(dir, "history"), "-prune", "-o", "-newer", manifest.markerFile, "-print"]
      : [dir, "-newer", manifest.markerFile, "-print"];
    const found = (await step(`Check live directory ${dir}`, "/usr/bin/find", args, { timeout: 15_000 })).trim();
    if (found) touched.push(...found.split("\n").slice(0, 20));
  }
  if (touched.length > 0) {
    throw new RehearsalFailure("Verify live kitchen stayed untouched", ["/usr/bin/find", "-newer", manifest.markerFile], `Live paths changed during the rehearsal:\n${touched.join("\n")}`);
  }
  return {
    liveCodeStatusUnchanged: true,
    liveCodeRefsUnchanged: true,
    livePlansStatusUnchanged: true,
    livePlansRefsUnchanged: true,
    differentOwnerKey: true,
    watchedRootsUnchanged: true,
    watchedRoots: manifest.watchedRoots,
    keychainNote: "File-backed private signing seam (owner.seed and CHIPOLATA_TEST_KEYCHAIN inside the run folder); macOS security CLI not invoked.",
  };
}

export type RehearsalReport = { ok: true; result: object } | { ok: false; failure: RehearsalFailure };

const mdCell = (value: unknown) => String(value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");

function reportMarkdown(report: RehearsalReport, headline: string, detail: string): string {
  const lines = [
    "---",
    "title: Rehearsal report",
    "swipe: report",
    `summary: ${JSON.stringify(headline)}`,
    "---",
    "",
    detail,
  ];
  if (!report.ok) {
    const cmd = report.failure.command.join(" ");
    lines.push(
      "",
      "## What ==stopped==",
      "",
      `- **Step:** ${report.failure.step}`,
      `- **Status:** ${report.failure.status}`,
      ...(cmd ? [`- **Command:** \`${cmd}\``] : []),
      "",
      `<pre><code>${html(report.failure.output)}</code></pre>`,
    );
  } else {
    const r = report.result as Record<string, any>;
    if (typeof r.limits === "string" && r.limits) {
      lines.push("", `**What this pass does not show:** ${r.limits}`);
    }
    if (Array.isArray(r.cards) && r.cards.length > 0) {
      lines.push("", "## ==Cards==", "", "| Card | Moves | Writer | Reviewer | Landed |", "|---|---|---|---|---|");
      for (const c of r.cards) {
        const first = c.moves?.[0], last = c.moves?.at(-1);
        const span = first && last ? `${first.lane} to ${last.lane} (${first.at} to ${last.at})` : String(c.lane ?? "");
        lines.push(`| ${mdCell(`${c.title} (${c.id})`)} | ${mdCell(span)} | PID ${mdCell(c.writerPid)} | PID ${mdCell(c.reviewerPid)} | \`${mdCell(String(c.landed ?? "").slice(0, 7))}\` |`);
      }
    }
    if (r.recovery && typeof r.recovery === "object") {
      const rec = r.recovery;
      lines.push(
        "",
        "## Rust ==recovery==",
        "",
        `- **Stopped:** ${rec.point} (${rec.signal}, PID ${rec.pid}, ${rec.at})`,
        `- **Kept commit:** \`${rec.commit}\``,
        `- **Resumed cook:** \`${rec.resumedAllocation}\``,
        `- **First check:** ${rec.firstCheck?.outcome} (exit ${rec.firstCheck?.status}, ${rec.firstCheck?.at}): \`${String(rec.firstCheck?.output ?? "").trim()}\``,
      );
    }
    if (r.isolation && typeof r.isolation === "object") {
      const iso = r.isolation;
      const roots = Array.isArray(iso.watchedRoots) ? iso.watchedRoots.length : 0;
      const liveClean = iso.liveCodeTipUnchanged && iso.livePlansTipUnchanged && iso.liveCodeStatusUnchanged && iso.livePlansStatusUnchanged;
      lines.push(
        "",
        "## Live ==isolation==",
        "",
        `- Separate kitchen (\`${r.kitchen ?? ""}\`), no Git remotes (${iso.noRemotes ? "confirmed" : "no"}), distinct owner key (${iso.differentOwnerKey ? "confirmed" : "no"}).`,
        `- Live code and Plans tips, working trees and refs unchanged (${liveClean ? "confirmed" : "no"}).`,
        `- ${roots} watched live directories unchanged (${iso.watchedRootsUnchanged ? "confirmed" : "no"}).`,
        ...(iso.keychainNote ? [`- ${iso.keychainNote}`] : []),
      );
    }
    lines.push(
      "",
      "## Full ==evidence==",
      "",
      "<details>",
      "<summary>Show raw JSON</summary>",
      "",
      `<pre><code>${html(JSON.stringify(r, null, 2))}</code></pre>`,
      "",
      "</details>",
    );
  }
  lines.push("", "[rehearsal-report.json](rehearsal-report.json)", "");
  return lines.join("\n");
}

/** Render a rehearsal report as a self-contained Sketchbook HTML page via packages/design/kit/page.ts. */
export function renderRehearsalHtml(report: RehearsalReport, base: string): string {
  const headline = report.ok ? "3 of 3 Done, 1 recovery" : `Stopped at ${report.failure.step}`;
  const detail = report.ok ? "No action needed for this run. Read the evidence before signing the look check."
    : report.failure.next ?? "Read the first failure below before retrying.";
  return renderPage(reportMarkdown(report, headline, detail), { base, title: `Rehearsal · ${headline}` });
}

/** One report for the run. A failed step rejects the sequence, not just its own line. */
export async function rehearsalReport(root: string, perform: (step: RehearsalStep) => Promise<object>): Promise<RehearsalReport> {
  let report: RehearsalReport;
  try { report = { ok: true, result: await perform(rehearsalStep) }; }
  catch (error) {
    const failure = error instanceof RehearsalFailure ? error : new RehearsalFailure("Verify the rehearsal", [], String(error));
    report = { ok: false, failure };
  }
  const headline = report.ok ? "3 of 3 Done, 1 recovery" : `Stopped at ${report.failure.step}`;
  fs.writeFileSync(path.join(root, "rehearsal-report.json"), JSON.stringify({ headline, ...report }, null, 2) + "\n", { mode: 0o600 });
  fs.writeFileSync(path.join(root, "rehearsal-report.html"), renderRehearsalHtml(report, root), { mode: 0o600 });
  return report;
}
