// The owner key in the page. `dash open` reads it from the Keychain (the human says yes once) and opens the page at
// #owner=<key>; the page keeps it in this tab's sessionStorage and takes it out of the address at once. Every write
// carries it; a page without it is read only, and says so.
const OWNER = "dash.owner";

/** This tab's owner key, or "" when the page was opened without one. Takes a key `dash open` put in the address
 *  first, whoever asks first: the shell, or a module's view that wants to know if it may write. */
export function ownerKey(): string {
  const key = /^#owner=([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if (key) {
    sessionStorage.setItem(OWNER, key);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return sessionStorage.getItem(OWNER) ?? "";
}

/** What a page without the key says, and how to open it with one. */
export const READ_ONLY = "Read only: open it with dashboard/bin/dash open --canvas (or dash open) to make changes.";
