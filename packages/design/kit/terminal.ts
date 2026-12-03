import { readFileSync } from "node:fs";

export type SketchbookTerminalPalette = {
  paper: string; ink: string; strongInk: string; rail: string;
  mint: string; lilac: string; sky: string;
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
    ink: rgb(dark, "ink-soft"),
    strongInk: rgb(dark, "ink"),
    rail: rgb(dark, "ink-faint"),
    mint: rgb(palette, "mint"),
    lilac: rgb(palette, "lilac"),
    sky: rgb(palette, "sky"),
  };
}
