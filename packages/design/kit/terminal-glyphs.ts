// Stroke weights (up, right, down, left) in Unicode order for U+2500–254B and U+2574–257F.
const arms = `
0101 0202 1010 2020 0000 0000 0000 0000
0000 0000 0000 0000 0110 0210 0120 0220
0011 0012 0021 0022 1100 1200 2100 2200
1001 1002 2001 2002 1110 1210 2110 1120
2120 2210 1220 2220 1011 1012 2011 1021
2021 2012 1022 2022 0111 0112 0211 0212
0121 0122 0221 0222 1101 1102 1201 1202
2101 2102 2201 2202 1111 1112 1211 1212
2111 1121 2121 2112 2211 1122 1221 2212
1222 2122 2221 2222 0001 1000 0100 0010
0002 2000 0200 0020 0201 1020 0102 2010`.trim().split(/\s+/);

// Double-line junctions need separate paths so the space between the strokes stays open.
const double = [
  "M0 6H8M0 10H8", "M2 0V16M6 0V16",
  "M8 6H4V16M8 10H4", "M2 16V8H8M6 16V8", "M8 6H2V16M8 10H6V16",
  "M0 6H4V16M0 10H4", "M6 16V8H0M2 16V8", "M0 6H6V16M0 10H2V16",
  "M8 10H4V0M8 6H4", "M2 0V8H8M6 0V8", "M8 10H2V0M8 6H6V0",
  "M0 10H4V0M0 6H4", "M6 0V8H0M2 0V8", "M0 10H6V0M0 6H2V0",
  "M4 0V16M4 6H8M4 10H8", "M2 0V16M6 0V16M6 8H8", "M2 0V16M6 0V6H8M6 16V10H8",
  "M4 0V16M4 6H0M4 10H0", "M2 0V16M6 0V16M2 8H0", "M6 0V16M2 0V6H0M2 16V10H0",
  "M0 6H8M0 10H8M4 10V16", "M0 8H8M2 8V16M6 8V16", "M0 6H8M0 10H2V16M8 10H6V16",
  "M0 6H8M0 10H8M4 6V0", "M0 8H8M2 8V0M6 8V0", "M0 10H8M0 6H2V0M8 6H6V0",
  "M0 6H8M0 10H8M4 0V16", "M2 0V16M6 0V16M0 8H8", "M0 6H2V0M8 6H6V0M0 10H2V16M8 10H6V16",
];
const curves = ["M4 16V12Q4 8 8 8", "M4 16V12Q4 8 0 8", "M4 0V4Q4 8 0 8", "M4 0V4Q4 8 8 8", "M8 0L0 16", "M0 0L8 16", "M8 0L0 16M0 0L8 16"];
const quadrants = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14];
const cache: string[] = [];
const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}Z`;

function solid(weights: string): string {
  const [n, e, s, w] = [...weights].map(Number);
  const x = Math.max(n, s) / 2;
  const y = Math.max(e, w) / 2;
  return (n && n === s ? rect(4 - n / 2, 0, n, 16) :
    (n ? rect(4 - n / 2, 0, n, 8 + y) : "") + (s ? rect(4 - s / 2, 8 - y, s, 8 + y) : "")) +
    (e && e === w ? rect(0, 8 - e / 2, 8, e) :
      (w ? rect(0, 8 - w / 2, 4 + x, w) : "") + (e ? rect(4 - x, 8 - e / 2, 4 + x, e) : ""));
}

function filled(code: number): string {
  if (code < 0x2504 || (code >= 0x250c && code < 0x254c)) return solid(arms[code - 0x2500]);
  if (code < 0x2550) {
    const count = code < 0x2508 ? 3 : code < 0x250c ? 4 : 2;
    const vertical = (code & 2) !== 0;
    const weight = (code & 1) + 1;
    const step = (vertical ? 16 : 8) / count;
    let d = "";
    for (let i = 0; i < count; i++) {
      const start = step * (i + .2);
      const size = step * .6;
      d += vertical ? rect(4 - weight / 2, start, weight, size) : rect(start, 8 - weight / 2, size, weight);
    }
    return d;
  }
  if (code < 0x2580) return solid(arms[76 + code - 0x2574]);
  if (code === 0x2580) return rect(0, 0, 8, 8);
  if (code <= 0x2588) return rect(0, 2 * (0x2588 - code), 8, 2 * (code - 0x2580));
  if (code < 0x2590) return rect(0, 0, 0x2590 - code, 16);
  if (code === 0x2590) return rect(4, 0, 4, 16);
  if (code <= 0x2593) {
    const mask = [1, 9, 7][code - 0x2591];
    let d = "";
    for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) {
      if (mask & (1 << ((y % 2) * 2 + x % 2))) d += rect(x, y, 1, 1);
    }
    return d;
  }
  if (code === 0x2594) return rect(0, 0, 8, 2);
  if (code === 0x2595) return rect(7, 0, 1, 16);
  const mask = quadrants[code - 0x2596];
  let d = "";
  for (let i = 0; i < 4; i++) if (mask & (1 << i)) d += rect((i % 2) * 4, i < 2 ? 0 : 8, 4, 8);
  return d;
}

export function cellGlyph(text: string): string | undefined {
  const code = text.charCodeAt(0);
  if (text.length !== 1 || code < 0x2500 || code > 0x259f) return;
  const index = code - 0x2500;
  if (cache[index]) return cache[index];
  const stroke = code >= 0x2550 && code <= 0x2573;
  const curved = code >= 0x256d && code <= 0x2573;
  const d = curved ? curves[code - 0x256d] : stroke ? double[code - 0x2550] : filled(code);
  const paint = stroke ? 'fill="none" stroke="currentColor"' : 'fill="currentColor"';
  return cache[index] = `<svg aria-hidden="true" viewBox="0 0 8 16" preserveAspectRatio="none" shape-rendering="${curved ? "geometricPrecision" : "crispEdges"}"><path d="${d}" ${paint}/></svg>`;
}
