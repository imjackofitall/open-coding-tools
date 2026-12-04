import { emitKeypressEvents, type Key } from "node:readline";

const segments = new Intl.Segmenter();
const pasteStart = "\x1b[200~", pasteEnd = "\x1b[201~";
const limit = 12_000;

type TerminalInput = NodeJS.ReadStream & { isRaw?: boolean; setRawMode(mode: boolean): unknown };
type Actions = {
  change(): void;
  submit(text: string): void;
  steer(text: string): void;
  working(): boolean;
  cancel(): void;
  close(): void;
  scroll(direction: -1 | 1, rows?: number): void;
  select(phase: "down" | "drag" | "up", column: number, row: number): void;
  complete(line: string): string | undefined;
  blocked(): boolean;
};

export function terminalComposer(input: TerminalInput, actions: Actions) {
  let text = "", cursor = 0, paste: string[] | undefined, pasteLength = 0;
  let pastedCR = false;
  let mouse: string | undefined;
  let goal: number | undefined;
  const history: string[] = [];
  let recalled = 0, unsent = "";
  const start = () => cursor ? text.lastIndexOf("\n", cursor - 1) + 1 : 0;
  const end = () => { const next = text.indexOf("\n", cursor); return next < 0 ? text.length : next; };
  const reset = () => { text = ""; cursor = 0; goal = undefined; recalled = history.length; unsent = ""; };
  function replace(first: number, last: number, value = "") {
    if (text.length + value.length - (last - first) > limit) return;
    text = text.slice(0, first) + value + text.slice(last);
    cursor = first + value.length;
    recalled = history.length;
  }
  function keypress(value: string | undefined, key: Key & { sequence?: string } = {}) {
    const { name, ctrl, meta, sequence } = key;
    if (sequence === pasteStart || name === "paste-start") { paste = []; pasteLength = 0; pastedCR = false; return; }
    if (sequence === pasteEnd || name === "paste-end") {
      if (paste && pasteLength <= limit && !actions.blocked()) replace(cursor, cursor, paste.join(""));
      paste = undefined;
      actions.change();
      return;
    }
    if (paste) {
      const part = name === "return" || name === "enter" ? (sequence === "\n" && pastedCR ? "" : "\n") :
        (value ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
      pastedCR = sequence === "\r";
      pasteLength += part.length;
      if (part && pasteLength <= limit) paste.push(part);
      return;
    }
    if (ctrl && name === "c") { actions.cancel(); return; }
    // Readline separates the SGR mouse introducer from the following digits.
    if (sequence === "\x1b[<") { mouse = ""; return; }
    if (mouse !== undefined) {
      if (sequence && /^[0-9;]$/.test(sequence) && mouse.length < 24) { mouse += sequence; return; }
      const report = /^(\d{1,3});(\d{1,5});(\d{1,5})$/.exec(mouse);
      mouse = undefined;
      if (sequence === "M" || sequence === "m") {
        if (!report) return;
        const button = Number(report[1]) & ~28;
        if (button === 0 || button === 32)
          actions.select(sequence === "m" ? "up" : button ? "drag" : "down", Number(report[2]), Number(report[3]));
        else if (sequence === "M" && (button === 64 || button === 65)) actions.scroll(button === 64 ? -1 : 1, 3);
        return;
      }
    }
    if (name === "pageup" || name === "pagedown") { actions.scroll(name === "pageup" ? -1 : 1); return; }
    if (sequence === "\x1b[13;9u") {
      if (actions.working()) actions.steer(text);
      else if (!actions.blocked()) submit();
      return;
    }
    if (actions.blocked()) return;
    if (name !== "up" && name !== "down") goal = undefined;
    if (name === "return" || name === "enter") {
      if (meta || key.shift) replace(cursor, cursor, "\n");
      else if (actions.working()) actions.steer(text);
      else submit();
    } else if (name === "left" || name === "right" || name === "backspace" || name === "delete") {
      const backward = name === "left" || name === "backspace";
      const at = segments.segment(text).containing(backward ? cursor - 1 : cursor);
      const next = at ? at.index + (backward ? 0 : at.segment.length) : cursor;
      if (name === "backspace" || name === "delete") replace(Math.min(next, cursor), Math.max(next, cursor));
      else cursor = next;
    } else if (name === "home" || ctrl && name === "a") cursor = start();
    else if (name === "end" || ctrl && name === "e") cursor = end();
    else if (name === "up" || name === "down") {
      if (!text.includes("\n") || recalled < history.length) {
        if (recalled === history.length) unsent = text;
        recalled = Math.max(0, Math.min(history.length, recalled + (name === "up" ? -1 : 1)));
        text = history[recalled] ?? unsent;
        cursor = text.length;
        actions.change();
        return;
      }
      const from = start(), to = end();
      goal ??= cursor - from;
      if (name === "up" && from > 0) {
        const previous = from > 1 ? text.lastIndexOf("\n", from - 2) + 1 : 0;
        cursor = Math.min(previous + goal, from - 1);
      } else if (name === "down" && to < text.length) {
        const next = text.indexOf("\n", to + 1);
        cursor = Math.min(to + 1 + goal, next === -1 ? text.length : next);
      }
      cursor = segments.segment(text).containing(cursor)?.index ?? cursor;
    } else if (ctrl && name === "u") replace(start(), cursor);
    else if (ctrl && name === "k") replace(cursor, end());
    else if (ctrl && name === "d" && !text && !actions.working()) { actions.close(); return; }
    else if (name === "tab") {
      const completed = actions.complete(text);
      if (completed) replace(0, text.length, completed);
    } else if (!ctrl && !meta && value && !/[\x00-\x1f\x7f-\x9f]/.test(value)) replace(cursor, cursor, value);
    actions.change();
  }
  function submit() {
    const submitted = text;
    if (text.trim() && text !== history.at(-1)) {
      if (history.length === 64) history.shift();
      history.push(text);
    }
    reset();
    actions.submit(submitted);
  }

  const wasRaw = Boolean(input.isRaw);
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.on("keypress", keypress);
  input.on("end", actions.close);
  input.resume();
  return {
    get line() { return text; }, get cursor() { return cursor; }, clear: reset,
    close() {
      input.off("keypress", keypress);
      input.off("end", actions.close);
      input.setRawMode(wasRaw);
      input.pause();
    },
  };
}
