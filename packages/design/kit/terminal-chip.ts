import { readFileSync } from "node:fs";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const spriteSource = new URL("../../../chipolata/native/src/ui/sprite.rs", import.meta.url);

function nativeChip() {
  const source = readFileSync(spriteSource, "utf8");
  function read(field: string, pattern: RegExp): string[] {
    const match = source.match(pattern);
    if (!match) throw new Error(`sprite.rs: unsupported Chip ${field}`);
    return match.slice(1);
  }

  const [raster] = read("asset", /^const RASTER: &str = include_str!\("([^"\n]+\.kitty)"\);$/m);
  const [width, height, cols, rows] = read("Kitty upload", /"a=T,f=32,o=z,s=([1-9]\d*),v=([1-9]\d*),i=\{id\},p=1,c=([1-9]\d*),r=([1-9]\d*),C=1,q=2;\{\}"/).map(Number);
  const [placedCols, placedRows] = read("Kitty placement", /"a=p,i=\{id\},p=1,c=([1-9]\d*),r=([1-9]\d*),C=1,q=2;"/).map(Number);
  if (cols !== placedCols || rows !== placedRows) throw new Error("sprite.rs: Chip upload and placement sizes differ");

  function duration(name: string): number {
    const [unit, count] = read(name, new RegExp(`^const ${name}: Duration = Duration::from_(secs|millis)\\(([1-9]\\d*)\\);$`, "m"));
    const ms = Number(count) * (unit === "secs" ? 1000 : 1);
    if (!Number.isSafeInteger(ms)) throw new Error(`sprite.rs: invalid Chip ${name} duration`);
    return ms;
  }

  const [walkCount] = read("walk count", /^const WALK_FRAMES: usize = ([1-9]\d*);$/m).map(Number);
  const [sitting, walkStart] = read("walk order", /if self\.walking \{\s*if !self\.enabled \{\s*return \((\d+), None\);\s*}\s*let \(tick, next\) = animation\(now, self\.started, STEP, WALK_FRAMES\);\s*return \((\d+) \+ tick, Some\(next\)\);\s*}/).map(Number);
  const [idleStart] = read("idle order", /let sleep = self\.started \+ IDLE;\s*if now < sleep \{\s*return \((\d+), Some\(sleep\)\);\s*}\s*if self\.enabled \{\s*let \(tick, next\) = animation\(now, sleep, SNORE_STEP, SNORE\.len\(\)\);\s*\(SNORE\[tick\], Some\(next\)\)\s*} else \{\s*\(ASLEEP, None\)/).map(Number);
  const [sleepStart] = read("asleep frame", /^const ASLEEP: usize = (\d+) \+ WALK_FRAMES;$/m).map(Number);
  const asleep = sleepStart + walkCount;
  const [startledOffset] = read("startled frame", /^const STARTLED: usize = ASLEEP \+ ([1-9]\d*);$/m).map(Number);
  const [blinkOffset] = read("blink frame", /^const BLINK: usize = STARTLED \+ ([1-9]\d*);$/m).map(Number);
  const blink = asleep + startledOffset + blinkOffset;
  const [snoreCount, sequence] = read("snore frames", /^const SNORE: \[usize; ([1-9]\d*)\] = \[([^\]\n]+)\];$/m);
  const snore = sequence.split(", ").map((step) => {
    if (step === "ASLEEP") return asleep;
    const next = /^BLINK \+ ([1-9]\d*)$/.exec(step);
    if (!next) throw new Error(`sprite.rs: unsupported Chip snore frame ${step}`);
    return blink + Number(next[1]);
  });
  const packets = readFileSync(new URL(raster, spriteSource), "utf8").replace(/\r?\n$/, "").split(/\r?\n/);
  if (sitting !== 0 || idleStart !== sitting || walkStart !== sitting + 1 || asleep !== walkStart + walkCount
    || startledOffset !== 1 || blinkOffset !== 1 || snore.length !== Number(snoreCount)
    || !snore.includes(asleep) || new Set(snore).size !== snore.length
    || snore.some((frame) => frame !== asleep && !(frame > blink && frame < packets.length))
    || packets.length !== blink + snore.length) {
    throw new Error("sprite.rs: Chip frame order does not match the Kitty asset");
  }
  const walk = Array.from({ length: walkCount }, (_, tick) => walkStart + tick);
  return { packets, width, height, cols, rows, sitting, asleep, walk, snore, idleMs: duration("IDLE"), walkStepMs: duration("STEP"), snoreStepMs: duration("SNORE_STEP") };
}

function pngChunk(type: string, data = Buffer.alloc(0)): Buffer {
  const chunk = Buffer.allocUnsafe(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function spritePng(packets: string[], width: number, height: number): Buffer {
  const rowBytes = width * 4;
  const frameBytes = rowBytes * height;
  const sheetHeight = height * packets.length;
  const scanlines = Buffer.alloc((rowBytes + 1) * sheetHeight);
  for (const [frame, packet] of packets.entries()) {
    const compressed = Buffer.from(packet, "base64");
    if (!packet || compressed.toString("base64") !== packet) throw new Error(`Chip Kitty frame ${frame}: invalid base64`);
    const rgba = inflateSync(compressed, { maxOutputLength: frameBytes });
    if (rgba.length !== frameBytes) throw new Error(`Chip Kitty frame ${frame}: expected ${width}×${height} RGBA pixels`);
    for (let row = 0; row < height; row++) {
      // Filter byte 0 precedes each scanline; leave every original RGBA byte intact.
      rgba.copy(scanlines, (frame * height + row) * (rowBytes + 1) + 1, row * rowBytes, (row + 1) * rowBytes);
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(sheetHeight, 4);
  header[8] = 8;
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header), pngChunk("sRGB", Buffer.of(0)),
    pngChunk("IDAT", deflateSync(scanlines)), pngChunk("IEND"),
  ]);
}

let chipCss: string | undefined;

export function terminalChipCss(): string {
  if (chipCss !== undefined) return chipCss;
  const { packets, ...chip } = nativeChip();
  const png = spritePng(packets, chip.width, chip.height);
  const position = (frame: number) => `0 ${100 * frame / (packets.length - 1)}%`;
  const keyframes = (name: string, frames: number[]) => `@keyframes terminal-chip-${name} {\n${
    frames.map((frame, index) => `  ${100 * index / frames.length}% { background-position: ${position(frame)}; }`).join("\n")
  }\n  to { background-position: ${position(frames[0])}; }\n}`;
  // Ghostty scales independently to the supplied columns and rows and samples linearly.
  return chipCss = `.terminal-chip {
  background-image: url("data:image/png;base64,${png.toString("base64")}");
  background-repeat: no-repeat;
  background-position: ${position(chip.sitting)};
  background-size: 100% ${100 * packets.length}%;
}
.terminal-chip[data-state="working"] {
  animation: terminal-chip-walk ${chip.walk.length * chip.walkStepMs}ms steps(1, end) infinite;
}
.terminal-chip[data-state="idle"] {
  animation: terminal-chip-snore ${chip.snore.length * chip.snoreStepMs}ms steps(1, end) ${chip.idleMs}ms infinite;
}
${keyframes("walk", chip.walk)}
${keyframes("snore", chip.snore)}
@keyframes terminal-chip-sleep { to { background-position: ${position(chip.asleep)}; } }
@media (prefers-reduced-motion: reduce) {
  .terminal-chip[data-state="working"] { animation: none; }
  /* The idle timeout changes one still pose to another, even under Sketchbook’s motion reset. */
  .terminal-chip[data-state="idle"] { animation: terminal-chip-sleep 0s ${chip.idleMs}ms forwards !important; }
}`;
}
