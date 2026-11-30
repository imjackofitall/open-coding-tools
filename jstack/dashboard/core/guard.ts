// From makersketch's proxy.ts. A kitchen's app re-exports it: `export { guard as proxy } from "./core/guard"`.
//
// Requirement: DASH-9 No request but this machine's own reaches the display
// Every route SHALL answer only a request addressed to this machine by name (127.0.0.1, localhost or
// [::1], any port) and, when it carries an Origin, sent from that same address. Anything else is
// refused with 403 before a route runs, so no other site can write the chef's answers or read the repo.
// Scenario: DNS rebinding
//   WHEN a page on another domain re-pointed at 127.0.0.1 reads or writes with its own Host
//   THEN the request is refused with 403 and nothing is read or written
// Scenario: A cross-site write
//   WHEN another site posts with its own Origin THEN the request is refused with 403
// The server listens on 127.0.0.1 only (package.json), so no peer can reach it to forge a Host.
// Relied on: DASH-9 refuses a foreign host, as DNS rebinding sends
// Relied on: DASH-9 refuses a local host with another site's Origin
// Relied on: DASH-9 admits 127.0.0.1, localhost and [::1] with a matching Origin or none
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function guard(request: Request): Response | undefined {
  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");
  if (!LOCAL.has(host.replace(/:\d+$/, "")) || (origin && origin !== `http://${host}`)) return Response.json({ ok: false, why: "not from the display" }, { status: 403 });
}
