# docs

The site for pstack, jstack and the kitchens built from it. Markdown pages built by Eleventy, in the look of `@open-coding-tools/design` (`../packages/design`), which also draws every diagram with Pele and the glossary from `glossary/terms.md`.

```
npm install       # at the repo root (npm workspace)
npm run serve     # http://localhost:8080
npm run build     # writes _site/
npm run check     # the site builds, links resolve, nothing loads from the internet
npm run test:e2e  # the site in WebKit and Chromium with Playwright (glossary: list, highlight, search, scrolling)
```

- A page is a Markdown file with `title`, `summary` and `order` in its frontmatter; the folder sets its section.
- A `mermaid` block becomes an SVG at build time. A diagram Pele cannot draw fails the build.
