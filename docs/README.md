# docs

The site for pstack, jstack, Chipolata and the kitchens. Eleventy builds the Markdown. `@open-coding-tools/design` (`../packages/design`) supplies the layout, Pele diagrams and glossary.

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
- Put source links in `sourceTrace` front matter. List each `spec` as a repository-relative specification path plus its `#REQ-…` ID, and `files` as the implementation paths to inspect. The build checks that the requirement and files exist, not that the code fulfils the requirement. Neither HTML nor Markdown twins publish these links.
