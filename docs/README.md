# docs

The site for pstack, jstack and the kitchens built from it. Markdown pages built by Eleventy, in the look of `@open-coding-tools/design` (`../packages/design`), which also draws every diagram with Pele and the glossary from `glossary/terms.md`.

```
bun run install:frozen  # at the repo root: the frozen Bun install of the workspace
bun run serve           # http://localhost:8080
bun run build           # writes _site/
bun run build:native    # builds the site checker that check runs
bun run check           # the site builds, links resolve, nothing loads from the internet
bun run test:e2e        # the site in WebKit and Chromium with Playwright (glossary: list, highlight, search, scrolling)
```

- A page is a Markdown file with `title`, `summary` and `order` in its frontmatter; the folder sets its section.
- A `mermaid` block becomes an SVG at build time. A diagram Pele cannot draw fails the build.
