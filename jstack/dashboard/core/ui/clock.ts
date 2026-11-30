"use client";
import { useSyncExternalStore } from "react";

// One 1 s clock for every age on the page: only the components that print one subscribe, so a tick
// re-renders those leaves and nothing above them. From makersketch's app/now.ts.
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  if (!listeners.size) {
    now = Date.now();
    timer = setInterval(() => ((now = Date.now()), listeners.forEach((l) => l())), 1000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) clearInterval(timer);
  };
}

const read = () => now;
// On the server or while hydrating: the time of that render, the same on back-to-back calls as React requires.
const readServer = () => {
  const t = Date.now();
  if (Math.abs(t - now) >= 1000) now = t;
  return now;
};

/** The time now in ms, updated each second while the calling component is mounted. */
export const useNow = (): number => useSyncExternalStore(subscribe, read, readServer);

/** Subscribe to a value of the clock, so a tick renders only when the value changes. */
export function useClockValue<T extends boolean | number | string>(value: (time: number) => T): T {
  return useSyncExternalStore(subscribe, () => value(read()), () => value(readServer()));
}

/** "3 s ago", "4 min ago", "2 h ago", "5 days ago": a timestamp in place of a spinner. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.round(ms / 60_000)} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
}
