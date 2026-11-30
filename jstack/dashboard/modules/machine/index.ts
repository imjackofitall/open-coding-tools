// The generic `machine` module: this machine's load and swap, as sysctl prints them. From makersketch's
// lib/machine.ts (DASH-26), made pure: the command's result is a source, and there is no history kept
// in memory.
//
// Requirement: DASH-26 The machine's load and swap are shown as sysctl reports them
// The module SHALL show the 1, 5 and 15 minute load averages, the core count and swap used of swap
// total exactly as `sysctl -n vm.loadavg vm.swapusage hw.ncpu` prints them. Output that does not
// parse MUST show as failed and name sysctl, never as zero.
// Relied on: DASH-26 reads load, cores and swap exactly as sysctl prints them
// Relied on: DASH-26 shows unreadable or failed output as failed, naming sysctl
import { Gauge } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Ran } from "../../core/contract";
import { defineModule } from "../../core/contract";

export type Machine =
  | { ok: true; load: [number, number, number]; cores: number; swapUsedMB: number; swapTotalMB: number; at: number }
  | { ok: false; pending: boolean; why: string };

/** Each module brings its own commands; the app registers them in run.ts's allowlist. */
export const commands: Record<string, CommandSpec> = {
  machine: { argv: ["sysctl", "-n", "vm.loadavg", "vm.swapusage", "hw.ncpu"], ttl: 10_000 },
};

const UNIT: Record<string, number> = { K: 1 / 1024, M: 1, G: 1024 };
const num = (s: string | undefined) => (s === undefined ? NaN : Number(s));

/** sysctl's three values, one per line. Anything that does not parse is a failure, never a zero. */
export function parse(r: Ran): Machine {
  if (!r.done) return { ok: false, pending: true, why: "Reading sysctl…" };
  const failed = (why: string): Machine => ({ ok: false, pending: false, why: `sysctl ${why}: ${(r.stderr || r.stdout).trim().slice(0, 200)}` });
  if (r.code !== 0) return failed(`exited ${r.code}`);
  const load = /\{\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\}/.exec(r.stdout);
  const total = /total = ([\d.]+)([KMG])/.exec(r.stdout);
  const used = /used = ([\d.]+)([KMG])/.exec(r.stdout);
  const cores = /^\s*(\d+)\s*$/m.exec(r.stdout);
  const values = [num(load?.[1]), num(load?.[2]), num(load?.[3]), num(cores?.[1]), num(used?.[1]), num(total?.[1])];
  if (!total || !used || values.some((n) => !Number.isFinite(n)) || !(values[3]! > 0)) return failed("printed something else");
  return {
    ok: true,
    load: [values[0]!, values[1]!, values[2]!],
    cores: values[3]!,
    swapUsedMB: values[4]! * UNIT[used[2]!]!,
    swapTotalMB: values[5]! * UNIT[total[2]!]!,
    at: r.at,
  };
}

export default defineModule({
  id: "machine",
  title: "Machine",
  icon: Gauge,
  summary: "This machine's load averages, cores and swap, as sysctl prints them.",
  sources: { sysctl: { kind: "command", name: "machine" } },
  tick: 2_000,
  derive: ({ sysctl }) => parse(sysctl),
  // Needs the chef only when the readout failed or the machine runs over its cores.
  badge: (s) => (s.ok ? (s.load[0] > s.cores ? "busy" : null) : s.pending ? null : "failed"),
  tile: (s) => (s.ok ? { label: "Load", value: s.load[0].toFixed(2), tone: s.load[0] > s.cores ? "warn" : "ok" } : { label: "Load", value: s.pending ? "…" : "failed", tone: s.pending ? "run" : "bad" }),
  text: (s) =>
    s.ok
      ? [
          ["load", s.load.map((n) => n.toFixed(2)).join(" ")],
          ["cores", String(s.cores)],
          ["swap", `${Math.round(s.swapUsedMB)} of ${Math.round(s.swapTotalMB)} MB`],
        ]
      : [[s.pending ? "reading" : "failed", s.why]],
  View: lazy(() => import("./view")),
});
