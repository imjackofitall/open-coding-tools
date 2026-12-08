# @open-coding-tools/design

The documentation look every kitchen's site and dashboard shares, self-contained and internal for
now (`private: true`, used through the repo's npm workspace).

- **Three schemes, light and dark.** Sketchbook (Ben's Sketchbook design system, drawn edges and
  wobble filters), Blue (`classic`, a faint grid and soft shadows) and Clean (plain, hairlines).
  The reader picks with the Appearance menu; `?scheme=` and `?mode=` work in links.
- **Self-hosted fonts.** Bricolage Grotesque, Karla, Caveat and JetBrains Mono, Latin subset,
  OFL 1.1 (licences in `fonts/`). No font service, analytics or CDN is ever asked for anything.
- **Diagrams at build time.** Every `mermaid` block becomes SVG through
  Pele, themed from the scheme's tokens; statechart groups and broken-rule marks take the
  scheme's colours (Sketchbook's pastels in that scheme). A diagram wider than the column is
  laid out again to fit; one that still does not fit is drawn at no less than 80% of full size
  and scrolls sideways, so its words stay readable. On a phone every diagram and drawing shrinks
  to the column instead, so nothing scrolls sideways. No diagram script runs in the browser.
- **Drawings by hand.** `{% drawing "path/name.svg", "caption", step %}` writes an SVG drawing
  into the page, coloured only by the `.art` classes in `css/components.css`, so every scheme and
  mode paints it. One file can hold a series: `<!--from N-->` parts appear from step N, marked
  new there. With `twins: true`, the Markdown twin says the drawing's title and description.
- **The glossary.** `{% glossary "path/terms.md", "pose" %}` draws a filterable glossary from a Markdown
  source: `## Term`, then `- Definition:`, `- Source:`, `- Kitchen:`, `- Synonyms:`. A search that
  matches nothing says so, with the mascot in `pose` beside the line if one is given.
  `@open-coding-tools/design/glossary` exports the parser for other tools, such as a dashboard.
- **For agents.** With `twins: true`, every Markdown page is published beside its HTML.
- **A mascot, as decoration.** With `mascot: { path, print }`, `{% dog "pose" %}` writes
  `path` + pose + `.svg` as an `<img alt="">` (no tab stop, left out of the Markdown twin), and a
  page's `dog: <pose>` puts one at its foot. A page without one prints the `print` pose at its
  foot instead; `dog: false` is a page whose text already draws the dog. A trotting dog trots
  in place on hover, and holds still under reduced motion. `icons: [{ href, sizes }]` sets the
  SVG favicons.

## Use it in an Eleventy site

```js
// eleventy.config.js
import design from "@open-coding-tools/design/eleventy";

export default function (config) {
  config.addPlugin(design, {
    title: "My kitchen",
    label: "Docs",
    store: "my-kitchen.docs",       // localStorage prefix for the reader's scheme and mode
    twins: true,                     // publish each page's Markdown beside it
    base: import.meta.dirname,       // where {% drawing %} and {% glossary %} paths are read from
    sections: [{ id: "home", name: "Start here" }, { id: "guide", name: "Guide" }],
  });
  return { markdownTemplateEngine: "njk" };
}
```

A page joins the sidebar with `section` and `order` in its frontmatter; `nav` shortens its sidebar
name, `parent` (the parent page's URL) indents it and shows it only on that page and its siblings, `eyebrow` adds a label over the title, `swipe` marks one word of the
title with the Sketchbook highlighter, and `summary` is the lede.

## Files

| Path | What it is |
|---|---|
| `css/themes.css` | the three schemes' colour tokens, light and dark |
| `css/docs.css` | page layout: header, Appearance menu, sidebar, "On this page", type, tables, callouts |
| `css/sketchbook.css` | Ben's Sketchbook design system, verbatim but for its marked code-block rule (switched on only in that scheme) |
| `css/sketchbook-docs.css` | the documentation's rules for Sketchbook, including its dark paper |
| `css/fonts.css` | the self-hosted font faces (loaded only in Sketchbook) |
| `css/components.css` | code blocks, link cards, the page foot, diagrams and the glossary |
| `js/appearance-early.js` | picks the scheme and mode before the first paint |
| `js/appearance.js` | the Appearance menu, the phone menu and "On this page" |
| `js/glossary.js`, `js/glossary-parse.js` | the glossary filter, and its Markdown parser |
| `eleventy/` | the plugin and its page layout |

Pages need a content security policy that allows only their own origin; the layout sets one.

## Requirements

Requirement: DESIGN-1 A Sketchbook code block keeps its frame when scrolled sideways
A long command in a Sketchbook code block SHALL scroll sideways inside its drawn frame: the frame (`.sk::after`,
inset 0 on the block) stays put and only the code scrolls, so the code never runs out over the bare page. A block
whose code is wider than it says so with "Scroll sideways for the rest →" above it; a block that fits says nothing.
Relied on: DESIGN-1 a long code block scrolled to its far right keeps its surface under the code
Relied on: DESIGN-1 a long code block says it scrolls sideways and a short one does not

Requirement: DESIGN-2 The served site picks up a design change without a restart
Under `eleventy --serve`, a change to a file in this package SHALL rebuild the site and recopy its css, fonts and js
into `_site/assets/design` within seconds, so a design fix shows on the next reload.
Relied on: DESIGN-2 a design css change reaches the served site without a restart

Requirement: DESIGN-3 A wide table stays inside its card
On a desktop, a table SHALL keep every column inside its card: a table of five or more columns, too wide for the
text column at 8rem a column, scrolls sideways inside its card, never over the card's edge or "On this page".
Tables of four columns or fewer keep their size.
Relied on: DESIGN-3 on a desktop no table on /jstack/scripts/ reaches past its card
On a phone, long code in the first column of a wide table wraps so readers see more of the next columns without scrolling.
Relied on: DESIGN-3 on a phone each verdict and the start of its description are visible without sideways scrolling

Requirement: DESIGN-4 The sidebar marks the page being read
In a one-file preview with a sidebar, such as the specifications, the sidebar SHALL mark the page that is showing
after every move: a sidebar link, a link inside a page to another page or a heading in it, and the browser's Back
button, including on a preview first opened with no `#` in its address.
Relied on: DESIGN-4 the sidebar follows the page being read
