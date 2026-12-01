"use client";
// The page's side of the stream (core/contract.ts Subscription and Frame): every badge, plus the
// section of the module on screen. From makersketch's app/page.tsx.
import { useEffect, useState } from "react";
import type { Badge, Frame, StreamMessage } from "../contract";

export type Seen = { badges: Record<string, Badge>; sections: Record<string, unknown> };
/** connecting: no frame yet on this connection. lost: the stream failed; what shows is the last update. */
export type Phase = "connecting" | "live" | "lost";

/** A full frame replaces everything; a patch changes only its keys. A patch before any full frame
 *  is dropped: half a picture must never pass for the whole one. */
export function merge(seen: Seen | null, m: StreamMessage): Seen | null {
  if (m.event === "message") return { badges: m.data.badges ?? {}, sections: m.data.sections ?? {} };
  if (!seen) return null;
  return { badges: { ...seen.badges, ...m.data.badges }, sections: { ...seen.sections, ...m.data.sections } };
}

/** Whether a section is still reading any of its sources: every module marks a part it has not read yet with
 *  `pending: true`. The shell says so as the sheet's aria-busy, so a reader (or first-look) waits for the page. */
export function reading(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  return (v as Record<string, unknown>).pending === true || Object.values(v).some(reading);
}

/** Subscribes to the badges and one module's section. `at`: when the last frame landed. */
export function useLive(module: string | undefined) {
  const [seen, setSeen] = useState<Seen | null>(null);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!module) return;
    let es: EventSource | undefined;
    const take = (event: StreamMessage["event"]) => (e: MessageEvent<string>) => {
      try {
        const data = JSON.parse(e.data) as Frame;
        setSeen((s) => merge(s, { event, data }));
        setAt(Date.now());
        // A socket opening is not yet evidence of a readable frame: only a full frame makes it live.
        if (event === "message") setPhase("live");
      } catch {
        setPhase("lost");
      }
    };
    const connect = () => {
      es?.close();
      setPhase("connecting");
      es = new EventSource(`/api/stream?module=${encodeURIComponent(module)}&updates=patch`);
      es.onmessage = take("message");
      es.addEventListener("patch", take("patch"));
      // EventSource retries by itself; the next full frame makes it live again.
      es.onerror = () => setPhase("lost");
    };
    const offline = () => (es?.close(), setPhase("lost"));
    connect();
    addEventListener("online", connect);
    addEventListener("offline", offline);
    return () => {
      es?.close();
      removeEventListener("online", connect);
      removeEventListener("offline", offline);
    };
  }, [module]);
  return { seen, phase, at };
}
