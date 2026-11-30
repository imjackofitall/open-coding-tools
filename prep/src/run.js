// Runs each command in its own process group, splits its output into lines for the events, and tees it to the
// step's log. Logs wait in memory until a repo is chosen and the run is real (never on a dry run).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** A command as you'd type it. */
export function shq(argv) {
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`)).join(" ");
}

export class Log {
  #dir = null;
  #held = new Map();

  write(file, text) {
    if (this.#dir) return fs.appendFileSync(path.join(this.#dir, file), text);
    this.#held.set(file, (this.#held.get(file) ?? "") + text);
  }

  /** From now on, write to dir; what was held lands first. */
  open(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.#dir = dir;
    for (const [file, text] of this.#held) fs.appendFileSync(path.join(dir, file), text);
    this.#held.clear();
  }

  where(file) {
    return this.#dir ? path.join(this.#dir, file) : null;
  }
}

const exe = (argv, cwd) => (argv[0].includes("/") ? path.resolve(cwd, argv[0]) : argv[0]);

/** Run quietly and collect the output: the probes. Never throws; a missing command is exit 127. */
export function capture(argv, { cwd = process.cwd(), env, input, timeout = 10_000 } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "";
    let child;
    try {
      child = spawn(exe(argv, cwd), argv.slice(1), { cwd, env: env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: 127, out, err: e.message });
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 127, out, err: e.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? (signal ? 128 : 1), out, err });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export class Runner {
  live = new Set();

  constructor(events, log) {
    this.events = events;
    this.log = log;
  }

  /** Run one command for step n, streaming its lines. Resolves {exit, out, err, ms, cmd}; exit is null after a signal. */
  run(n, file, argv, { cwd, env, input, show } = {}) {
    const cmd = show ?? shq(argv);
    const t0 = Date.now();
    this.log.write(file, `$ ${cmd}\n`);
    return new Promise((resolve) => {
      let child, finished = false;
      const done = (exit, out = "", err = "") => {
        if (finished) return;
        finished = true;
        this.live.delete(child);
        const ms = Date.now() - t0;
        this.log.write(file, `[exit ${exit ?? "signal"} after ${ms} ms]\n`);
        this.events.emit({ type: "result", n, cmd, exit, ms });
        resolve({ exit, out, err, ms, cmd });
      };
      try {
        child = spawn(exe(argv, cwd), argv.slice(1), {
          cwd,
          env: { ...process.env, ...env },
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        this.events.emit({ type: "command", n, cmd, pid: null });
        this.events.emit({ type: "line", n, stream: "err", text: e.message });
        return done(127, "", e.message);
      }
      this.live.add(child);
      this.events.emit({ type: "command", n, cmd, pid: child.pid });
      const text = { out: "", err: "" };
      const read = (stream, name) => {
        let rest = "";
        stream.setEncoding("utf8");
        stream.on("data", (d) => {
          text[name] += d;
          this.log.write(file, d);
          // A CR at the end of a chunk may be the first half of a CRLF: hold it for the next chunk.
          const buf = rest + d;
          const held = buf.endsWith("\r") ? "\r" : "";
          const parts = (held ? buf.slice(0, -1) : buf).split(/\r\n|\r|\n/);
          rest = parts.pop() + held;
          for (const line of parts) this.events.emit({ type: "line", n, stream: name, text: line });
        });
        return new Promise((r) =>
          stream.on("close", () => {
            const last = rest.replace(/\r$/, "");
            if (last) this.events.emit({ type: "line", n, stream: name, text: last });
            r();
          }),
        );
      };
      const ends = Promise.all([read(child.stdout, "out"), read(child.stderr, "err")]);
      child.on("error", (e) => {
        // A command that isn't there: no stdio worth waiting for.
        this.events.emit({ type: "line", n, stream: "err", text: e.message });
        done(127, text.out, e.message);
      });
      child.on("close", async (code, signal) => {
        await ends;
        done(signal ? null : code, text.out, text.err);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });
  }

  /** Ctrl-C: SIGTERM to each running command's group, SIGKILL after 2 s. */
  async stop() {
    const pids = [...this.live].map((c) => c.pid).filter(Boolean);
    for (const pid of pids) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {}
    }
    for (let i = 0; i < 20 && pids.some((pid) => alive(-pid)); i++) await new Promise((r) => setTimeout(r, 100));
    for (const pid of pids) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    }
  }
}
