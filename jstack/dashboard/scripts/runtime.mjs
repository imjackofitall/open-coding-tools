export function requirePinnedBun() {
  if (process.versions.bun !== "1.4.5") throw new Error("Dashboard measurements require Bun 1.4.5");
}
