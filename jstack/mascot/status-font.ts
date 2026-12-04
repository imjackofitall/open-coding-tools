type PixelPath = {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  close(): void;
};
type FontEncoder = {
  Path: new () => PixelPath;
  Glyph: new (data: { name: string; advanceWidth: number; unicode?: number; path: PixelPath }) => unknown;
  Font: new (data: { familyName: string; styleName: string; unitsPerEm: number; ascender: number; descender: number; glyphs: unknown[] }) => {
    palettes: { ensureCPAL(colours: string[]): void };
    layers: { add(base: number, layers: { glyph: number; paletteIndex: number }[]): void };
    toArrayBuffer(): ArrayBuffer;
  };
};

const advance = 602, em = 1000, ascent = 800;
// Overlap only pixels that meet at the row boundary. The terminal clips the overlap.
const joinBleed = em / 2;
const first = 0xf4000;

function pixel(path: PixelPath, left: number, bottom: number, right: number, top: number) {
  path.moveTo(left, bottom);
  path.lineTo(left, top);
  path.lineTo(right, top);
  path.lineTo(right, bottom);
  path.close();
}

export function statusFont(encoding: FontEncoder, frames: readonly string[][], colours: Record<string, string>, columns: number) {
  const { Font, Glyph, Path } = encoding;
  const keys = Object.keys(colours);
  const glyphs = [new Glyph({ name: ".notdef", advanceWidth: advance, path: new Path() })];
  const layers: { base: number; items: { glyph: number; paletteIndex: number }[] }[] = [];
  const cache = new Map<string, string>();
  const cell = (pixels: string[], row: number, col: number) => {
    const across = pixels[0]!.length, down = pixels.length;
    const paths = new Map<string, PixelPath>();
    const outline = new Path();
    const offset = col * advance;
    for (let y = row * down / 2; y < (row + 1) * down / 2; y++) {
      const top = ascent - Math.round((2 * y / down - row) * em);
      const bottom = ascent - Math.round((2 * (y + 1) / down - row) * em);
      const line = pixels[y]!;
      for (let x = Math.floor(col * across / columns); x < (col + 1) * across / columns; x++) {
        const colour = line[x]!;
        if (colour === ".") continue;
        const left = Math.max(0, Math.round(x * columns * advance / across) - offset);
        const right = Math.min(advance, Math.round((x + 1) * columns * advance / across) - offset);
        let path = paths.get(colour);
        if (!path) paths.set(colour, path = new Path());
        const above = row === 1 && y === down / 2 && pixels[y - 1]![x] !== "." ? joinBleed : 0;
        const below = row === 0 && y + 1 === down / 2 && pixels[y + 1]![x] !== "." ? joinBleed : 0;
        pixel(path, left, bottom - below, right, top + above);
        pixel(outline, left, bottom - below, right, top + above);
      }
    }
    if (!paths.size) return " ";
    const base = glyphs.length;
    const unicode = first + base;
    // Terminal atlases can measure the outline before rasterising the colour layers.
    glyphs.push(new Glyph({ name: `tile${base}`, unicode, advanceWidth: advance, path: outline }));
    const items = [...paths].map(([colour, path]) => {
      const glyph = glyphs.length;
      glyphs.push(new Glyph({ name: `pixel${glyph}`, advanceWidth: advance, path }));
      return { glyph, paletteIndex: keys.indexOf(colour) };
    });
    layers.push({ base, items });
    return String.fromCodePoint(unicode);
  };
  // Keep the atlas's antialias threshold at zero so the dark coat stays in the colour glyph.
  const rows = frames.flatMap(pixels => [0, 1].map(row => "\x1b[0m\x1b[39m\x1b[49m" +
    Array.from({ length: columns }, (_, col) => {
      const start = Math.floor(col * pixels[0]!.length / columns);
      const end = Math.ceil((col + 1) * pixels[0]!.length / columns);
      const middle = pixels.length / 2;
      const key = `${row}:${(col * pixels[0]!.length) % columns}:${pixels.slice(row ? middle - 1 : 0, row ? pixels.length : middle + 1).map(line => line.slice(start, end)).join("")}`;
      if (!cache.has(key)) cache.set(key, cell(pixels, row, col));
      return cache.get(key)!;
    }).join("") + "\x1b[0m"));
  // A new family keeps Nodeterm from reusing a cached face with the old row bounds.
  const font = new Font({ familyName: "Chipolata Status", styleName: "Regular", unitsPerEm: em, ascender: ascent, descender: ascent - em, glyphs });
  font.palettes.ensureCPAL(Object.values(colours));
  for (const { base, items } of layers) font.layers.add(base, items);
  return { font: new Uint8Array(font.toArrayBuffer()), rows: rows.join("\n") + "\n" };
}
