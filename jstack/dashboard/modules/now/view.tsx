"use client";
// The first screen, as DB1's cold readers read it best (work/experiments/db1.tsv, a4): needs you, cooks and today
// on the left, every lane verdict in a column of its own on the right, so all four answers fit one screen.
import type { ReactNode } from "react";
import type { ViewProps } from "../../core/contract";
import { Missing } from "../../core/ui/ui";
import { age } from "../agents";
import type { Now, Part } from "./index";
import "./now.css";

/** The part's answer, or why it can't say: still reading, or Missing naming the file. */
function show<T>(p: Part<T>, body: (v: T) => ReactNode) {
  if (p.ok) return body(p.value);
  return p.pending ? <p>{p.why}</p> : <Missing file={p.file} why={p.why} />;
}
const Strong = ({ when, children }: { when: boolean; children: ReactNode }) => (when ? <strong>{children}</strong> : <>{children}</>);
const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section aria-labelledby={`now-${id}`}>
    <h2 id={`now-${id}`}>{title}</h2>
    {children}
  </section>
);

function Needs({ s }: { s: Now }) {
  return show(s.needs, (v) =>
    v.length ? (
      <table>
        <tbody>
          {v.map((n) => (
            <tr key={n.id}>
              <td>{n.id}</td>
              <td>{n.title}</td>
              <td>
                <strong>{n.ask}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <p>Nothing needs you: no card to mark Ready or Done, no suggestion to answer.</p>
    ),
  );
}

function Cooks({ s }: { s: Now }) {
  return show(s.cooks, (v) =>
    v.length ? (
      <table>
        <thead>
          <tr>
            <th scope="col">Cook</th>
            <th scope="col">State</th>
            <th scope="col">Last change</th>
            <th scope="col">Doing</th>
          </tr>
        </thead>
        <tbody>
          {v.map((c) => (
            <tr key={c.name}>
              <td>{c.name}</td>
              <td>
                <Strong when={c.state === "stuck" || c.state === "failed"}>{c.state}</Strong>
              </td>
              <td>{c.since === null ? "never" : `${age(s.at - c.since)} ago`}</td>
              <td>{c.note ?? `${c.doing ?? "nothing in progress"} (${c.done} of ${c.total})`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <p>No cook has a to-do list.</p>
    ),
  );
}

function Plates({ s }: { s: Now }) {
  return show(s.plates, (v) =>
    v.length ? (
      <table>
        <thead>
          <tr>
            <th scope="col">Slice</th>
            <th scope="col">Verdict</th>
            <th scope="col">Commit</th>
          </tr>
        </thead>
        <tbody>
          {v.map((p) => (
            <tr key={p.slice}>
              <td>{p.slice}</td>
              <td>
                <Strong when={p.verdict !== "PASS"}>{p.verdict}</Strong>
              </td>
              <td>
                <code>{p.commit ?? "none named"}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <p>No lane has judged a plate yet.</p>
    ),
  );
}

function Today({ s }: { s: Now }) {
  return (
    <>
      <table>
        <tbody>
          <tr>
            <td>Decisions today</td>
            <td>{show(s.decisions, (n) => n)}</td>
          </tr>
          <tr>
            <td>Faults turned into kitchen changes</td>
            <td>{show(s.faults, (f) => `${f.changed} of ${f.logged} logged today`)}</td>
          </tr>
        </tbody>
      </table>
      {show(s.hypotheses, (h) =>
        h.measured ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Hypotheses: measured</th>
                <th scope="col">Before ({h.from})</th>
                <th scope="col">After ({h.to})</th>
              </tr>
            </thead>
            <tbody>
              {h.rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{r.before}</td>
                  <td>{r.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>Hypotheses: not measured, only one wave so far.</p>
        ),
      )}
    </>
  );
}

export default function NowView({ section: s }: ViewProps<Now>) {
  return (
    <div className="now">
      <div className="col">
        <Section id="needs" title="Needs you">
          <Needs s={s} />
        </Section>
        <Section id="cooks" title="Cooks">
          <Cooks s={s} />
        </Section>
        <Section id="today" title="Today">
          <Today s={s} />
        </Section>
      </div>
      <div className="col">
        <Section id="plates" title="Lane verdicts">
          <Plates s={s} />
        </Section>
      </div>
    </div>
  );
}
