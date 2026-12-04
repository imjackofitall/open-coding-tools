import type { SketchbookTerminalPalette } from "../packages/design/kit/terminal.ts";

declare const Bun: { stringWidth(text: string): number };

export function terminalTokens(palette: SketchbookTerminalPalette) {
  return {
    surface: palette.paper,
    raised: palette.paperShade,
    selection: palette.rail,
    chat: palette.sky,
    read: palette.lilac,
    shadow: palette.paperDeep,
    text: palette.strongInk,
    quiet: palette.ink,
    onAccent: palette.inkOnPastel,
    edge: palette.rail,
    action: palette.lilac,
    link: palette.sky,
    success: palette.mint,
    danger: palette.rose,
  };
}

export type TerminalTokens = ReturnType<typeof terminalTokens>;

export const reset = "\x1b[0m";
export const foreground = (rgb: string) => `\x1b[38;2;${rgb}m`;
export const background = (rgb: string) => `\x1b[48;2;${rgb}m`;
export const paint = (ink: string, bold: boolean, surface: string) => `\x1b[${bold ? 1 : 0};38;2;${ink};48;2;${surface}m`;
export const badge = (text: string, ink: string, surface: string) => `${foreground(ink)}\x1b[1;48;2;${surface}m${text}${reset}`;
export const padCells = (text: string, width: number) => text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
