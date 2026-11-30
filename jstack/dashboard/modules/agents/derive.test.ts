// What can mislead the chef: a quiet agent shown as working, the longest wait not first, an
// unreadable lease shown as nothing, a day's utilisation averaged by sample count, not by time,
// an empty kitchen that shouts, a to-do list that hides what is in hand under what is done, and
// an unreadable list shown as an empty one.
import { describe, expect, it } from "vitest";
import { agents, derive, leases, parseTodos, type AgentSession, type AgentsOptions } from "./index";

const NOW = Date.parse("2026-11-30T10:00:00Z");
const MIN = 60_000;
const none = { sessions: [], missing: [], pending: false };
const O: AgentsOptions = { source: { from: "test", sources: {}, read: () => none }, stuckAfterSeconds: 600 };
const at = (minAgo: number) => NOW - minAgo * MIN;
const session = (name: string, state: AgentSession["state"], sinceMin: number | null, lastMin: number | null = sinceMin): AgentSession =>
  ({ id: name, name, kind: "cook", state, since: sinceMin === null ? null : at(sinceMin), lastActivity: lastMin === null ? null : at(lastMin) });
const read = (sessions: AgentSession[]) => ({ sessions, missing: [], pending: false });

describe("agents derive", () => {
  it("marks a working agent stuck past the limit, or with no activity at all, and not before", () => {
    const s = derive(O, read([session("busy", "working", 60, 9), session("quiet", "working", 60, 11), session("silent", "working", 60, null), session("waits", "idle", 300)]), NOW);
    const by = Object.fromEntries(s.rows.map((r) => [r.name, r]));
    expect([by.busy!.state, by.quiet!.state, by.silent!.state, by.waits!.state]).toEqual(["working", "stuck", "stuck", "idle"]);
    expect(by.quiet!.note).toBe("No activity for 11 min");
    expect(s.counts).toEqual({ working: 1, idle: 1, needsYou: 0, stuck: 2, failed: 0 });
    expect(s.needs).toBe(2);
  });

  it("puts every agent that needs the chef first, longest waiting first, then working, then idle", () => {
    const s = derive(O, read([
      session("idle", "idle", 90),
      session("asked-late", "needs-you", 2),
      session("working", "working", 120, 1),
      session("quiet", "working", 120, 40), // stuck, waiting since its last activity
      session("failed", "failed", 5),
      session("asked-early", "needs-you", 30),
    ]), NOW);
    expect(s.rows.map((r) => r.name)).toEqual(["quiet", "asked-early", "failed", "asked-late", "working", "idle"]);
    expect(s.errorsLastHour).toBe(1);
  });

  it("weights the day's utilisation by time, not by how many points were recorded", () => {
    // Two agents. One worked from 10 h ago to 8 h ago, recorded at each 15-minute change; then idle until now.
    const working = [{ t: at(600), v: 1 }, { t: at(585), v: 1 }, { t: at(570), v: 1 }, { t: at(480), v: 0 }];
    const idle = [{ t: at(600), v: 1 }, { t: at(480), v: 2 }];
    const s = derive(O, read([session("a", "idle", 480), session("b", "idle", 480)]), NOW, { "agents.working": working, "agents.idle": idle });
    // 1 agent-hour of 2 working for 2 h, over 2 agents for 10 h: 2 / 20.
    expect(s.utilisation).toBe(10);
    expect(s.utilisationTrend.at(-1)).toEqual({ t: NOW, v: 0 });
  });

  it("is quiet with no agents: no badge, no warning, a zero metric", () => {
    const { module } = agents(O);
    const s = derive(O, none, NOW, {});
    expect([module.badge!(s), module.tile!(s).tone, module.tile!(s).metric?.value, s.utilisation]).toEqual([null, "", 0, null]);
  });
});

describe("lease adapter", () => {
  const dir = ".git/ps/leases";
  const src = leases(dir);
  const ran = (stdout: string, code = 0, stderr = "") => ({ leases: { done: true, code, stdout, stderr, at: 1 } });
  const file = (slice: string, lease: unknown) => `${dir}/${slice}.json\n${typeof lease === "string" ? lease : JSON.stringify(lease)}\n`;

  it("reads held as working, free as idle, drops done, and shows an unreadable lease as failed", () => {
    const out = src.read(ran([
      file("held", { state: "held", harness: "omp", taken: new Date(at(50)).toISOString(), heartbeat: new Date(at(1)).toISOString(), busy: { verb: "validate" } }),
      file("free", { state: "free", heartbeat: new Date(at(20)).toISOString() }),
      file("done", { state: "done" }),
      file("broken", "{nope"),
      file("odd", { state: "busy" }),
    ].join("")), NOW);
    expect(out.sessions.map((x) => [x.name, x.kind, x.state, x.since, x.lastActivity, x.note])).toEqual([
      ["held", "omp", "working", at(50), at(1), "running validate"],
      ["free", "cook", "idle", at(20), at(20), undefined],
      ["broken", "cook", "failed", null, null, "Lease unreadable: not JSON"],
      ["odd", "cook", "failed", null, null, "Lease unreadable: no state free, held or done"],
    ]);
  });

  it("reads no lease folder as no agents, but any other failure as missing", () => {
    expect(src.read(ran("", 1, `find: ${dir}: No such file or directory`), NOW)).toEqual(none);
    expect(src.read(ran("", 1, "find: permission denied"), NOW).missing).toEqual([{ file: `${dir}/*.json`, why: "find exited 1: find: permission denied" }]);
  });

  it("refuses a folder find would read as an option or that leaves the repo", () => {
    for (const d of ["-delete", "../other", "/abs"]) expect(() => leases(d)).toThrow(/inside the repo/);
  });
});

describe("to-do lists", () => {
  const dir = "work/todos";
  const file = (name: string, list: unknown) => `${dir}/${name}.json\n${typeof list === "string" ? list : JSON.stringify(list)}\n`;
  const list = {
    name: "TD1",
    at: new Date(at(2)).toISOString(),
    phases: [
      { name: "Research", tasks: [{ content: "Read docs", status: "completed" }, { content: "Read code", status: "abandoned" }] },
      { name: "Build", tasks: [{ content: "Backend", status: "pending" }, { content: "Display", status: "in_progress" }, { content: "Fixtures", status: "pending" }] },
    ],
  };

  it("puts the task in hand first, then pending, then done, keeping the list's order within each", () => {
    const [l] = parseTodos(file("TD1", list), dir);
    expect(l!.at).toBe(at(2));
    expect(l!.tasks.map((t) => [t.status, t.content, t.phase])).toEqual([
      ["in_progress", "Display", "Build"],
      ["pending", "Backend", "Build"],
      ["pending", "Fixtures", "Build"],
      ["completed", "Read docs", "Research"],
      ["abandoned", "Read code", "Research"],
    ]);
  });

  it("shows every agent's list by name, and says why one can't be read instead of showing it empty", () => {
    const lists = parseTodos([file("TD1", list), file("coordinator", { phases: [] }), file("broken", "{nope"), file("odd", { phases: [{ name: "x", tasks: [{ content: 1 }] }] })].join(""), dir);
    expect(lists.map((l) => [l.name, l.tasks.length, l.problem])).toEqual([
      ["broken", 0, "To-do list unreadable: not JSON"],
      ["coordinator", 0, undefined],
      ["odd", 0, "To-do list unreadable: no phases of tasks with content and status"],
      ["TD1", 5, undefined],
    ]);
  });

  it("reads work/todos by default, with no folder as no lists and any other failure as missing", () => {
    const { module, commands } = agents(O);
    expect(commands["agents-todos"]!.argv.slice(0, 2)).toEqual(["find", dir]);
    const ran = (stdout: string, code = 0, stderr = "") => module.derive({ now: NOW, history: {}, todos: { done: true, code, stdout, stderr, at: 1 } } as never);
    expect(ran(file("TD1", list)).todos.map((l) => l.name)).toEqual(["TD1"]);
    expect([ran("", 1, `find: ${dir}: No such file or directory`).todos, ran("", 1, `find: ${dir}: No such file or directory`).missing]).toEqual([[], []]);
    expect(ran("", 1, "find: permission denied").missing).toEqual([{ file: `${dir}/*.json`, why: "find exited 1: find: permission denied" }]);
    expect(agents({ ...O, todos: "kitchen/todos/" }).commands["agents-todos"]!.argv[1]).toBe("kitchen/todos");
  });
});
