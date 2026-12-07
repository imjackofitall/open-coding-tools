// A made-up run as timed events, for driving the show with a fake clock. Nothing here runs a command.
export const STEPS = ["checks", "checkout", "kitchen", "sync", "gates", "card", "build", "key", "login", "plate"];

/** Events up to a point in the run: "checks", "sheet", "build", "failed", "key", "notes", "plated". */
export function runTo(stop) {
  const out = [];
  let at = 0;
  const e = (ev, gap = 20) => { at += gap; out.push({ ...ev, at }); };
  e({ type: "begin", route: "kitchen", oct: "/tmp/no-such-dir/open-coding-tools", dryRun: false, steps: STEPS.map((name, i) => ({ n: i + 1, name, title: name })) });
  e({ type: "step", n: 1, name: "checks", title: "checks" });
  const probes = [["git --version", "git version 2.47.1"], ["node --version", "v24.11.0"], ["npm --version", "11.6.2"], ["jq --version", "jq-1.7.1"]];
  for (const [cmd] of probes) e({ type: "command", n: 1, cmd, pid: 100 });
  for (const [cmd, text] of probes) { e({ type: "line", n: 1, stream: "out", text, cmd }); e({ type: "result", n: 1, cmd, exit: 0, ms: 30 }); }
  if (stop === "checks") return out;
  e({ type: "done", n: 1, ms: 200, summary: "all found" });
  for (const n of [2, 3]) { e({ type: "step", n, name: STEPS[n - 1], title: STEPS[n - 1] }); e({ type: "done", n, ms: 20, summary: "ok" }); }
  const plated = stop === "plated";
  e({ type: "sheet", repo: "/tmp/makersketch", version: "sha256:1a2b3c4d5e6f", kitchen: "makersketch", chef: "Ben",
    steps: STEPS.map((name, i) => ({ n: i + 1, name, title: name, state: i < 3 || plated ? "done" : "todo", cmds: [`run ${name}`], writes: "" })) });
  if (plated) { e({ type: "end", exit: 0, summary: "nothing to do", run: null }); return out; }
  e({ type: "ask", id: "fire", text: "Fire?", choices: [{ value: "fire", label: "fire" }], default: "fire", reply() {} });
  if (stop === "sheet") return out;
  e({ type: "answer", id: "fire", value: "fire" });
  for (const n of [4, 5, 6]) { e({ type: "step", n, name: STEPS[n - 1], title: STEPS[n - 1] }); e({ type: "done", n, ms: 100, summary: "ok" }); }
  e({ type: "step", n: 7, name: "build", title: "build" });
  e({ type: "command", n: 7, cmd: "dashboard/bin/dash install", pid: 4242 });
  e({ type: "line", n: 7, stream: "out", text: "$ bun install --no-env-file --frozen-lockfile --ignore-scripts --linker hoisted" });
  for (let i = 0; i < 60; i++) e({ type: "line", n: 7, stream: "out", text: `added ${i} packages, and audited ${i * 3} in 1s` }, 15);
  e({ type: "line", n: 7, stream: "out", text: "$ bun run --no-env-file build" });
  if (stop === "build") return out;
  if (stop === "failed") {
    e({ type: "result", n: 7, cmd: "dashboard/bin/dash install", exit: 2, ms: 9000 });
    e({ type: "failed", n: 7, exit: 2, cmd: "dashboard/bin/dash install", message: "bun run --no-env-file build failed", fix: "cd dashboard && bun run --no-env-file build", log: "/tmp/7-build.log" });
    return out;
  }
  e({ type: "result", n: 7, cmd: "dashboard/bin/dash install", exit: 0, ms: 74000 });
  e({ type: "done", n: 7, ms: 74000, summary: "built" });
  e({ type: "step", n: 8, name: "key", title: "key" });
  e({ type: "command", n: 8, cmd: "dashboard/bin/dash start", pid: 4343 });
  if (stop === "key") return out;
  e({ type: "line", n: 8, stream: "out", text: "the display answers on http://127.0.0.1:3333" });
  e({ type: "result", n: 8, cmd: "dashboard/bin/dash start", exit: 0, ms: 2000 });
  e({ type: "done", n: 8, ms: 2000, summary: "key made" });
  for (const n of [9, 10]) e({ type: "skipped", n, why: "you said no" });
  e({ type: "end", exit: 0, summary: "plated", run: "/tmp/run.json" });
  return out;
}
