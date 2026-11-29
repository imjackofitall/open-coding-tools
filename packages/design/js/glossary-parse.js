// A glossary in Markdown, the same shape MakerSketch's dashboard reads: one `## Term` heading per
// entry, then one-line fields.
//
//   ## Executive chef
//   - Definition: The coordinator agent: splits the order, briefs cooks, checks plates.
//   - Source: jstack
//   - Kitchen: Executive chef
//   - Synonyms: coordinator, head of engineering
//
// Source groups the entry for filtering (pstack, jstack, kitchen, verification, ...). Kitchen is the
// kitchen word for it; Synonyms are other names that mean the same thing.
export function parseGlossary(markdown) {
  const entries = [];
  for (const [, term, body] of markdown.matchAll(/^## ([^\n]+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)) {
    const field = (name) => body.match(new RegExp(`^- ${name}: *(.*)$`, "m"))?.[1]?.trim() ?? "";
    entries.push({
      term: term.trim(),
      definition: field("Definition"),
      source: field("Source") || "other",
      kitchen: /^none$/i.test(field("Kitchen")) ? "" : field("Kitchen"),
      synonyms: field("Synonyms").split(",").map((s) => s.trim()).filter(Boolean),
    });
  }
  return entries.sort((a, b) => a.term.localeCompare(b.term));
}
