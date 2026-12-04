// The shell's keyboard and hash routing, kept pure so it is tested without a browser.
// From makersketch's app/page.tsx. Its card-id jump (typing PS-12) belongs to the board module.

export type KeyPress = { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; inField?: boolean };
export type KeyAction = { go: string } | { search: true } | { stack: true } | null;

/** Resolve only the shortcuts visible in the current navigation context. */
export function keyAction(
  e: KeyPress,
  ids: readonly string[],
  navigation?: Readonly<Record<string, string>>,
  stackTools: readonly string[] = [],
  stackOpen = false,
): KeyAction {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.inField) return null;
  if (e.key === "/") return { search: true };
  if (!/^\d$/.test(e.key)) return null;
  if (e.key === "0" && stackTools.length) return { stack: true };
  const id = stackOpen
    ? stackTools[Number(e.key) - 1]
    : ids.find((id, index) => moduleKey(id, index, navigation) === e.key);
  return id ? { go: id } : null;
}

/** The module a hash names (`#ci`, or `#board/KIT-1` for a module's own route), if it is enabled. */
export function fromHash(hash: string, ids: readonly string[]): string | null {
  const id = hash.replace(/^#/, "").split("/")[0] ?? "";
  if (id === "health" && ids.includes("overview")) return "overview";
  return ids.includes(id) ? id : null;
}

/** Whether a key went to something the reader types into. */
export const inField = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.("input, textarea, select, [contenteditable], dialog");

const keyFor = (index: number) => index < 10 ? String((index + 1) % 10) : undefined;

export const moduleKey = (id: string, index: number, navigation?: Readonly<Record<string, string>>) =>
  navigation ? navigation[id] : keyFor(index);
