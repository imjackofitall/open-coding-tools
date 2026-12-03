"use client";
// What needs the chef first: the branch and what is not committed or pushed, then submodules off
// their recorded commit, then worktrees and the last commits.
import type { ReactNode } from "react";
import type { ViewProps } from "../../core/contract";
import { Age, Empty, Missing } from "../../core/ui/ui";
import { against, type Git, type Part, type Worktree } from "./index";

const STATE = { moved: "moved off the recorded commit", conflict: "in conflict", uninitialised: "not checked out", recorded: "at the recorded commit" } as const;
const ORDER = { conflict: 0, moved: 1, uninitialised: 2, recorded: 3 } as const;

/** A part's rows, or why it is missing, naming the command. */
function Shown<T>({ part, children }: { part: Part<T>; children: (value: T) => ReactNode }) {
  if (part.ok) return <>{children(part.value)}</>;
  return part.pending ? <Empty>{part.why}</Empty> : <Missing file={part.command} why={part.why} />;
}

function WorktreeTable({ rows }: { rows: readonly Worktree[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Folder</th>
          <th scope="col">Branch</th>
          <th scope="col" aria-sort="descending">Last commit</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => (
          <tr key={w.path}>
            <td>
              <span data-tip={w.path}>{w.name}</span>
              {w.here && <strong> (this checkout)</strong>}
              {w.locked && " (locked)"}
              {w.prunable && " (prunable: its folder is gone)"}
            </td>
            <td>{w.branch ?? `detached at ${w.head.slice(0, 7)}`}</td>
            <td>{w.committed === null ? "not read" : <Age since={w.committed} />}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const newestFirst = (a: Worktree, b: Worktree) => (b.committed ?? -1) - (a.committed ?? -1);

function Worktrees({ rows }: { rows: readonly Worktree[] }) {
  if (!rows.length) return <Empty>No worktrees.</Empty>;
  const archive = `${rows[0]!.path}/.stations/archive/`;
  const active: Worktree[] = [];
  const archived: Worktree[] = [];
  const detached: Worktree[] = [];
  for (const w of rows) {
    if (w.here) active.push(w);
    else if (w.path.startsWith(archive)) archived.push(w);
    else if (w.branch === null) detached.push(w);
    else active.push(w);
  }
  return (
    <>
      {active.length > 0 ? <WorktreeTable rows={active.sort(newestFirst)} /> : <Empty>No branch checkouts.</Empty>}
      {archived.length > 0 && (
        <details>
          <summary>Archived worktrees ({archived.length})</summary>
          <WorktreeTable rows={archived.sort(newestFirst)} />
        </details>
      )}
      {detached.length > 0 && (
        <details>
          <summary>Detached worktrees ({detached.length})</summary>
          <WorktreeTable rows={detached.sort(newestFirst)} />
        </details>
      )}
    </>
  );
}

export default function GitView({ section: s }: ViewProps<Git>) {
  return (
    <>
      <Shown part={s.head}>
        {(h) => (
          <table>
            <tbody>
              <tr>
                <th scope="row">Branch</th>
                <td>{h.branch ?? `detached at ${h.oid.slice(0, 7)}`}</td>
              </tr>
              <tr>
                <th scope="row">Remote, as of the last fetch</th>
                <td>{against(h, s.remote)}</td>
              </tr>
              <tr>
                <th scope="row">Uncommitted</th>
                <td>{h.uncommitted ? `${h.uncommitted} path${h.uncommitted === 1 ? "" : "s"}` : "nothing"}</td>
              </tr>
            </tbody>
          </table>
        )}
      </Shown>

      <h2>Submodules</h2>
      <Shown part={s.submodules}>
        {(subs) =>
          subs.length ? (
            <table>
              <thead>
                <tr>
                  <th scope="col">Path</th>
                  <th scope="col">Pointer</th>
                  <th scope="col">Checked out</th>
                </tr>
              </thead>
              <tbody>
                {[...subs].sort((a, b) => ORDER[a.state] - ORDER[b.state]).map((m) => (
                  <tr key={m.path}>
                    <td>{m.path}</td>
                    <td>{m.state === "recorded" ? STATE[m.state] : <strong>{STATE[m.state]}</strong>}</td>
                    <td><code>{m.describe ?? m.sha.slice(0, 7)}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No submodules.</Empty>
          )
        }
      </Shown>

      <h2>Worktrees</h2>
      <Shown part={s.worktrees}>
        {(wts) => <Worktrees rows={wts} />}
      </Shown>

      <h2>Last commits</h2>
      <Shown part={s.commits}>
        {(commits) => (
          <table>
            <tbody>
              {commits.map((c) => (
                <tr key={c.sha}>
                  <td><code>{c.sha}</code></td>
                  <td>{c.subject}</td>
                  <td>{c.author}</td>
                  <td><Age since={c.committed} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Shown>
    </>
  );
}
