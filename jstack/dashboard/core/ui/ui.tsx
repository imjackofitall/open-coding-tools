"use client";
// The display's small parts, drawn in @open-coding-tools/design's schemes. From makersketch's
// app/ui.tsx and app/age.tsx. Menu, Confirm and TableScroll move here with the first module that uses them.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Badge as BadgeValue } from "../contract";
import { ago, useClockValue } from "./clock";
import "./ui.css";

/** Whether a badge has anything to say: null, 0 and "" draw nothing. */
export const shows = (value: BadgeValue | undefined): value is number | string => value != null && value !== 0 && value !== "";

/** A count or word that needs the chef. `label` is what a screen reader and the tooltip read: its meaning, not only its number. */
export function Badge({ value, label }: { value: BadgeValue | undefined; label: string }) {
  if (!shows(value)) return null;
  return (
    <span className="badge pill" role="img" aria-label={label} data-tip={label}>
      {value}
    </span>
  );
}

/** A source that could not be read: says so and names the file. Never a zero or an empty list.
 *  Drawn as the design's "Heads up" callout. */
export function Missing({ file, why }: { file: string; why: string }) {
  return (
    <div className="missing sk callout heads-up" role="status">
      <p>
        <strong>Missing</strong> {why}
        <span>{file}</span>
      </p>
    </div>
  );
}

/** Nothing to show, said in words. */
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

/** How long ago `since` (ms since the epoch) was, kept current. */
export function Age({ since }: { since: number }) {
  return <time dateTime={new Date(since).toISOString()}>{useClockValue((now) => ago(now - since))}</time>;
}

/** Place a tooltip beside its pointer or keyboard anchor, flipping at the window's edges. */
export function positionTooltip(el: HTMLElement, point: { x: number; y: number }, { width, height }: { width: number; height: number } = el.getBoundingClientRect()) {
  const x = point.x + 12 + width <= innerWidth - 8 ? point.x + 12 : point.x - width - 12;
  const y = point.y + 16 + height <= innerHeight - 8 ? point.y + 16 : point.y - height - 12;
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
}

/** The page's one tooltip, for every `data-tip`: beside the pointer on hover, under the control on
 *  focus, in the top layer so a dialog cannot clip it, read by assistive technology, closed by Escape.
 *  Mount once. */
export function Tooltips() {
  const [tip, setTip] = useState<{ target: HTMLElement; text: string } | null>(null);
  const id = useId();
  const el = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLElement | null>(null);
  const anchor = useRef({ x: 0, y: 0 });
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const bounds = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    let pending: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let pressed = false;
    const stopHover = () => { clearTimeout(timer); pending = null; };
    const dismiss = () => {
      stopHover();
      cancelAnimationFrame(frame);
      frame = 0;
      pointer.current = null;
      if (!target.current) return;
      target.current = null;
      bounds.current = null;
      setTip(null);
    };
    const place = (t: HTMLElement, r = t.getBoundingClientRect()) => {
      if (!t.isConnected || !t.dataset.tip) return;
      target.current = t;
      anchor.current = { x: r.left, y: r.top };
      const text = t.dataset.tip;
      setTip((old) => (old?.target === t && old.text === text ? old : { target: t, text }));
    };
    const closest = (e: Event) => (e.target as Element).closest?.<HTMLElement>("[data-tip]");
    const hover = (e: PointerEvent) => {
      const t = closest(e);
      if (!t || e.pointerType === "touch" || pressed || t === pending || t === target.current) return;
      dismiss();
      pointer.current = { x: e.clientX, y: e.clientY };
      pending = t;
      timer = setTimeout(() => { pending = null; place(t); }, 140);
    };
    const focus = (e: FocusEvent) => {
      const t = closest(e);
      if (!t || pressed) return;
      dismiss();
      place(t);
    };
    const move = (e: PointerEvent) => {
      if (!(pending ?? target.current)?.contains(e.target as Node)) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (frame || !bounds.current) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (el.current?.isConnected && pointer.current && bounds.current) positionTooltip(el.current, pointer.current, bounds.current);
      });
    };
    const focused = (t: HTMLElement | null): t is HTMLElement => !!t?.isConnected && t === document.activeElement;
    const hide = (e: PointerEvent | FocusEvent) => {
      const t = closest(e);
      if (!t || (t !== target.current && t !== pending) || t.contains(e.relatedTarget as Node | null)) return;
      if (e.type === "pointerout" && !pointer.current && focused(t)) return;
      dismiss();
    };
    const press = () => { pressed = true; dismiss(); };
    const release = () => { pressed = false; };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };
    const scrolled = () => {
      const t = target.current;
      if (!pointer.current && focused(t) && el.current && bounds.current) {
        const r = t.getBoundingClientRect();
        anchor.current = { x: r.left, y: r.top };
        positionTooltip(el.current, { x: r.left, y: r.bottom }, bounds.current);
      } else dismiss();
    };
    addEventListener("pointerover", hover);
    addEventListener("pointermove", move, { passive: true });
    addEventListener("pointerdown", press, true);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    addEventListener("focusin", focus);
    addEventListener("pointerout", hide);
    addEventListener("focusout", hide);
    addEventListener("keydown", escape, true);
    addEventListener("scroll", scrolled, { passive: true, capture: true });
    addEventListener("resize", scrolled);
    // A live update can remove, move or rename the trigger without a pointer event.
    const gone = setInterval(() => {
      const t = target.current;
      if (!t) return;
      if (!t.isConnected) return dismiss();
      const r = t.getBoundingClientRect();
      if (Math.abs(r.left - anchor.current.x) > 1 || Math.abs(r.top - anchor.current.y) > 1) scrolled();
      else if (!t.dataset.tip) dismiss();
      else place(t, r);
    }, 400);
    return () => {
      clearInterval(gone);
      stopHover();
      cancelAnimationFrame(frame);
      removeEventListener("pointerover", hover);
      removeEventListener("pointermove", move);
      removeEventListener("pointerdown", press, true);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
      removeEventListener("focusin", focus);
      removeEventListener("pointerout", hide);
      removeEventListener("focusout", hide);
      removeEventListener("keydown", escape, true);
      removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", scrolled);
    };
  }, []);
  useLayoutEffect(() => {
    const d = el.current;
    const t = tip?.target;
    if (!d?.isConnected || !t?.isConnected) return;
    // The top layer escapes overflow and transformed ancestors and keeps a modal's accessible subtree.
    d.showPopover();
    const place = () => {
      const r = t.getBoundingClientRect();
      bounds.current = d.getBoundingClientRect();
      positionTooltip(d, pointer.current ?? { x: r.left, y: r.bottom }, bounds.current);
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(d);
    t.setAttribute("aria-describedby", [t.getAttribute("aria-describedby"), id].filter(Boolean).join(" "));
    return () => {
      resize.disconnect();
      bounds.current = null;
      const remaining = t.getAttribute("aria-describedby")?.split(/\s+/).filter((value) => value !== id).join(" ");
      if (remaining) t.setAttribute("aria-describedby", remaining);
      else t.removeAttribute("aria-describedby");
    };
  }, [tip, id]);
  return tip
    ? createPortal(
        <div ref={el} id={id} className="app-tip" role="tooltip" popover="manual">
          {tip.text}
        </div>,
        tip.target.closest("dialog[open]") ?? document.body,
      )
    : null;
}
