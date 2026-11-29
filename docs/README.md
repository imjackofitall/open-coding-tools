# docs

The site for pstack, jstack and the kitchens built from it. Markdown pages built by Eleventy, in the look of `@open-coding-tools/design` (`../packages/design`), which also draws every diagram with Pele and the glossary from `glossary/terms.md`. Statecharts are generated from TLA+ models.

```
npm install       # at the repo root (npm workspace)
npm run serve     # http://localhost:8080
npm run build     # writes _site/
npm run charts    # regenerate statecharts from models/ (needs mise, which installs Java and TLC)
npm run check     # charts match their models, the site builds, links resolve, nothing loads from the internet
npm run test:e2e  # the site in WebKit and Chromium with Playwright (glossary: list, highlight, search, scrolling)
```

- A page is a Markdown file with `title`, `summary` and `order` in its frontmatter; the folder sets its section.
- A `mermaid` block becomes an SVG at build time. A diagram Pele cannot draw fails the build.
- `{% chart "models/<name>/<config>.mmd", "caption" %}` embeds a generated statechart.
- `models/<name>/` holds one TLA+ spec, a `view.mjs` in the reader's words, and one `.cfg` per chart. `npm run charts` writes `<config>.mmd` and `<config>.report.md` beside them using pstack's `statechart` skill (`STATECHART` overrides its path).
