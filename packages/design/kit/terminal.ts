import { readFileSync } from "node:fs";

export type SketchbookTerminalPalette = {
  paper: string; paperShade: string; paperDeep: string; shadow: string; ink: string; inkOnPastel: string; strongInk: string; rail: string;
  mint: string; lilac: string; sky: string; rose: string;
};

export function sketchbookDark(): SketchbookTerminalPalette {
  const palette = readFileSync(new URL("../css/sketchbook.css", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../css/sketchbook-docs.css", import.meta.url), "utf8");
  const dark = /:root\[data-mode="dark"\]\[data-scheme="sketchbook"\]\s*\{([^}]+)\}/.exec(docs)?.[1] ?? "";

  function rgb(css: string, name: string) {
    const hex = new RegExp(`--${name}:\\s*#([\\da-f]{6})\\b`, "i").exec(css)?.[1];
    if (!hex) throw new Error(`Missing Sketchbook terminal token: --${name}`);
    const value = Number.parseInt(hex, 16);
    return `${value >> 16};${(value >> 8) & 255};${value & 255}`;
  }

  return {
    paper: rgb(dark, "paper"),
    paperShade: rgb(dark, "paper-shade"),
    paperDeep: rgb(dark, "paper-deep"),
    shadow: rgb(dark, "terminal-shadow"),
    ink: rgb(dark, "ink-soft"),
    inkOnPastel: rgb(docs, "ink-on-pastel"),
    strongInk: rgb(dark, "ink"),
    rail: rgb(dark, "ink-faint"),
    mint: rgb(palette, "mint"),
    lilac: rgb(palette, "lilac"),
    sky: rgb(palette, "sky"),
    rose: rgb(palette, "rose"),
  };
}

// SynthWave ’84 token colours, without the editor's optional glow.
export const synthwave84 = {
  paper: "38;35;53", text: "255;255;255", pink: "255;126;219",
  bracket: "54;249;246", tag: "114;241;184", keyword: "254;222;93", string: "255;139;57",
  comment: "167;154;198",
  add: "9;247;160", remove: "254;68;80",
} as const;

export type TerminalRole =
  | "PAPER" | "CANVAS" | "RAISED" | "SHADOW" | "TEXT" | "QUIET" | "EDGE" | "ON_ACCENT"
  | "ROSE" | "MINT" | "SKY" | "LILAC"
  | "CODE_PAPER" | "CODE_INK" | "PINK" | "BRACKET" | "TAG" | "KEYWORD" | "STRING" | "COMMENT" | "ADD" | "REMOVE";

export function terminalRoles(): Record<TerminalRole, string> {
  const dark = sketchbookDark();
  return {
    PAPER: dark.paper,
    CANVAS: dark.paperDeep,
    RAISED: dark.paperShade,
    SHADOW: dark.shadow,
    TEXT: dark.strongInk,
    QUIET: dark.ink,
    EDGE: dark.rail,
    ON_ACCENT: dark.inkOnPastel,
    ROSE: dark.rose,
    MINT: dark.mint,
    SKY: dark.sky,
    LILAC: dark.lilac,
    CODE_PAPER: synthwave84.paper,
    CODE_INK: synthwave84.text,
    PINK: synthwave84.pink,
    BRACKET: synthwave84.bracket,
    TAG: synthwave84.tag,
    KEYWORD: synthwave84.keyword,
    STRING: synthwave84.string,
    COMMENT: synthwave84.comment,
    ADD: synthwave84.add,
    REMOVE: synthwave84.remove,
  };
}
