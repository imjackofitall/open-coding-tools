"use client";
import type { ViewProps } from "../../core/contract";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { leaseText, type Cooks } from "./index";

export default function CooksView({ section: s }: ViewProps<Cooks>) {
  const needs = s.rows.filter((r) => r.needs);
  return (
    <>
      {/* The headline first: which stations need the chef and why, or that none does. */}
      {s.rows.length > 0 && (
        <p className="lede">
          {needs.length ? (
            <>
              <b>
                {needs.length} {needs.length === 1 ? "station needs" : "stations need"} you
              </b>
              : {needs.map((r) => `${r.name}, ${r.needs!.charAt(0).toLowerCase()}${r.needs!.slice(1)}`).join("; ")}. Wake its cook, or reclaim its lease for a fresh one.
            </>
          ) : (
            <>
              <b>
                {s.rows.length} {s.rows.length === 1 ? "station" : "stations"}
              </b>
              , each with a live cook. Nothing here waits on you.
            </>
          )}
        </p>
      )}
      {s.missing.map((m) => <Missing key={m.file} file={m.file} why={m.why} />)}
      {s.leases && <Missing file={s.leases.file} why={s.leases.why} />}
      {s.pending && !s.rows.length ? (
        <Empty>Reading git…</Empty>
      ) : !s.rows.length ? (
        !s.missing.length && <Empty>No station worktrees in {s.stations}/.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Station</th>
              <th scope="col">Needs you</th>
              <th scope="col">Branch</th>
              <th scope="col">Last commit</th>
              <th scope="col">Changed</th>
              <th scope="col">Lease</th>
            </tr>
          </thead>
          <tbody>
            {s.rows.map((r) => (
              <tr key={r.name}>
                <th scope="row">{r.name}</th>
                <td>{r.needs && <strong>{r.needs}</strong>}</td>
                {r.unread ? (
                  <td colSpan={3}>{r.unread}</td>
                ) : (
                  <>
                    <td>
                      {r.branch ?? `detached at ${r.head}`}
                      {r.notes.includes("locked") && " (locked)"}
                    </td>
                    <td>{r.committed !== null && <Age since={r.committed} />}</td>
                    <td>{r.dirty! + r.untracked! === 0 ? "clean" : `${r.dirty} tracked, ${r.untracked} untracked`}</td>
                  </>
                )}
                <td>{r.lease && "state" in r.lease && r.lease.heartbeat !== null ? <>{r.lease.state}{r.lease.holder && ` by ${r.lease.holder}`}, last heartbeat <Age since={r.lease.heartbeat} />{r.lease.busy && `, running ${r.lease.busy.verb}`}</>: leaseText(r.lease, s.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
