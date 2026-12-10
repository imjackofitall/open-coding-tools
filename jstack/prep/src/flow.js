// The run (plan §4): the checks, the checkout, the kitchen and its probes, the run sheet, then each step's real
// commands, stopping at the first that fails. Emits events; draws nothing.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { checkoutApproval } from "./approval.js";
import { IGNORED, localConfig, Manifest, openRun, prepDir, sha, stamp, WATCH, writeState } from "./manifest.js";
import * as P from "./probes.js";
import { capture, Log, Runner, shq } from "./run.js";
import {
  AREA, areaReadme, commands, FIRST_CARD, firstCard, ignoreLine, KITCHEN, kitchenConfig, knownFix, MODULES, plist, SHARED,
  smokePayload, WORKSHOP, workshop, WRITES,
} from "./steps.js";

export const OCT = fs.realpathSync(path.resolve(import.meta.dirname, "..", "..", ".."));

/** Stops the run at the current step. exit: prep's exit code. info: the failed event's fields. */
class Fail {
  constructor(exit, info) {
    this.exit = exit;
    this.info = info;
  }
}
class Stopped {}

const yesNo = [{ value: true, label: "yes" }, { value: false, label: "no" }];
const posix = (p) => p.split(path.sep).join("/");

export class Run {
  n = 0;
  repo = null;
  route = null;
  manifest = null;
  interrupted = false;
  mac = process.platform === "darwin";

  constructor(flags, events, { oct = OCT, cwd = process.cwd() } = {}) {
    this.flags = flags;
    this.events = events;
    this.oct = oct;
    this.cwd = cwd;
    this.id = stamp();
    this.log = new Log();
    this.runner = new Runner(events, this.log);
  }

  /** Ctrl-C. True when a command was running and is being stopped; false when nothing runs. */
  interrupt() {
    this.interrupted = true;
    if (!this.runner.live.size) return false;
    this.runner.stop();
    return true;
  }

  async go() {
    try {
      return await this.#go();
    } catch (e) {
      if (e instanceof Fail) return this.#failed(e);
      if (e instanceof Stopped) return this.#stopped();
      throw e;
    }
  }

  // The step machinery.

  get table() {
    return this.route === "workshop" ? WORKSHOP : KITCHEN;
  }

  #meta(n) {
    return this.table.find((s) => s.n === n);
  }

  #step(n, extra = {}) {
    this.n = n;
    this.t0 = Date.now();
    this.ran = [];
    const { name, title } = this.#meta(n);
    this.events.emit({ type: "step", n, name, title, ...extra });
  }

  async #record(state, summary) {
    const { name } = this.#meta(this.n);
    await this.manifest?.step({ n: this.n, name, state, ms: Date.now() - this.t0, summary, commands: this.ran });
  }

  async #done(summary) {
    this.events.emit({ type: "done", n: this.n, ms: Date.now() - this.t0, summary });
    await this.#record("done", summary);
  }

  async #skip(n, why) {
    this.#step(n);
    this.events.emit({ type: "skipped", n, why });
    await this.#record("skipped", why);
  }

  #note(text, level = "info") {
    this.events.emit({ type: "note", n: this.n || undefined, level, text });
  }

  async #sh(argv, opts = {}) {
    const { name } = this.#meta(this.n);
    const r = await this.runner.run(this.n, `${this.n}-${name}.log`, argv, { cwd: this.repo ?? this.oct, ...opts });
    this.ran.push({ cmd: r.cmd, exit: r.exit, ms: r.ms });
    if (this.interrupted) {
      this.stoppedCmd = r.cmd;
      throw new Stopped();
    }
    return r;
  }

  async #requireApproval() {
    const approval = await checkoutApproval(this.repo, this.approval);
    if (approval.exit) throw new Fail(approval.exit, approval);
  }

  async #write(argv, opts) {
    await this.#requireApproval();
    return this.#must(await this.#sh(argv, opts));
  }

  /** A command that must exit 0, else the run stops here with the command's own fix. */
  #must(r) {
    if (r.exit === 0) return r;
    const env = P.envelope(r.out);
    const e = env?.errors?.[0];
    // jstack and dash print the error, then its `fix:` line: the error is the line before the last fix, so a
    // warning printed earlier (npm's, say) never stands in for it.
    const all = `${r.err}\n${r.out}`.split("\n").map((l) => l.trim()).filter(Boolean);
    const at = all.findLastIndex((l) => l.startsWith("fix:"));
    const said = at > 0 && !all[at - 1].startsWith("fix:") ? all[at - 1] : all.find((l) => !l.startsWith("fix:"));
    throw new Fail(1, {
      exit: r.exit,
      cmd: r.cmd,
      code: e?.code ?? null,
      message: e?.message ?? said ?? `exited ${r.exit}`,
      fix: e?.fix ?? P.fixIn(`${r.err}\n${r.out}`),
    });
  }

  async #failed(e) {
    const { name } = this.#meta(this.n || 1);
    const log = this.log.where(`${this.n}-${name}.log`);
    this.events.emit({ type: "failed", n: this.n, cmd: null, code: null, fix: null, log, ...e.info });
    await this.#record("failed", e.info.message);
    await this.#offerFix(e.info);
    return this.#end(e.exit, `step ${this.n} failed: ${e.info.message}`);
  }

  /** Asks to run the failure's fix when it's one prep knows (FIXES in steps.js). Any other fix is only printed. */
  async #offerFix(info) {
    const argv = this.repo && !this.flags.dryRun ? knownFix(info, this.repo) : null;
    if (!argv) return;
    if (!(await this.events.ask({ id: "fix", n: this.n, text: `Run the fix, ${info.fix}?`, choices: yesNo, default: false }))) return;
    try {
      if (this.route === "kitchen") await this.#requireApproval();
      const r = await this.#sh(argv);
      this.#note(r.exit === 0 ? "the fix ran. Run prep again to carry on" : `the fix exited ${r.exit}`, r.exit === 0 ? "info" : "warn");
    } catch (e) {
      if (e instanceof Fail) return this.#note(e.info.message, "warn");
      if (!(e instanceof Stopped)) throw e;
      this.#note("the fix was stopped by you", "warn");
    }
  }

  async #stopped() {
    const d = new Date();
    const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    this.events.emit({ type: "stopped", n: this.n, cmd: this.stoppedCmd, time });
    await this.#record("stopped", `stopped by you at ${time}`);
    return this.#end(1, `step ${this.n} stopped by you at ${time}`);
  }

  #end(exit, summary) {
    this.manifest?.set({ exit, finishedAt: new Date().toISOString() });
    this.events.emit({ type: "end", exit, summary, run: this.manifest?.file ?? null });
    return exit;
  }

  // The run.

  async #go() {
    const { flags } = this;
    const cwdTop = await P.toplevel(this.cwd);
    this.cwdTop = cwdTop;
    if (flags.repo) this.early = await P.toplevel(path.resolve(this.cwd, flags.repo));
    else if (cwdTop && cwdTop !== this.oct) this.early = cwdTop;
    if (this.early) this.route = this.early === this.oct ? "workshop" : "kitchen";
    this.events.emit({
      type: "begin",
      route: this.route,
      oct: this.oct,
      dryRun: Boolean(flags.dryRun),
      steps: this.table.map(({ n, name, title }) => ({ n, name, title })),
    });
    await this.#checks();
    await this.#checkout();
    await this.#kitchen();
    return this.route === "workshop" ? this.#workshop() : this.#kitchenRun();
  }

  async #checks() {
    this.#step(1);
    const by = await this.#tools(P.TOOLS.filter((t) => !t.mac || this.mac));
    if (!this.mac) this.#note(`${by.uname.out.trim()}: the display steps are macOS only`, "warn");
    await this.#done("all found");
  }

  async #tools(tools) {
    // One after another, so each version sits under its own command; together they take well under a second.
    const got = [];
    for (const t of tools) got.push({ t, r: await this.#sh(t.argv, { cwd: this.cwd }) });
    const by = Object.fromEntries(got.map(({ t, r }) => [t.tool, r]));
    if (by.uid?.out.trim() === "0") {
      throw new Fail(3, { exit: 0, cmd: "id -u", message: "prep never runs as root. Run it as yourself." });
    }
    const missing = [];
    for (const { t, r } of got) {
      if (!t.need) continue;
      const v = P.versionOf(r.out);
      if (r.exit !== 0) missing.push({ what: `${t.tool} missing (for ${t.need})`, fix: P.installLine(t) });
      else if (t.min && Number(v.split(".")[0]) < t.min) missing.push({ what: `${t.tool} too old: ${v}, needs ${t.min}`, fix: P.installLine(t) });
    }
    if (missing.length) {
      for (const m of missing.slice(1)) this.#note(`${m.what}: ${m.fix}`, "warn");
      const { what, fix } = missing[0];
      throw new Fail(2, { exit: 127, cmd: what.split(" ")[0], message: what, fix });
    }
    return by;
  }

  #jstackDirty() {
    return new Fail(3, {
      exit: 3,
      cmd: `git -C ${this.oct} status --porcelain`,
      code: "jstack-uncommitted",
      message: `the checkout has uncommitted changes in jstack's shared parts, which sync would refuse: ${this.dirtyJstack.join(", ")}`,
      fix: `git -C ${this.oct} status --short`,
    });
  }

  // Requirement: PREP-4 A kitchen run stops before it writes anything when the checkout's packages aren't installed
  // Step 6 makes the first card through the checkout's card library, so step 2 MUST refuse a checkout that can't load
  // it, dry run or not, and name the checkout's frozen install (fault T3-5).
  // Relied on: PREP-4 a checkout without its packages stops at step 2 before anything is written
  /** True when the checkout's card library loads: step 6 makes the first card through it, and it needs the
   *  checkout's packages. */
  #library() {
    try {
      createRequire(path.join(this.oct, "jstack/dashboard/core/cards/card.ts")).resolve("yaml");
      return true;
    } catch {
      return false;
    }
  }

  #noLibrary() {
    return new Fail(2, {
      exit: 2,
      cmd: shq(commands({ j: path.join(this.oct, "jstack") }).firstCard),
      code: "checkout-not-installed",
      message: "the checkout's card library can't load: its packages aren't installed, and step 6 needs them",
      fix: `${shq(["cd", this.oct])} && ${shq(workshop.install)}`,
    });
  }

  async #checkout() {
    this.#step(2);
    const g = (...a) => ["git", "-C", this.oct, ...a];
    const head = await this.#sh(g("rev-parse", "--short", "HEAD"));
    this.dirtyJstack = [];
    if (head.exit !== 0) {
      this.#note("the checkout isn't a git repo, so there is nothing to check");
      return this.#done("not a git checkout");
    }
    const sha = head.out.trim();
    const dirty = await this.#sh(g("--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", ...SHARED));
    const remote = await this.#sh(g("branch", "-r", "--contains", "HEAD"));
    this.dirtyJstack = dirty.out.split("\n").filter(Boolean).map((l) => l.slice(3));
    const on = remote.out.split("\n").map((l) => l.trim()).filter((l) => l && !l.includes("->"))[0];
    if (!on) this.#note(`not pushed: ${sha} isn't on any remote branch, as of your last fetch`, "warn");
    this.noLibrary = !this.#library();
    if (this.dirtyJstack.length && this.route === "kitchen") throw this.#jstackDirty();
    if (this.noLibrary && this.route === "kitchen") throw this.#noLibrary();
    await this.#done(`${sha} ${on ? `on ${on}` : "not pushed"}`);
  }

  async #kitchen() {
    this.#step(3);
    const { flags } = this;
    const top = (dir) => this.#sh(["git", "-C", dir, "rev-parse", "--show-toplevel"]);
    let repo;
    if (flags.repo || this.early) {
      const dir = flags.repo ? path.resolve(this.cwd, flags.repo) : this.early;
      const r = await top(dir);
      if (r.exit !== 0) throw new Fail(2, { exit: r.exit, cmd: r.cmd, message: `${dir} is not a git repo, and undo leans on git`, fix: `git -C ${dir} init` });
      repo = fs.realpathSync(r.out.trim());
    } else {
      const choices = [];
      if (this.cwdTop === this.oct) choices.push({ value: this.oct, label: `${this.oct}: the checkout itself (the workshop route)` });
      for (const s of P.siblings(this.oct)) choices.push({ value: s.dir, label: `${s.dir}  ${s.version ? `set up · ${s.version}` : "not set up"}` });
      if (this.events.yes) {
        throw new Fail(2, {
          exit: 2,
          cmd: "prep",
          message: "no kitchen: run prep from the kitchen's root, or name it",
          fix: `${path.join(this.oct, "jstack", "prep", "prep")} --repo <path>`,
        });
      }
      const answer = await this.events.ask({ id: "repo", n: 3, text: "Which repo is the kitchen? Pick one, or type a path", choices, default: choices[0]?.value ?? null, free: true });
      const r = await top(path.resolve(this.cwd, String(answer ?? ".")));
      if (r.exit !== 0) throw new Fail(2, { exit: r.exit, cmd: r.cmd, message: `${answer} is not a git repo`, fix: `git -C ${answer} init` });
      repo = fs.realpathSync(r.out.trim());
    }
    this.repo = repo;
    this.route = repo === this.oct ? "workshop" : "kitchen";
    if (this.route === "workshop") return this.#done(`${repo}, the checkout itself: the workshop route`);
    if (this.dirtyJstack.length) throw this.#jstackDirty();
    if (this.noLibrary) throw this.#noLibrary();

    // Every probe in §10, then the choices, then the sheet.
    this.j = posix(path.relative(repo, path.join(this.oct, "jstack"))) || ".";
    const f = (this.facts = await P.probeKitchen(repo, this.j, this.mac));
    const st = (this.st = P.states(f, this.mac));
    if (!f.hasConfig) {
      const chef = (await capture(["git", "-C", repo, "config", "user.name"])).out.trim() || "the chef";
      this.card = {
        name: await this.events.ask({ id: "name", n: 8, text: "Kitchen name (it also names the LaunchAgent and the owner key's account)", default: path.basename(repo) }),
        chef: await this.events.ask({ id: "chef", n: 8, text: "Chef", default: chef }),
        port: Number(await this.events.ask({ id: "port", n: 8, text: "Port on 127.0.0.1", default: await P.freePort(3333) })),
        modules: await this.events.ask({ id: "modules", n: 8, text: "Modules (the others, such as cooks, need an adapter first: see dashboard/modules/<id>/README.md)", default: MODULES }),
      };
    } else {
      this.card = { name: f.kitchen, chef: f.card?.chef, port: f.card?.port, modules: f.card?.modules };
    }
    if (this.mac) {
      const file = plist(this.card.name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) st.login = { state: "done", why: "already on" };
      else {
        this.wantLogin = await this.events.ask({
          id: "login",
          n: 11,
          text: `Start the display at login? It writes ${file}, the one file outside the repo, and needs no sudo`,
          choices: yesNo,
          default: false,
        });
        st.login = this.wantLogin ? { state: "todo" } : { state: "skip", why: "you said no" };
      }
    }
    this.version = f.sync?.data?.version ?? f.lock?.version ?? null;
    this.plate = await P.plateable(repo);
    for (const p of WRITES.filter((p) => !this.plate.includes(p))) {
      this.#note(`this repo's git ignores ${p}, so step 12 leaves it out of the commit and it stays on this machine`, "warn");
    }
    this.work = ["sync", "team", "board", "gates", "card", "build", "key", "login"].some((k) => ["todo", "update"].includes(st[k]?.state));
    // Requirement: PREP-3 A re-run carries on a run that stopped short, and still refuses the chef's own edits
    // Uncommitted files the last open run (not undone, not committed) wrote, each still as it left them, are prep's
    // own: the run MUST carry that run on, so undo takes both back. Any other uncommitted file where prep writes MUST
    // refuse the run, naming only those files (fault T3-4).
    // Relied on: PREP-3 a run that failed part way carries on where it stopped, and undo takes both runs back
    const open = openRun(repo);
    const ours = (p) => open?.files?.[p]?.sha != null && open.files[p].sha === sha(path.join(repo, p));
    const theirs = f.dirty.filter((p) => !ours(p));
    if (this.work && theirs.length) {
      throw new Fail(3, {
        exit: 3,
        cmd: `git status --porcelain -- ${WRITES.join(" ")}`,
        message: `uncommitted changes where prep writes: ${theirs.join(", ")}. Undo couldn't tell your edit from its own, so commit or stash them first`,
        fix: `git status --short -- ${theirs.join(" ")}`,
      });
    }
    this.resume = this.work && f.dirty.some(ours) ? open : null;
    if (this.work && !flags.dryRun) {
      if (!fs.lstatSync(path.join(repo, ".git"), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Fail(3, { exit: 3, code: "checkout-approval-required", message: "set up the kitchen from its main checkout, not a linked worktree" });
      }
      const approval = await checkoutApproval(repo, this.resume ? this.resume.approval ?? null : undefined);
      if (approval.exit) throw new Fail(approval.exit, approval);
      this.approval = approval.approval;
    }
    if (this.resume) this.#note(`carrying on run ${open.id}: its files are as it left them, and prep undo takes both back`);
    const clean = this.resume ? "nothing of yours uncommitted where prep writes" : "clean where prep writes";
    await this.#done(this.work ? `${repo}, ${clean}` : `${repo}, already plated`);
    this.#sheet();
  }

  #sheet() {
    const c = commands({ j: this.j, card: this.card, version: this.version ?? "", plate: this.plate });
    const { st, facts: f } = this;
    const show = (...cmds) => cmds.filter(Boolean).map((x) => (Array.isArray(x) ? shq(x) : x.show));
    const area = !fs.existsSync(path.join(this.repo, AREA.readme));
    const cmds = {
      4: show(c.sync, c.check, !fs.existsSync(path.join(this.repo, "kitchen/invariants-baseline.json")) && c.seedBaseline),
      5: show(c.team, c.commitLearn),
      6: show(area && c.area, area && c.areaAdd, area && c.areaCommit, c.firstCard),
      7: show(c.hooks, { show: `echo '${smokePayload(this.repo)}' | bash kitchen/hooks/archive-not-delete.sh` }, c.gitHooks),
      8: show(!f.hasConfig && c.init, !f.ignored && ignoreLine(false, { scratch: !f.ignoredScratch, locks: !f.ignoredLocks })),
      9: show(c.install),
      10: show(f.running && c.stop, c.start, c.status),
      11: show(this.wantLogin && c.serviceInstall),
      12: show(c.add, c.commit),
    };
    const state = { 1: "done", 2: "done", 3: "done", 12: "todo" };
    const why = { 12: "on a key, at the end" };
    for (const s of KITCHEN.slice(3, 11)) {
      state[s.n] = st[s.name]?.state ?? "todo";
      why[s.n] = st[s.name]?.why;
    }
    this.events.emit({
      type: "sheet",
      repo: this.repo,
      version: this.version,
      kitchen: this.card.name,
      chef: this.card.chef ?? null,
      port: this.card.port ?? null,
      steps: KITCHEN.map((s) => ({
        n: s.n, name: s.name, title: s.title, state: state[s.n], cmds: cmds[s.n] ?? [], writes: s.writes,
        network: Boolean(s.network), why: why[s.n] ?? null,
      })),
    });
  }

  async #kitchenRun() {
    const { flags, facts: f, st, repo } = this;
    if (!this.work) {
      this.#note(`already plated with jstack ${this.version}`);
      if (f.dirty.length) this.#note(`not committed yet: ${shq(commands({ j: this.j, plate: this.plate }).add)} && git commit`, "warn");
      return this.#end(0, "already plated: nothing to do");
    }
    if (flags.dryRun) return this.#dry();

    if (this.resume) {
      this.manifest = Manifest.resume(repo, this.resume, WATCH.kitchen);
      this.manifest.set({ approval: this.approval, version: this.version, exit: null, finishedAt: null });
    } else {
      this.manifest = new Manifest(repo, this.id, {
        route: "kitchen", oct: this.oct, kitchen: this.card.name, version: this.version, approval: this.approval,
        displayRunning: f.running, plist: f.login, keychain: f.keychain,
      });
      await this.manifest.begin({}, IGNORED.kitchen, WATCH.kitchen);
      // A revoke that scanned before this receipt must finish before this status check can pass.
      const approval = await checkoutApproval(repo, this.approval);
      if (approval.exit) {
        fs.unlinkSync(this.manifest.file);
        this.manifest = null;
        throw new Fail(approval.exit, approval);
      }
    }
    this.log.open(path.join(prepDir(repo), "logs", this.id));
    const c = () => commands({ j: this.j, card: this.card, version: this.version ?? "", plate: this.plate });
    const has = (p) => fs.existsSync(path.join(repo, p));

    // 4: copy jstack in.
    if (st.sync.state === "done") await this.#skip(4, "already done");
    else {
      this.#step(4);
      const r = await this.#write(c().sync);
      const d = P.envelope(r.out)?.data ?? {};
      this.version = d.version ?? this.version;
      this.manifest.recordLinks(d.linked ?? []);
      this.manifest.set({ version: this.version });
      this.#must(await this.#sh(c().check));
      // A new kitchen has no invariants baseline, so every count would be over it and git's gates refuse the
      // first commit. Seed it from today's counts, as a kitchen does by hand.
      if (!has("kitchen/invariants-baseline.json")) await this.#write(c().seedBaseline);
      await this.#done(`added ${d.added?.length ?? 0}, changed ${d.changed?.length ?? 0}, removed ${d.removed?.length ?? 0}`);
    }

    // 5: the team, then how this repo commits: read off its history, and written only once the chef says yes.
    if (st.team.state === "done") await this.#skip(5, st.team.why);
    else {
      this.#step(5);
      await this.#write(c().team, { input: kitchenConfig(this.card.name) });
      const added = await this.#convention(c());
      await this.#done(`kitchen.config: [paths.shared] and [team]${added ? " and [commit]" : ""}`);
    }

    // 6: the board. Before the gates: git's card gate takes a new card only with the owner key, which step 9 makes.
    if (st.board.state === "done") await this.#skip(6, st.board.why);
    else {
      this.#step(6);
      await this.#board(c(), has);
    }

    // 7: the gates.
    if (st.gates.state === "done") await this.#skip(7, "already done");
    else {
      this.#step(7);
      this.#note("omp: not wired by prep yet: jstack has no omp bridge to point at");
      await this.#write(c().hooks);
      const payload = smokePayload(repo);
      const r = await this.#sh(c().smoke, {
        input: payload,
        env: { CLAUDE_PROJECT_DIR: repo },
        show: `echo '${payload}' | bash kitchen/hooks/archive-not-delete.sh`,
      });
      if (r.exit !== 2) {
        throw new Fail(1, { exit: r.exit, cmd: r.cmd, message: "the gate let git clean through", fix: "jq --version && bash --version" });
      }
      const keys = ["core.hooksPath", "jstack.hooks.chain"];
      const before = await Promise.all(keys.map((key) => localConfig(repo, key)));
      const g = P.envelope((await this.#write(c().gitHooks)).out)?.data ?? {};
      if (g.changed) {
        const gitHooks = this.manifest.data.gitHooks ?? {};
        const installed = [g.hooksPath, g.was ? g.chain : null];
        for (const [i, key] of keys.entries()) {
          if (installed[i] === null) continue;
          const after = await localConfig(repo, key);
          if (after === installed[i] && after !== before[i]) gitHooks[key] = { before: gitHooks[key] ? gitHooks[key].before : before[i], after };
        }
        this.manifest.set({ gitHooks });
      }
      await this.#done(`claude-code and git wired${g.was && g.changed ? `, chaining to ${g.was}` : ""}; the gate refused git clean`);
    }

    // 8: the kitchen's card.
    if (st.card.state === "done") await this.#skip(8, "already done");
    else {
      this.#step(8);
      if (!has("dashboard/dash.config.ts")) {
        await this.#write(c().init);
        this.manifest.set({ configWritten: true });
      } else this.#note("your file now: edit dashboard/dash.config.ts");
      const need = { scratch: (await this.#sh(c().checkIgnore)).exit !== 0, locks: (await this.#sh(c().checkIgnoreLocks)).exit !== 0 };
      if (need.scratch || need.locks) {
        const text = has(".gitignore") ? fs.readFileSync(path.join(repo, ".gitignore"), "utf8") : "";
        const line = ignoreLine(text.length > 0 && !text.endsWith("\n"), need);
        await this.#write(line.argv, { show: line.show });
        this.manifest.set({ ignoreAdded: true });
      }
      await this.#done(`${this.card.name}, chef ${this.card.chef ?? "?"}, port ${this.card.port ?? "?"}`);
    }

    // 9: the build.
    if (["done", "skip"].includes(st.build.state)) await this.#skip(9, st.build.why ?? "already done");
    else {
      this.#step(9);
      // Whether the owner key and its public half were there before: dash install makes them, and undo deletes each
      // only when this run did.
      const common = (await capture(["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])).out.trim();
      const priorKey = {
        keychainExisted: (await capture(c().keychain)).code === 0,
        ownerPubExisted: fs.existsSync(path.join(common, "jstack", "owner.pub")),
      };
      await this.#requireApproval();
      this.manifest.set(priorKey);
      const r = this.#must(await this.#sh(c().install, { env: { npm_config_progress: "false" } }));
      if (!has("dashboard/.next/BUILD_ID")) {
        throw new Fail(1, { exit: 0, cmd: r.cmd, message: "dash install exited 0 but there is no dashboard/.next/BUILD_ID", fix: shq(c().install) });
      }
      writeState(repo, { buildMs: r.ms });
      await this.#done(`built in ${Math.round(r.ms / 1000)} s; the owner key is sealed to this Mac's Secure Enclave`);
    }

    // 10: start the display.
    if (["done", "skip"].includes(st.key.state)) await this.#skip(10, st.key.why ?? "already done");
    else {
      this.#step(10);
      const r = await this.#write(c().start);
      this.manifest.set({ displayStarted: true });
      this.#must(await this.#sh(c().status));
      this.#note("dashboard/bin/dash open hands the owner key to the page; macOS asks you first. Prep never sees it");
      const url = r.out.match(/https?:\/\/\S+/)?.[0] ?? `http://127.0.0.1:${this.card.port}/`;
      await this.#done(`the display answers on ${url}`);
    }

    // 11: start at login.
    if (!this.mac) await this.#skip(11, "macOS only");
    else if (["done", "skip"].includes(st.login.state)) await this.#skip(11, st.login.why);
    else {
      this.#step(11);
      await this.#requireApproval();
      const file = plist(this.card.name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) await this.#done("already on");
      else {
        this.manifest.set({ loginExisted: false });
        this.#must(await this.#sh(c().serviceInstall));
        this.manifest.set({ serviceInstalled: true });
        await this.#done(`on: ${file}`);
      }
    }

    // Requirement: PREP-5 Prep's defaults commit what it wrote
    // Step 12's question SHALL default to yes, so `--yes` commits, and a run that leaves its files uncommitted MUST NOT
    // end saying plated (fault T3-6).
    // Relied on: PREP-5 a run with every default, as --yes takes them, writes the team, seeds the board and commits
    // 12: plate it. Only paths that are there: git add refuses a path that matches nothing.
    this.#step(12);
    const base = this.plate.filter(has);
    const links = await this.manifest.plateLinks();
    this.plate = base.concat(links);
    const status = this.plate.length ? await this.#sh(c().plateStatus) : { out: "" };
    let left = false;
    if (!status.out.trim()) await this.#done("nothing to commit");
    else {
      const yes = await this.events.ask({ id: "commit", n: 12, text: `Commit ${this.plate.join(", ")} now?`, choices: yesNo, default: true });
      await this.#requireApproval();
      this.plate = base.concat(links.filter((p) => this.manifest.unchangedLink(p)));
      if (!yes) {
        left = true;
        this.events.emit({ type: "skipped", n: 12, why: "you said no" });
        this.#note(`to commit it yourself: ${shq(c().add)} && ${shq(c().commit)}`);
        await this.#record("skipped", "you said no");
      } else {
        this.#must(await this.#sh(c().add));
        this.#must(await this.#sh(c().commit));
        const head = (await capture(["git", "-C", repo, "rev-parse", "HEAD"])).out.trim();
        this.manifest.set({ commit: head });
        await this.#done(`committed ${head.slice(0, 7)}`);
      }
    }
    writeState(repo, { version: this.version });
    return this.#end(0, left ? `set up, not committed: jstack ${this.version} in ${repo}` : `plated: jstack ${this.version} in ${repo}`);
  }

  /** Step 5's proposal: the [commit] `jstack commit learn` reads off the repo's history, written where the chef can
   *  read it whole (.scratch/prep/commit.toml, as a question shows two lines) and added to kitchen.config only on a
   *  yes. True when it was added. */
  async #convention(c) {
    const env = P.envelope((await this.#sh(c.commitLearn)).out);
    if (!env?.ok) {
      this.#note(`no [commit] to propose: ${env?.errors?.[0]?.message ?? "commit learn did not run"}`, "warn");
      return false;
    }
    const file = path.join(prepDir(this.repo), "commit.toml");
    fs.writeFileSync(file, env.data.toml);
    const rel = posix(path.relative(this.repo, file));
    const yes = await this.events.ask({
      id: "convention",
      n: 5,
      text: `Add the [commit] in ${rel} to kitchen.config? Read from your last ${env.data.commits === 1 ? "commit" : `${env.data.commits} commits`}, it says how agents commit here`,
      choices: yesNo,
      default: false,
    });
    await this.#requireApproval();
    if (!yes) {
      this.#note(`to add it later, check ${rel} and append it: cat ${rel} >> kitchen.config`);
      return false;
    }
    this.#must(await this.#sh(c.commitAdd, { input: `\n${env.data.toml}` }));
    return true;
  }

  /**
   * Step 6: the area's README (and its own commit, when git keeps it), then the first card through the checkout's
   * card library, which commits it as `card: KIT-1 created`. The manifest keeps HEAD before and after, the files and
   * whether the card key is new, so undo can take the board back out while nobody has built on it.
   */
  async #board(c, has) {
    const { repo } = this;
    const git = async (...a) => (await capture(["git", "-C", repo, ...a])).out.trim() || null;
    const keyDir = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
    const key = keyDir && path.join(keyDir, "jstack", "card.key");
    // A run carried on keeps where the board started, so undo takes back both runs' board commits.
    const prev = this.manifest.data.board;
    const keyBefore = prev ? prev.keyBefore : Boolean(key && fs.existsSync(key));
    const from = prev ? prev.from : await git("rev-parse", "-q", "--verify", "HEAD");
    const files = (prev?.files ?? []).map((f) => f.path);
    const record = async () =>
      this.manifest.set({
        board: {
          from, to: await git("rev-parse", "-q", "--verify", "HEAD"),
          files: files.map((p) => ({ path: p, sha: sha(path.join(repo, p)) })),
          key: !keyBefore && key && fs.existsSync(key) ? key : null,
          keyBefore,
        },
      });
    try {
      if (!has(AREA.readme)) {
        await this.#write(c.area, { input: areaReadme() });
        files.push(AREA.readme);
        if ((await this.#sh(c.checkIgnoreArea)).exit !== 0) {
          await this.#write(c.areaAdd);
          await this.#write(c.areaCommit);
        }
      }
      const chef = this.card.chef ?? "the chef";
      const made = P.envelope((await this.#write(c.firstCard, { input: firstCard(chef) })).out)?.data ?? {};
      if (made.path) files.push(made.path);
      await this.#done(`${made.id} "${FIRST_CARD}", an idea for ${chef}`);
    } finally {
      await record();
    }
  }

  /** --dry-run: every probe, every preview, no writes (§9). */
  async #dry() {
    const { facts: f, st } = this;
    const c = commands({ j: this.j, card: this.card, version: this.version ?? "", plate: this.plate });
    const has = (p) => fs.existsSync(path.join(this.repo, p));
    const preview = (r) => {
      const env = P.envelope(r.out);
      if (!env) return r.exit === 0 ? "previewed" : `the preview exited ${r.exit}`;
      if (!env.ok) return `would refuse: ${env.errors?.[0]?.message ?? `exit ${env.exit}`}`;
      const d = env.data ?? {};
      return ["added", "changed", "removed"].some((k) => Array.isArray(d[k]))
        ? `would add ${d.added?.length ?? 0}, change ${d.changed?.length ?? 0}, remove ${d.removed?.length ?? 0}`
        : "previewed";
    };
    this.#step(4, { dry: true });
    await this.#done(preview(await this.#sh(c.syncDry)));
    const later = (n, name, argvs) => {
      const s = st[name];
      if (!s || ["done", "skip"].includes(s.state)) return this.#skip(n, s?.why ?? "already done");
      this.#step(n, { dry: true });
      this.#note(`would run ${argvs.map(shq).join(", then ")}. This one can't be previewed.`);
      return this.#done("not run: dry run");
    };
    const area = !has(AREA.readme);
    await later(5, "team", [c.team, c.commitLearn]);
    await later(6, "board", [...(area ? [c.area, c.areaAdd, c.areaCommit] : []), c.firstCard]);
    this.#step(7, { dry: true });
    if (has("kitchen/hooks")) {
      const claude = preview(await this.#sh(c.hooksDry));
      const g = has("kitchen/git-hooks") ? preview(await this.#sh(c.gitHooksDry)) : "not previewed: no kitchen/git-hooks/ yet";
      await this.#done(`claude-code ${claude}; git ${g}`);
    }
    else {
      this.#note(`would run ${shq(c.hooks)}, then ${shq(c.gitHooks)}. The gates arrive with sync, so they can't be previewed yet.`);
      await this.#done("not previewed: no kitchen/hooks/ yet");
    }
    this.#step(8, { dry: true });
    if (f.hasConfig) this.#note("dashboard/dash.config.ts exists; dash init leaves it alone");
    else if (f.hasDash) await this.#sh(c.initDry);
    else this.#note(`would run ${shq(c.init)}. dash init arrives with sync, so it can't be previewed yet.`);
    if (!f.ignored) {
      const line = ignoreLine(false, { scratch: !f.ignoredScratch, locks: !f.ignoredLocks });
      this.#note(`would run ${line.show}, adding to .gitignore: ${line.lines.map((l) => `+${l}`).join(" ")}`);
    }
    await this.#done("previewed");
    await later(9, "build", [c.install]);
    await later(10, "key", [...(f.running ? [c.stop] : []), c.start, c.status]);
    await later(11, "login", [c.serviceInstall]);
    this.#step(12, { dry: true });
    this.#note(`would ask, then run ${shq(c.add)} and ${shq(c.commit)}. This one can't be previewed.`);
    await this.#done("not run: dry run");
    return this.#end(0, "dry run: nothing written");
  }

  /** The workshop route (§7.12): the README's commands in the checkout. */
  async #workshop() {
    const { flags, oct } = this;
    const docsBuild = `cd docs && ${shq(workshop.docsBuild)}`;
    const docsCheck = `cd docs && ${shq(workshop.docs)}`;
    const docs = await this.events.ask({ id: "docs", n: 5, text: `Run the docs check too (${docsCheck})?`, choices: yesNo, default: false });
    const tests = await this.events.ask({ id: "tests", n: 6, text: "Run jstack's tests too (jstack/test.sh)?", choices: yesNo, default: false });
    const cmds = { 4: [shq(workshop.install)], 5: [docsBuild, docsCheck], 6: [shq(workshop.tests)] };
    const state = { 4: "todo", 5: docs ? "todo" : "skip", 6: tests ? "todo" : "skip" };
    this.events.emit({
      type: "sheet",
      repo: oct,
      version: null,
      kitchen: null,
      chef: null,
      port: null,
      steps: WORKSHOP.map((s) => ({
        n: s.n, name: s.name, title: s.title, state: state[s.n] ?? "done", cmds: cmds[s.n] ?? [], writes: s.writes,
        network: Boolean(s.network), why: state[s.n] === "skip" ? "you said no" : null,
      })),
    });
    if (flags.dryRun) {
      for (const n of [4, 5, 6]) {
        if (state[n] === "skip") await this.#skip(n, "you said no");
        else {
          this.#step(n, { dry: true });
          this.#note(`would run ${cmds[n].join(", then ")}. This one can't be previewed.`);
          await this.#done("not run: dry run");
        }
      }
      return this.#end(0, "dry run: nothing written");
    }
    this.manifest = new Manifest(oct, this.id, { route: "workshop", oct });
    await this.manifest.begin({}, IGNORED.workshop);
    this.log.open(path.join(prepDir(oct), "logs", this.id));
    this.#step(4);
    this.#must(await this.#sh(workshop.install));
    await this.#done("installed");
    if (!docs) await this.#skip(5, "you said no");
    else {
      this.#step(5);
      this.#must(await this.#sh(workshop.docsBuild, { cwd: path.join(oct, "docs"), show: docsBuild }));
      this.#must(await this.#sh(workshop.docs, { cwd: path.join(oct, "docs"), show: docsCheck }));
      await this.#done("the docs check passed");
    }
    if (!tests) await this.#skip(6, "you said no");
    else {
      this.#step(6);
      this.#must(await this.#sh(workshop.tests));
      await this.#done("jstack's tests passed");
    }
    return this.#end(0, "the workshop is set up");
  }
}
