"use client";
// The display's frame: a skip link, the top bar (kitchen, stream state, Appearance), the sidebar of
// modules with icon, name and badge, and the open module under its h1. From makersketch's
// app/page.tsx; the module list, names and the chef come from the kitchen's DashConfig.
//
// Number keys open configured modules, `/` searches the sidebar, and focused Views take precedence.
// The open module is in the hash (#ci), so a reload or a link keeps it.
// Every write carries the owner key (owner.ts): `dash open` hands the page a one-time code for it, never the key.
// `only` (app/embed/<module>) shows that one module without the frame, for Play Pen: no top bar, sidebar or module
// keys, but the stream's state while it is not live, and Read only while the page holds no key.
import { ChevronRight, Layers, Menu, Puzzle } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DashConfig, ModuleDef, Sources, Written } from "../contract";
import { Age, Badge, Empty, Missing } from "../ui/ui";
import Appearance from "./appearance";
import { fromHash, inField, keyAction, moduleKey } from "./keys";
import { reading, useLive, type Phase } from "./live";
import { ownerKey, useOwner, watchOwnerCode } from "./owner";
import { ScrollPane } from "./scroll-pane";
import "./shell.css";

// Loaded after the first paint, out of the initial JS: no tooltip is needed before a hover or focus.
const Tooltips = lazy(() => import("../ui/tips").then((m) => ({ default: m.Tooltips })));

/** The parts of a module the page needs; derive and the rest stay on the server. */
export type ShellModule = Pick<ModuleDef<Sources, any>, "id" | "title" | "icon" | "View">;

export type ShellProps = {
  config: Pick<DashConfig, "kitchen" | "chef" | "modules" | "navigation" | "stackTools">;
  /** By id. An id in config.modules with no entry here shows as Missing. */
  modules: Record<string, ShellModule>;
  /** Show only this module, without the top bar or sidebar. */
  only?: string;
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

const noTools: readonly string[] = [];
const phone = "(max-width: 900px)";

export function Shell({ config, modules, only }: ShellProps) {
  const { navigation, stackTools = noTools } = config;
  const ids = useMemo(() => (only ? [only] : config.modules), [only, config.modules]);
  const rail = useMemo(() => {
    if (only) return ids;
    const hideHealth = ids.includes("overview");
    return ids.filter((m) => !stackTools.includes(m) && !(hideHealth && m === "health"));
  }, [only, ids, stackTools]);
  const [id, setId] = useState(rail[0]);
  const [drawer, setDrawer] = useState(false);
  const [stack, setStack] = useState(false);
  const [query, setQuery] = useState("");
  const readOnly = !useOwner();
  const search = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const stackButton = useRef<HTMLButtonElement>(null);
  const toolList = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const first = rail[0];
  const { seen, phase, at } = useLive(id);

  const go = useCallback((next: string) => {
    setDrawer(false);
    setStack(false);
    if (location.hash.startsWith(`#${next}/`)) {
      location.replace(`#${next}`);
      return;
    }
    history.replaceState(null, "", `#${next}`);
    setId(next);
  }, []);

  const open = useCallback((tools: boolean) => {
    if (matchMedia(phone).matches) setDrawer(true);
    setStack(tools);
    if (!tools) requestAnimationFrame(() => search.current?.focus());
  }, []);

  useEffect(() => {
    if (stack) toolList.current?.querySelector("a")?.focus();
  }, [stack]);

  useEffect(() => {
    // The drawer has a backdrop. On desktop, dismiss Stack tools on an actual outside press.
    if (drawer || !stack) return;
    const close = (e: PointerEvent) => {
      if (e.target instanceof Node && !nav.current?.contains(e.target)) setStack(false);
    };
    addEventListener("pointerdown", close, true);
    return () => removeEventListener("pointerdown", close, true);
  }, [drawer, stack]);

  useEffect(() => {
    const narrow = matchMedia(phone);
    const reset = () => {
      setDrawer(false);
      setStack(false);
    };
    narrow.addEventListener("change", reset);
    return () => narrow.removeEventListener("change", reset);
  }, []);

  useEffect(() => watchOwnerCode(), []);

  useEffect(() => {
    const read = () => {
      const h = fromHash(location.hash, ids);
      if (h) {
        if (h === "overview" && (location.hash === "#health" || location.hash.startsWith("#health/"))) {
          history.replaceState(null, "", "#overview");
        }
        setId(h);
      } else if (!location.hash) setId(first);
    };
    read();
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, [ids, first]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (only || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) return;
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (stack) {
          setStack(false);
          stackButton.current?.focus();
        } else if (drawer) {
          setDrawer(false);
          menu.current?.focus();
        } else return;
        e.preventDefault();
        return;
      }
      if (e.repeat) return;
      const action = keyAction({
        key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inField: inField(e.target),
      }, rail, navigation, stackTools, stack);
      if (!action) return;
      e.preventDefault();
      if ("go" in action) {
        go(action.go);
        if (drawer || stack) main.current?.focus();
      } else if ("stack" in action) {
        open(true);
      } else {
        open(false);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [only, rail, navigation, stackTools, stack, drawer, go, open]);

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
  const shown = rail.filter((m) => !q || m.includes(q) || titleOf(modules, m).toLowerCase().includes(q));
  const mod = id ? modules[id] : undefined;
  const section = id ? seen?.sections[id] : undefined;
  const row = (m: string, k?: string) => {
    const Icon = modules[m]?.icon ?? Puzzle;
    const title = titleOf(modules, m);
    const value = seen?.badges[m];
    return (
      <a key={m} href={`#${m}`} aria-current={m === id ? "page" : undefined} aria-keyshortcuts={k}
        data-tip={k ? `${title} (${k})` : title} onClick={(e) => {
          e.preventDefault();
          go(m);
          if (drawer || stack) main.current?.focus();
        }}>
        <span className="key" aria-hidden>{k}</span>
        <Icon className="ico" size={18} aria-hidden />
        <span className="name">{title}</span>
        {value != null && <Badge value={value} label={badgeLabel(title, value, config.chef)} />}
      </a>
    );
  };

  const page = (
    <main ref={main} id="main" tabIndex={-1} data-module={id}>
      {/* The shell draws each module's h1, so it is always the first heading read. Views start at h2. */}
      <h1>{id ? titleOf(modules, id) : config.kitchen}</h1>
      {/* The module's sheet of paper, filling the rest of the page. Busy while its sources are still being read. */}
      <ScrollPane key={id} label="Module content">
        <div className="sheet sk" aria-busy={!!mod && (section === undefined ? phase !== "live" : reading(section))}>
          {!id ? (
            <Missing file="dash.config.ts" why="lists no modules." />
          ) : !mod ? (
            <Missing file={`modules/${id}/`} why={`dash.config.ts lists ${id}, but no module has that id.`} />
          ) : section === undefined ? (
            <Empty>{phase === "live" ? `The server sent no section for ${id}.` : "Reading the sources…"}</Empty>
          ) : (
            <Suspense fallback={<div aria-busy><Empty>Loading {mod.title}…</Empty></div>}>
              <mod.View section={section} write={write} />
            </Suspense>
          )}
        </div>
      </ScrollPane>
    </main>
  );

  if (only) {
    return (
      <div className="dash embed">
        <Suspense>
          <Tooltips />
        </Suspense>
        {(phase !== "live" || readOnly) && (
          <p className="embed-state">
            {phase !== "live" && <Status phase={phase} at={at} />}
            {readOnly && <span className="dash-read-only" role="status">Read only</span>}
          </p>
        )}
        {page}
      </div>
    );
  }

  return (
    <div className="dash">
      <Suspense>
        <Tooltips />
      </Suspense>
      <a className="skip btn small" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById("main")?.focus())}>
        <span>Skip to content</span>
      </a>
      <header className="top">
        <button ref={menu} className="drawer-toggle" type="button" aria-label="Modules"
          aria-controls="module-nav" aria-expanded={drawer} onClick={() => {
            if (drawer) {
              setDrawer(false);
              setStack(false);
            } else open(false);
          }}>
          <Menu size={17} aria-hidden /><span>Modules</span>
        </button>
        <a className="brand" href={first ? `#${first}` : "#"} onClick={(e) => (e.preventDefault(), first && go(first))}>
          {config.kitchen}
        </a>
        <Status phase={phase} at={at} />
        {readOnly && <span className="dash-read-only" role="status">Read only</span>}
        <Appearance />
      </header>
      <div className="wrap">
        {drawer && <div className="drawer-backdrop" aria-hidden="true" onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            setDrawer(false);
            setStack(false);
            menu.current?.focus();
          }} />}
        <nav ref={nav} id="module-nav" className={`side tabs${drawer ? " drawer-open" : ""}`} aria-label="Modules">
          <h2 className="tabs-title">Modules</h2>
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
                  if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
                  if (e.key === "Escape" && (query || (!drawer && !stack))) {
                    e.preventDefault();
                    if (query) setQuery("");
                    else e.currentTarget.blur();
                  } else if (e.key === "Enter" && shown[0]) {
                    go(shown[0]);
                    setQuery("");
                    main.current?.focus();
                  }
                }}
              />
            </span>
          </label>
          {shown.map((m) => row(m, moduleKey(m, rail.indexOf(m), navigation)))}
          {stackTools.length > 0 && (
            <>
              <button ref={stackButton} className="stack-toggle" type="button" aria-expanded={stack}
                aria-controls="stack-tools" aria-keyshortcuts="0" onClick={() => setStack(!stack)}>
                <span className="key" aria-hidden>0</span><Layers size={16} aria-hidden /><span>Stack tools</span><ChevronRight size={12} aria-hidden />
              </button>
              <div id="stack-tools" ref={toolList} hidden={!stack}>
                {stack && stackTools.map((m, index) => row(m, String(index + 1)))}
              </div>
            </>
          )}
          {q && !shown.length && <p className="keys hand">No module matches “{query}”.</p>}
        </nav>
        {page}
      </div>
    </div>
  );
}
