"use client";
// The display's small parts, drawn in @open-coding-tools/design's schemes. From makersketch's
// app/ui.tsx and app/age.tsx. Menu, Confirm and TableScroll move here with the first module that uses them.
// The tooltip is in tips.tsx.
import type { ReactNode } from "react";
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
