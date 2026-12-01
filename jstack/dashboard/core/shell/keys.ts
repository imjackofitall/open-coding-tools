// The shell's keyboard and hash routing, kept pure so it is tested without a browser.
// From makersketch's app/page.tsx. Its card-id jump (typing PS-12) belongs to the board module.

export type KeyPress = { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; inField?: boolean };
export type KeyAction = { go: string } | { search: true } | null;

/** 1 to 9 open the first nine modules and 0 the tenth; `/` searches. Typing in a field, or with a
 *  modifier held, is never ours. */
export function keyAction(e: KeyPress, ids: readonly string[]): KeyAction {
  if (e.metaKey || e.ctrlKey || e.altKey || e.inField) return null;
  if (e.key === "/") return { search: true };
  if (!/^\d$/.test(e.key)) return null;
  const id = ids[(Number(e.key) + 9) % 10];
  return id ? { go: id } : null;
}

/** The module a hash names (`#ci`, or `#board/KIT-1` for a module's own route), if it is enabled. */
export function fromHash(hash: string, ids: readonly string[]): string | null {
  const id = hash.replace(/^#/, "").split("/")[0] ?? "";
  return ids.includes(id) ? id : null;
}

/** Whether a key went to something the reader types into. */
export const inField = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.("input, textarea, select, [contenteditable], dialog");

/** The key hint a module's link shows: its number, or nothing past the tenth. */
export const keyFor = (index: number) => (index < 10 ? String((index + 1) % 10) : undefined);
