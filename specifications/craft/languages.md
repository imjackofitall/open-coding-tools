---
title: Code Style
summary: Small rules for the languages maintained in Open Coding Tools.
swipe: Style
type: guide
order: 16
related:
  - README.md
  - ../sketchbook/README.md
  - ../README.md
  - https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
updated: "2026-12-06"
author:
  by: OMP
  model: openai-codex/gpt-6.2-sol
---

Use these rules with [Craft](README.md). Apply only the sections for languages in the files the slice owns.

## ==TypeScript==

- `C-TS-1` Let local types infer. Use discriminated unions for alternatives and narrow `unknown` instead of reaching for `any` or a cast.
- `C-TS-2` In files run by Node's type stripper, use explicit relative file extensions, mark type-only imports with `type` and avoid syntax that needs code generation.
- `C-TS-3` Run the package's type check where it exists. Running the file with type stripping does not check its types.

Source: [TypeScript Handbook: Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html), [Node.js 24: Type stripping](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping).

## ==JavaScript==

- `C-JS-1` Use `const` for bindings you do not reassign and `let` for the rest.
- `C-JS-2` Use `import` and `export` in modules. Keep ordinary browser scripts in their declared script mode.
- `C-JS-3` Pick `??` for a missing-value default that must preserve `0`, `false` and the empty string.

Source: [MDN: `const`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/const), [MDN: JavaScript modules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules), [MDN: Nullish coalescing](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Nullish_coalescing).

## ==Go==

- `C-GO-1` Format touched Go files with `gofmt`. Let the package name provide context instead of repeating it in exported names.
- `C-GO-2` Check `err` before using a result. Add operation context when wrapping errors; use `%w` when callers need the underlying error.
- `C-GO-3` Run the named test in the affected package with the project's Go test command.

Source: [Go Code Review Comments](https://go.dev/wiki/CodeReviewComments), [Go: Working with errors](https://go.dev/blog/go1.13-errors).

## ==Rust==

- `C-RS-1` Use `rustfmt` with the crate's settings. Borrow inputs the callee only reads instead of cloning to satisfy ownership.
- `C-RS-2` Return `Result` for expected failures. Use `?` to propagate them rather than `unwrap` on fallible input or I/O.
- `C-RS-3` Run the smallest relevant `cargo test` in the affected crate.

Source: [Rust Style Guide](https://doc.rust-lang.org/style-guide/), [Rust Book: Borrowing](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html) and [recoverable errors](https://doc.rust-lang.org/book/ch09-02-recoverable-errors-with-result.html).

## ==Shell==

- `C-SH-1` Match the shebang. Keep `sh` scripts portable; use Bash features only in Bash scripts.
- `C-SH-2` Quote expansions that stand for an argument and forward arguments with `"$@"`. Use Bash arrays for dynamic argument lists, not a command string.
- `C-SH-3` Syntax-check with the declared shell's `-n` before exercising the changed path.

Source: [POSIX Shell Command Language](https://pubs.opengroup.org/onlinepubs/9799919799/utilities/V3_chap02.html), [GNU Bash Reference Manual](https://www.gnu.org/software/bash/manual/).

## ==CSS==

- `C-CSS-1` Use existing Sketchbook custom properties for theme values instead of hard-coding replacements.
- `C-CSS-2` Prefer local class selectors. Fix rule order or scope before raising specificity or reaching for `!important`.
- `C-CSS-3` Inspect the affected layout in the browser at a narrow and a wide width, in each affected theme.

Source: [MDN: CSS code style](https://developer.mozilla.org/en-US/docs/MDN/Writing_guidelines/Code_style_guide/CSS), [Sketchbook](../sketchbook/README.md).

## ==HTML==

- `C-HTML-1` Use heading levels for document hierarchy, links for navigation and native buttons for actions. Give form controls labels.
- `C-HTML-2` Change the authoring source for generated markup. Check the rendered heading order and keyboard behaviour of any changed controls.

Source: [WHATWG HTML: Headings and outlines](https://html.spec.whatwg.org/multipage/sections.html#headings-and-outlines-2), [WHATWG HTML: Forms](https://html.spec.whatwg.org/multipage/forms.html).

## ==SVG==

- `C-SVG-1` Give standalone drawings a `viewBox`, a short `title` and a `desc` that explains what the drawing conveys.
- `C-SVG-2` Keep the drawing in its source file and use theme colours for Sketchbook drawings. Check it at desktop and phone widths in light and dark.

Source: [MDN: SVG in HTML](https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_in_HTML) and [`viewBox`](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Attribute/viewBox), [Sketchbook drawing guide](../../docs/jstack/diagrams.md).

## ==Nunjucks==

- `C-NJK-1` Pass ready-to-render data. Use loops and conditions for presentation; use the existing layout or a macro for repeated markup.
- `C-NJK-2` Escape untrusted text where autoescaping is off. Reserve `safe` for trusted HTML.
- `C-NJK-3` Render the affected page and inspect the output of the changed template branch.

Source: [Mozilla Nunjucks: Templating](https://mozilla.github.io/nunjucks/templating.html).

## ==Markdown==

- `C-MD-1` Use `#` headings in order, descriptive link text and fenced code blocks with a language tag where known.
- `C-MD-2` For Sketchbook specs, mark the heading's key word with `==` on both sides and run `jstack doc check <file>`.

Source: [CommonMark](https://spec.commonmark.org/0.31.2/), [Google Technical Writing: Documents](https://developers.google.com/tech-writing/one/documents), [Sketchbook spec conventions](../README.md).

## ==JSON==

- `C-JSON-1` Write UTF-8 JSON with double-quoted keys, unique names within each object, and no comments or trailing commas.
- `C-JSON-2` Keep the file's indentation and grouping. Do not give object member order meaning or sort unrelated keys.
- `C-JSON-3` Check the changed file with its consumer or existing schema, not just a syntax parser.

Source: [IETF RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html).

## ==TOML==

- `C-TOML-1` Group related keys under the consumer's named tables. Keep inline tables for short, self-contained values such as Cargo dependency options.
- `C-TOML-2` Define each key and table only once. Match the surrounding value types and layout.
- `C-TOML-3` Check `Cargo.toml` from its crate with `cargo metadata --no-deps --format-version 1`.

Source: [TOML 1.0](https://toml.io/en/v1.0.0), [Cargo manifest format](https://doc.rust-lang.org/cargo/reference/manifest.html) and [`cargo metadata`](https://doc.rust-lang.org/cargo/commands/cargo-metadata.html).

## ==Bend==

- `C-BEND-1` Model the rule with Bend 2 data types and pattern matching. Name the production function and state what the model leaves out.
- `C-BEND-2` Put each `law` beside its same-named proof `def`. Link the requirement with `Proved: <file>!<law>` and keep its test on the real code.
- `C-BEND-3` Check the changed file with `BEND_NO_TELEMETRY=1 bend <file> --verdict`. Do not weaken a law to pass.

Source: [Bend 2 guide: Laws and proofs](https://github.com/bendlang/bend/blob/main/guide/GUIDE.md#laws-and-proofs), [formal tool decision](../../jstack/decisions/formal-tool.md).
