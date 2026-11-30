"use client";
import type { ViewProps } from "../../../../core/contract";
import { Age, Empty, Missing } from "../../../../core/ui/ui";
import type { Machine } from "./index";

export default function MachineView({ section: s }: ViewProps<Machine>) {
  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file="sysctl -n vm.loadavg vm.swapusage hw.ncpu" why={s.why} />;
  return (
    <>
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
