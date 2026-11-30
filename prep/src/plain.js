// The plain face: plain lines, no screen, no motion (plan §16). Also what a screen reader gets. With --json, one
// envelope at the end instead, per jstack/cli/CONTRACT.md.
import readline from "node:readline";

const secs = (ms) => {
  const s = Math.round(ms / 100) / 10;
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
};

const STATE = { done: "done", todo: "to do", update: "update", skip: "skipped" };

export async function attach(events, flags) {
  return flags.json ? json(events) : plain(events, flags);
}

function plain(events, flags) {
  const out = (s = "") => process.stdout.write(`${s}\n`);
  let total = 10;
  let rl = null;
  const read = (q) =>
    new Promise((resolve) => {
      if (!rl) {
        rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.on("SIGINT", () => process.kill(process.pid, "SIGINT"));
      }
      rl.question(q, resolve);
    });

  async function ask(ev) {
    const choices = ev.choices ?? [];
    const def = choices.find((c) => c.value === ev.default);
    if (choices.length) {
      out(ev.text);
      choices.forEach((c, i) => out(`  ${i + 1}. ${c.label}`));
    }
    const hint = def ? `${choices.indexOf(def) + 1}, ${def.label}` : ev.default ?? "none";
    for (;;) {
      const q = choices.length
        ? `Choose 1 to ${choices.length}${ev.free ? " or type one" : ""} (default ${hint}): `
        : `${ev.text} (default ${hint}): `;
      const a = (await read(q)).trim();
      if (!a) return ev.reply(ev.default);
      if (!choices.length) return ev.reply(a);
      const i = Number(a);
      if (Number.isInteger(i) && i >= 1 && i <= choices.length) return ev.reply(choices[i - 1].value);
      if (ev.free) return ev.reply(a);
      const hit = choices.find((c) => c.label.toLowerCase().startsWith(a.toLowerCase()));
      if (hit) return ev.reply(hit.value);
      out(`Type a number from 1 to ${choices.length}.`);
    }
  }

  out(`prep, plain mode: plain lines, no screen, no motion.${flags.dryRun ? " Dry run: nothing is written." : ""}`);
  events.on((ev) => {
    switch (ev.type) {
      case "begin":
        total = ev.steps.length;
        break;
      case "sheet":
        total = ev.steps.length;
        out(`The run sheet for ${ev.repo}${ev.version ? `, jstack ${ev.version}` : ""}:`);
        for (const s of ev.steps) {
          const idle = s.state === "done" || s.state === "skip";
          const cmd = s.cmds.length ? `. Runs ${s.cmds.join(", then ")}` : "";
          const writes = s.writes && s.writes !== "nothing" ? `. Writes ${s.writes}` : "";
          out(`  Step ${s.n}, ${s.name}: ${STATE[s.state] ?? s.state}${s.why ? `, ${s.why}` : ""}${idle ? "" : cmd + writes}${s.network && !idle ? ". Uses the network" : ""}.`);
        }
        break;
      case "step":
        out(`Step ${ev.n} of ${total}, ${ev.name}${ev.dry ? ", dry run" : ""}.`);
        break;
      case "command":
        out(`Running ${ev.cmd}`);
        break;
      case "line":
        out(ev.text);
        break;
      case "done":
        out(`Step ${ev.n}: done in ${secs(ev.ms)}. ${ev.summary ?? ""}`.trimEnd());
        break;
      case "skipped":
        out(`Step ${ev.n}: skipped, ${ev.why}.`);
        break;
      case "failed":
        out(`Step ${ev.n}: failed${ev.exit == null ? "" : `, exit ${ev.exit}`}. ${ev.message}`);
        if (ev.fix) out(`Fix: ${ev.fix}`);
        if (ev.log) out(`Full log: ${ev.log}`);
        out("Run prep again to retry.");
        break;
      case "stopped":
        out(`Step ${ev.n}: stopped by you at ${ev.time}. Run prep again to pick up from here.`);
        break;
      case "note":
        out(ev.level === "warn" ? `Warning: ${ev.text}` : ev.text);
        break;
      case "answer":
        if (ev.auto) out(`${ev.id}: ${typeof ev.value === "boolean" ? (ev.value ? "yes" : "no") : ev.value} (the default, --yes)`);
        break;
      case "ask":
        ask(ev);
        break;
      case "end":
        out(ev.exit === 0 ? `Done. ${ev.summary}` : `Stopped, exit ${ev.exit}. ${ev.summary}`);
        if (ev.run) out(`This run's record: ${ev.run}. prep undo puts it back.`);
        break;
    }
  });
  return { close: async () => rl?.close() };
}

/** --json: collect the run, print one envelope at the end. */
function json(events) {
  const steps = new Map();
  const errors = [];
  const sources = [];
  const data = { route: null, repo: null, version: null, dryRun: false, run: null, steps: [] };
  let exit = 2;
  const step = (n) => steps.get(n) ?? steps.set(n, { n, name: null, state: "pending", ms: 0, summary: null, commands: [] }).get(n);
  events.on((ev) => {
    switch (ev.type) {
      case "begin":
        data.route = ev.route;
        data.dryRun = ev.dryRun;
        break;
      case "sheet":
        data.repo = ev.repo;
        data.version = ev.version;
        data.route = ev.steps.some((s) => s.name === "sync") ? "kitchen" : "workshop";
        break;
      case "step":
        Object.assign(step(ev.n), { name: ev.name, state: "running" });
        break;
      case "result":
        step(ev.n).commands.push({ cmd: ev.cmd, exit: ev.exit, ms: ev.ms });
        sources.push({ source: ev.cmd, readAt: new Date().toISOString() });
        break;
      case "done":
        Object.assign(step(ev.n), { state: "done", ms: ev.ms, summary: ev.summary });
        break;
      case "skipped":
        Object.assign(step(ev.n), { state: "skipped", summary: ev.why });
        break;
      case "stopped":
        Object.assign(step(ev.n), { state: "stopped" });
        errors.push({ code: "stopped", message: `step ${ev.n} stopped by you at ${ev.time}`, fix: "prep --plain --yes --json" });
        break;
      case "failed":
        Object.assign(step(ev.n), { state: "failed", summary: ev.message });
        errors.push({ code: ev.code ?? `step-${ev.n}-failed`, message: ev.message, fix: ev.fix ?? `cat ${ev.log ?? "the step's log"}` });
        break;
      case "end":
        exit = ev.exit;
        data.run = ev.run;
        break;
    }
  });
  return {
    close: async () => {
      data.steps = [...steps.values()];
      process.stdout.write(`${JSON.stringify({ verb: "prep", exit, ok: exit === 0, data, errors, sources }, null, 2)}\n`);
    },
  };
}
