"use client";
// The display's frame: a skip link, the top bar (kitchen, stream state, Appearance), the sidebar of
// modules with icon, name and badge, and the open module under its h1. From makersketch's
// app/page.tsx; the module list, names and the chef come from the kitchen's DashConfig.
//
// Keys: 1 to 9 and 0 open modules in sidebar order, `/` searches the sidebar, Escape leaves the search. A key the
// open module took first (the board's `/` and a typed card id) is the module's.
// The open module is in the hash (#ci), so a reload or a link keeps it.
// Every write carries the owner key (owner.ts): `dash open` hands the page a one-time code for it, never the key.
import { Puzzle, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { DashConfig, ModuleDef, Sources, Written } from "../contract";
import { Age, Badge, Empty, Missing } from "../ui/ui";
import Appearance from "./appearance";
import { fromHash, inField, keyAction, keyFor } from "./keys";
import { reading, useLive, type Phase } from "./live";
import { ownerKey, takeOwnerCode, useOwner } from "./owner";
import "./shell.css";

// Loaded after the first paint, out of the initial JS: no tooltip is needed before a hover or focus.
const Tooltips = lazy(() => import("../ui/tips").then((m) => ({ default: m.Tooltips })));

/** The parts of a module the page needs; derive and the rest stay on the server. */
export type ShellModule = Pick<ModuleDef<Sources, any>, "id" | "title" | "icon" | "View">;

export type ShellProps = {
  config: Pick<DashConfig, "kitchen" | "chef" | "modules">;
  /** By id. An id in config.modules with no entry here shows as Missing. */
  modules: Record<string, ShellModule>;
};

/** What a badge means, for a screen reader and the tooltip. */
export const badgeLabel = (title: string, value: number | string, chef: string) =>
  typeof value === "number" ? `${title}: ${value} waiting on ${chef}` : `${title}: ${value}`;

/** The module's name. A module the kitchen lists but nobody wrote is titled from its id: "ci" reads
 *  "CI", "load-test" reads "Load test". */
// ponytail: ids of two letters or fewer are taken as initials; a module with code names itself.
export const titleOf = (modules: ShellProps["modules"], id: string) =>
  modules[id]?.title ?? (id.length <= 2 ? id.toUpperCase() : id[0]!.toUpperCase() + id.slice(1).replaceAll("-", " "));

function Status({ phase, at }: { phase: Phase; at: number }) {
  if (phase === "live") return <span className="live on" role="status">Live</span>;
  if (phase === "connecting" && !at) return <span className="live" role="status">Connecting…</span>;
  // Stale data is never shown as live: say so, and how old it is. In Sketchbook it is a drawn pill.
  return (
    <span className="live lost pill" role="status">
      Reconnecting{at ? <> · last update <Age since={at} /></> : null}
    </span>
  );
}

export function Shell({ config, modules }: ShellProps) {
  const ids = config.modules;
  const [id, setId] = useState(ids[0]);
  const [query, setQuery] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const readOnly = !useOwner();
  const search = useRef<HTMLInputElement>(null);
  const { seen, phase, at } = useLive(id);

  const go = useCallback((next: string) => {
    if (location.hash.startsWith(`#${next}/`)) {
      location.replace(`#${next}`);
      return;
    }
    history.replaceState(null, "", `#${next}`);
    setId(next);
  }, []);

  useEffect(() => {
    const read = () => {
      const h = fromHash(location.hash, ids);
      if (h) setId(h);
    };
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = keyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, inField: inField(e.target) }, ids);
      if (!action) return;
      e.preventDefault();
      if ("go" in action) go(action.go);
      else search.current?.focus();
    };
    void takeOwnerCode();
    read();
    addEventListener("hashchange", read);
    addEventListener("keydown", key);
    return () => (removeEventListener("hashchange", read), removeEventListener("keydown", key));
  }, [ids, go]);

  useEffect(() => {
    if (id) document.title = `${titleOf(modules, id)} · ${config.kitchen}`;
  }, [id, modules, config.kitchen]);

  const write = useCallback(
    async (action: string, input: unknown): Promise<Written> => {
      try {
        const r = await fetch("/api/write", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-dashboard-owner": ownerKey() },
          body: JSON.stringify({ module: id, action, input }),
        });
        return (await r.json()) as Written;
      } catch (e) {
        return { ok: false, why: `could not reach the display: ${String(e)}` };
      }
    },
    [id],
  );

  const q = query.trim().toLowerCase();
  const shown = ids.filter((m) => !q || m.includes(q) || titleOf(modules, m).toLowerCase().includes(q));
  const mod = id ? modules[id] : undefined;
  const section = id ? seen?.sections[id] : undefined;

  return (
    <div className="dash">
      <Suspense>
        <Tooltips />
      </Suspense>
      <a className="skip btn small" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById("main")?.focus())}>
        <span>Skip to content</span>
      </a>
      <header className="top">
        <a className="brand" href={ids[0] ? `#${ids[0]}` : "#"} onClick={(e) => (e.preventDefault(), ids[0] && go(ids[0]))}>
          {/* The highlighter marks one word: the kitchen's name. */}
          <span className="swipe">{config.kitchen}</span> <small>kitchen display</small>
        </a>
        <Status phase={phase} at={at} />
        <Appearance />
      </header>
      {readOnly && !dismissed && (
        <aside className="read-only-toast sk">
          <p role="status">Read only</p>
          <button className="btn small" type="button" aria-label="Dismiss notification" onClick={() => setDismissed(true)}>
            <span><X size={16} aria-hidden /></span>
          </button>
        </aside>
      )}
      <div className="wrap">
        <nav className="side tabs" aria-label="Modules">
          {/* The system's field: Sketchbook draws its edge. */}
          <label className="field find">
            <span className="wrap">
              <input
                ref={search}
                type="search"
                placeholder="Search modules (/)"
                aria-label="Search modules"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") (setQuery(""), e.currentTarget.blur());
                  else if (e.key === "Enter" && shown[0]) (go(shown[0]), setQuery(""), document.getElementById("main")?.focus());
                }}
              />
            </span>
          </label>
          {shown.map((m) => {
            const Icon = modules[m]?.icon ?? Puzzle;
            const title = titleOf(modules, m);
            const k = keyFor(ids.indexOf(m));
            const value = seen?.badges[m];
            return (
              <a key={m} href={`#${m}`} aria-current={m === id ? "page" : undefined} data-tip={k ? `${title} (${k})` : title} onClick={(e) => (e.preventDefault(), go(m))}>
                {/* Its key, a pill in Sketchbook. A module with no code gets the generic puzzle piece. */}
                <span className="key pill" aria-hidden>{k}</span>
                <Icon className="ico" size={18} aria-hidden />
                <span className="name">{title}</span>
                {value != null && <Badge value={value} label={badgeLabel(title, value, config.chef)} />}
              </a>
            );
          })}
          {q && !shown.length && <p className="keys hand">No module matches “{query}”.</p>}
          <p className="keys hand">
            <span>Its number opens a module;</span> <span><kbd>/</kbd> searches</span>
          </p>
        </nav>
        <main id="main" tabIndex={-1}>
          {/* The shell draws each module's h1, so it is always the first heading read. Views start at h2. */}
          <h1>{id ? titleOf(modules, id) : config.kitchen}</h1>
          {/* The module's sheet of paper, filling the rest of the page. Busy while its sources are still being read. */}
          <div className="sheet sk" key={`sheet-${id}`} aria-busy={!!mod && (section === undefined ? phase !== "live" : reading(section))}>
            {!id ? (
              <Missing file="dash.config.ts" why="lists no modules." />
            ) : !mod ? (
              <Missing file={`modules/${id}/`} why={`dash.config.ts lists ${id}, but no module has that id.`} />
            ) : section === undefined ? (
              <Empty>{phase === "live" ? `The server sent no section for ${id}.` : "Reading the sources…"}</Empty>
            ) : (
              <Suspense
                fallback={
                  <div aria-busy>
                    <Empty>Loading {mod.title}…</Empty>
                  </div>
                }
              >
                <mod.View section={section} write={write} />
              </Suspense>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
