// What the app's root layout puts on <html> and in <head> so the display wears
// @open-coding-tools/design: its stylesheets and self-hosted fonts, served from this origin by
// design-route.ts at DESIGN_BASE, and its early script that picks the look before the first paint.
// No inline script, so `default-src 'self'` holds.
import type { DashConfig } from "../contract";

export const DESIGN_BASE = "/design";

/** <html>'s attributes: the kitchen's default scheme and the storage prefix for the reader's pick. */
export const htmlAttrs = (config: Pick<DashConfig, "kitchen" | "design">) => ({
  lang: "en",
  // The design calls Blue `classic`.
  "data-scheme": config.design.scheme === "blue" ? "classic" : config.design.scheme,
  "data-store": `${config.kitchen}.dashboard`,
  // The early script may change data-scheme and data-mode before React hydrates.
  suppressHydrationWarning: true,
});

const sheets: [file: string, sketchbookOnly: boolean][] = [
  ["themes", false],
  ["docs", false],
  // Sketchbook styles bare elements: on only in that scheme (the early script and Appearance switch it).
  ["fonts", true],
  ["sketchbook", true],
  ["sketchbook-docs", false],
  ["components", false],
];

export function DesignHead() {
  return (
    <>
      {sheets.map(([file, only]) => (
        <link key={file} rel="stylesheet" href={`${DESIGN_BASE}/css/${file}.css`} className={only ? "sketchbook-only" : undefined} suppressHydrationWarning />
      ))}
      <script src={`${DESIGN_BASE}/js/appearance-early.js`} />
    </>
  );
}

/** Sketchbook's wobble filters (#w1, #w2), as the design's page layout (eleventy/layout.njk) writes
 *  them: the same markup, once, first in <body>. A CSS filter can only point at a filter in its own
 *  page, so each page carries them. A test holds this to the layout's copy. */
export const FILTERS = `<defs>
    <filter id="w1">
      <feTurbulence type="fractalNoise" baseFrequency="0.019" numOctaves="3" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.6" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="w2">
      <feTurbulence type="fractalNoise" baseFrequency="0.026" numOctaves="2" seed="21" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="3.4" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  </defs>`;

export const DesignFilters = () => <svg className="filters" aria-hidden="true" dangerouslySetInnerHTML={{ __html: FILTERS }} />;
