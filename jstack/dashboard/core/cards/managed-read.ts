import { execFile } from "node:child_process";
import path from "node:path";
import { OWNER_HEADER } from "../writes.ts";

/** The installed display profile fixes both selectors before any request is accepted. */
export function managedCardsGet(registration: string, project: string, launcher: string) {
  return async function GET(request: Request): Promise<Response> {
    const headers = { "Cache-Control": "no-store", "Content-Type": "application/json" };
    const deny = () => new Response('{"ok":false,"why":"Owner authentication and current installed routing are required"}', { status: 403, headers });
    const seed = request.headers.get(OWNER_HEADER);
    if (!seed || !/^[0-9a-f]{64}$/.test(seed)) return deny();
    return new Promise((resolve) => {
      const child = execFile(launcher, ["__project-read", registration, project], {
        cwd: path.dirname(launcher), env: { PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: "production" }, timeout: 10_000, maxBuffer: 4 << 20,
      }, (error, stdout) => resolve(error ? deny() : new Response(stdout, { headers })));
      child.stdin?.on("error", () => {});
      child.stdin?.end(seed);
    });
  };
}
