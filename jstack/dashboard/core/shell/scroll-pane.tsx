"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import "./shell.css";

export function ScrollPane({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  const body = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const pane = body.current;
    const bar = thumb.current;
    if (!pane || !bar) return;
    const position = () => {
      bar.style.insetInlineStart = `${100 * Math.max(0, pane.scrollTop) / pane.scrollHeight}%`;
    };
    const measure = () => {
      const { clientHeight, scrollHeight } = pane;
      setOverflow(scrollHeight > clientHeight);
      if (scrollHeight > clientHeight) {
        bar.style.inlineSize = `${100 * clientHeight / scrollHeight}%`;
        position();
      }
    };
    const sizes = new ResizeObserver(measure);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(pane);
      for (const child of pane.children) sizes.observe(child);
      measure();
    };
    const changes = new MutationObserver(observe);
    changes.observe(pane, { childList: true });
    pane.addEventListener("scroll", position, { passive: true });
    observe();
    return () => {
      sizes.disconnect();
      changes.disconnect();
      pane.removeEventListener("scroll", position);
    };
  }, []);

  return (
    <div className={className ? `scroll-pane ${className}` : "scroll-pane"}>
      <div ref={body} className="scroll-pane-body" role={label ? "region" : undefined} aria-label={label} tabIndex={overflow ? 0 : undefined}>
        {children}
      </div>
      <div className="scroll-pane-progress" aria-hidden="true" hidden={!overflow}><span ref={thumb} /></div>
    </div>
  );
}
