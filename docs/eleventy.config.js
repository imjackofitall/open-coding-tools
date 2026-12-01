import design from "@open-coding-tools/design/eleventy";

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

  config.addPlugin(design, {
    title: "Open Coding Tools",
    label: "Docs",
    store: "oct.docs",
    twins: true,
    base: import.meta.dirname,
    sections: [
      { id: "home", name: "Start here" },
      { id: "pstack", name: "pstack" },
      { id: "jstack", name: "jstack" },
      { id: "chefs", name: "Chefs I admire" },
      { id: "kitchens", name: "Kitchens" },
    ],
  });

  return { markdownTemplateEngine: "njk", htmlTemplateEngine: "njk" };
}
