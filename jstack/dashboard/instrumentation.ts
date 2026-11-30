// Next calls `register` once when the server boots. app/server.ts starts its history recorder with the
// first reader of the stream, so after a restart nothing was recorded until someone opened a page. Here
// a reader opens and leaves at boot: that ticks every module once, and from then on the recorder ticks
// whether or not a page is open. Next gives this file its own copy of app/server.ts; the recorder's timer
// lives on globalThis, so the stream route's copy takes it over when the first page opens.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Imported here, not at the top: Next also loads this file for the edge runtime, which has no node:fs.
  const { stream } = await import("./app/server");
  await stream.open({ patches: false }).cancel();
}
