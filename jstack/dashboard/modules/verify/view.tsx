"use client";
import { useEffect, useState } from "react";
import type { ViewProps } from "../../core/contract";
import { Empty, Missing } from "../../core/ui/ui";
import { LANE_NAMES } from "../board/face";
import type { CardVerification, Verify } from "./index";
import "./verify.css";

const stateLabel = {
  verified: "Verified", failed: "Verification failed", running: "Verification running", queued: "Verification queued", unverified: "Not verified",
};
const automaticLabel = { queued: "Queued", running: "Running", passed: "Passed, no verdict recorded", failed: "Failed" };
const date = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: "UTC" });

function RecordedDate({ value }: { value: string }) {
  const at = Date.parse(value);
  return Number.isFinite(at) ? <time dateTime={value}>{date.format(at)} UTC</time> : null;
}

function CheckRecord({ check }: { check: CardVerification["checks"][number] }) {
  const { verified, automatic, claim } = check;
  return <li>
    <strong>{check.text}</strong>
    <p>{verified ? <><b>{verified.result === "pass" ? "Verified pass" : "Recorded failure"}</b> · {verified.by} · <RecordedDate value={verified.at} />{verified.note && <>. {verified.note}</>}</>
      : automatic ? <><b>{automaticLabel[automatic.state]}</b>{automatic.detail && <>. {automatic.detail}</>}</>
      : <b>No verdict recorded</b>}</p>
    {check.command ? <p>Command: <code>{check.command}</code></p> : check.why && <p>Visual check: {check.why}</p>}
    {claim && <p>Reported {claim.result === "pass" ? "pass" : "failure"} by {claim.by} · <RecordedDate value={claim.at} />{claim.note && <>: {claim.note}</>}. Reference: <code>{claim.evidence}</code>.</p>}
  </li>;
}

function CardRecord({ card, picked }: { card: CardVerification; picked: string }) {
  const unresolved = card.state === "verified" ? undefined : card.checks.find(check => check.verified?.result !== "pass");
  return <li className="verify-item sk" data-state={card.state}>
    <details open={card.id === picked || undefined}>
      <summary>
        <span className="verify-title">{card.title} <code>{card.id}</code></span>
        <span className="verify-meta"><b>{stateLabel[card.state]}</b> · {card.passed}/{card.checks.length} checks verified · Board: {LANE_NAMES[card.status]}</span>
        {unresolved && card.id !== picked && <span className="verify-meta">{unresolved.text}</span>}
      </summary>
      <p><a href={`#board/${encodeURIComponent(card.id)}`}>Open card {card.id}</a></p>
      {card.run && <p>Recorded run: <code>{card.run.commit}</code>{card.run.landed === true && " · landed"}.</p>}
      {card.checks.length ? <ul className="verify-checks">{card.checks.map(check => <CheckRecord key={check.id} check={check} />)}</ul>
        : <p>No acceptance checks were recorded.</p>}
    </details>
  </li>;
}

export default function VerifyView({ section: s }: ViewProps<Verify>) {
  const [card, setCard] = useState("");
  useEffect(() => {
    const read = () => {
      const id = /^#verify\/([A-Z][A-Z0-9]*-[1-9][0-9]*)$/.exec(location.hash)?.[1];
      setCard(id ?? "");
    };
    read();
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);

  if (!s.ok) return s.pending ? <Empty>{s.why}</Empty> : <Missing file={s.file} why={s.why} />;
  const visible = card ? s.cards.filter(record => record.id === card) : s.cards;
  const completed = visible.filter(record => record.status === "done");
  const passed = completed.filter(record => record.state === "verified").length;
  const open = visible.filter(record => record.status !== "done");
  const installed = s.managed?.endToEnd?.state === "verified";
  const review = s.managed?.review;

  return <div className="verify-page">
    <header>
      <h2>{card && open.length ? "Open card verification" : `${passed} of ${completed.length} completed cards verified`}</h2>
      <p>Play Pen’s crew verifies cards. Nothing to sign off here.</p>
      {s.managed && <p><strong>{installed ? "Installed workflow verified" : "Installed workflow not verified end to end"}</strong>.
        {review?.state === "fixture" && " Independent review was proven in a fixture, not on the installed path."}
        {review?.reason && ` ${review.reason}`}</p>}
      <p><a href="#board/dependencies">Board dependencies and installed evidence</a></p>
    </header>
    {s.problems.map((p) => <Missing key={p.file + p.why} file={p.file} why={p.why} />)}
    <label className="verify-filter">Card <select value={card} onChange={e => {
      const selected = e.target.value;
      setCard(selected);
      location.hash = selected ? `verify/${encodeURIComponent(selected)}` : "verify";
    }}>
      <option value="">All cards</option>
      {card && !visible.length && <option value={card}>{card}</option>}
      {s.cards.map(row => <option key={row.id} value={row.id}>{row.id} · {row.title}</option>)}
    </select></label>
    {completed.length > 0 && <section aria-labelledby="verify-completed">
      <h3 id="verify-completed">Completed cards</h3>
      <ul className="verify-list">{completed.map(row => <CardRecord key={row.id} card={row} picked={card} />)}</ul>
    </section>}
    {open.length > 0 && <details className="verify-open" open={!!card || undefined}>
      <summary>Open cards with check records ({open.length})</summary>
      <ul className="verify-list">{open.map(row => <CardRecord key={row.id} card={row} picked={card} />)}</ul>
    </details>}
    {card && !visible.length && <p>No verification record for {card}.</p>}
  </div>;
}
