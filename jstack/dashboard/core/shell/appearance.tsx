"use client";
// The Appearance menu: @open-coding-tools/design's `.look` markup (docs.css draws it), driven by
// React instead of the design's appearance.js. Native radios, so arrows and Space work; Escape or a
// click outside closes it and focus returns to its button. The storage prefix is <html data-store>.
import { useEffect, useRef, useState } from "react";

const SCHEMES = [
  { id: "sketchbook", name: "Sketchbook" },
  { id: "classic", name: "Blue" },
  { id: "clean", name: "Clean" },
] as const;
const MODES = [
  { id: "", name: "Auto", long: "Auto (as this device)" },
  { id: "light", name: "Light", long: "Light" },
  { id: "dark", name: "Dark", long: "Dark" },
] as const;

function apply(scheme: string, mode: string) {
  const root = document.documentElement;
  root.dataset.scheme = scheme;
  if (mode) root.dataset.mode = mode;
  else delete root.dataset.mode;
  // Sketchbook styles bare elements, so its sheets are on only in that scheme.
  for (const link of document.querySelectorAll<HTMLLinkElement>("link.sketchbook-only")) link.media = scheme === "sketchbook" ? "all" : "not all";
  const store = root.dataset.store || "design";
  try {
    localStorage.setItem(`${store}.scheme`, scheme);
    if (mode) localStorage.setItem(`${store}.mode`, mode);
    else localStorage.removeItem(`${store}.mode`);
  } catch {}
}

export default function Appearance() {
  const [scheme, setScheme] = useState<string>();
  const [mode, setMode] = useState("");
  const box = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    // The early script picked the look before the first paint; read it back.
    setScheme(document.documentElement.dataset.scheme ?? "sketchbook");
    setMode(document.documentElement.dataset.mode ?? "");
    const close = (e: Event) => {
      const look = box.current;
      if (!look?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !look.contains(e.target as Node)) {
        look.open = false;
        if (e instanceof KeyboardEvent) look.querySelector("summary")?.focus();
      }
    };
    addEventListener("pointerdown", close);
    addEventListener("keydown", close);
    return () => (removeEventListener("pointerdown", close), removeEventListener("keydown", close));
  }, []);

  const pick = (s: string, m: string) => (apply(s, m), setScheme(s), setMode(m));
  const now = scheme && `${SCHEMES.find((s) => s.id === scheme)?.name ?? scheme} · ${MODES.find((m) => m.id === mode)?.name}`;

  return (
    <details className="look" ref={box}>
      <summary className="btn small" aria-label={now ? `Appearance: ${now}` : "Appearance"}>
        <span>
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" />
          </svg>
          <span className="look-now">{now}</span>
        </span>
      </summary>
      <div className="look-menu sk">
        <fieldset>
          <legend>Colour scheme</legend>
          {SCHEMES.map((s) => (
            <label key={s.id}>
              <input type="radio" name="look-scheme" value={s.id} checked={scheme === s.id} onChange={() => pick(s.id, mode)} />
              {s.name}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Light or dark</legend>
          {MODES.map((m) => (
            <label key={m.id}>
              <input type="radio" name="look-mode" value={m.id} checked={scheme !== undefined && mode === m.id} onChange={() => pick(scheme ?? "sketchbook", m.id)} />
              {m.long}
            </label>
          ))}
        </fieldset>
      </div>
    </details>
  );
}
