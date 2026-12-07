import design from "@open-coding-tools/design/eleventy";
import { realpathSync } from "node:fs";
import path from "node:path";
import { checkSourceTrace } from "./scripts/source-trace.ts";

// The site's look, diagrams, glossary and Markdown twins all come from @open-coding-tools/design.
// This file only says what the site is.
export default function (config) {
  config.setInputDirectory(".");
  config.setOutputDirectory("_site");
  config.ignores.add("node_modules/**");
  config.ignores.add("README.md");
  config.ignores.add("glossary/terms.md");
  config.setTemplateFormats(["md", "njk"]);
  config.addPassthroughCopy("glossary/terms.md");
  // Chipolata's poses, served from the mascot's own folder so the site never holds a copy.
  config.addPassthroughCopy({ "../jstack/mascot/svg": "assets/chipolata" });
  config.addPassthroughCopy({ "../specifications/chipolata/screenshots": "assets/chipolata/screenshots" });

  config.addPlugin(design, {
    title: "Open Coding Tools",
    label: "Docs",
    store: "oct.docs",
    twins: true,
    base: import.meta.dirname,
    icons: [
      { href: "/assets/chipolata/favicon-32.svg", sizes: "32x32" },
      { href: "/assets/chipolata/favicon-16.svg", sizes: "16x16" },
    ],
    // A page's `dog: <pose>` and the print view's dog; the poses are in jstack/mascot/README.md.
    mascot: { path: "/assets/chipolata/", print: "sitting" },
    sections: [
      { id: "home", name: "Start here" },
      { id: "pstack", name: "pstack" },
      { id: "jstack", name: "jstack" },
      { id: "chipolata", name: "Chipolata" },
      { id: "chefs", name: "Chefs I admire" },
      { id: "kitchens", name: "Kitchens" },
    ],
  });

  const repo = realpathSync(path.join(import.meta.dirname, ".."));
  config.on("eleventy.after", ({ results }) => {
    for (const page of results) if (page.inputPath.endsWith(".md")) checkSourceTrace(repo, page.inputPath);
  });

  return { markdownTemplateEngine: "njk", htmlTemplateEngine: "njk" };
}
