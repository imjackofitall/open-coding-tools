"use client";
import type { ViewProps } from "../../core/contract";
import { Age, Empty, Missing } from "../../core/ui/ui";
import type { Machine } from "./index";

export default function MachineView({ section: s }: ViewProps<Machine>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file="sysctl -n vm.loadavg vm.swapusage hw.ncpu" why={s.why} />;
  const load = s.load[0].toFixed(2);
  const swap = Math.round((100 * s.swapUsedMB) / s.swapTotalMB);
  // The page's first words answer whether the chef must act, as the badge does: only a load over the cores.
  // A full swap alone is no fault on macOS, which adds swap as it needs it, so the page says so.
  return (
    <>
      {s.load[0] > s.cores ? (
        <p>
          <b>Busy:</b> the 1 minute load, {load}, is over the {s.cores} cores. Close what you can spare.
        </p>
      ) : (
        <p>
          <b>Nothing needs you.</b> The 1 minute load, {load}, is under the {s.cores} cores.
          {s.swapTotalMB > 0 && ` Swap is ${swap}% used; macOS adds more as it needs it, so that alone is no fault.`}
        </p>
      )}
      <table>
        <tbody>
          <tr>
            <th scope="row">Load (1, 5, 15 min)</th>
            <td>{s.load.map((n) => n.toFixed(2)).join(", ")}</td>
          </tr>
          <tr>
            <th scope="row">Cores</th>
            <td>{s.cores}</td>
          </tr>
          <tr>
            <th scope="row">Swap used</th>
            <td>
              {Math.round(s.swapUsedMB)} of {Math.round(s.swapTotalMB)} MB
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Read <Age since={s.at} />.
      </p>
    </>
  );
}
