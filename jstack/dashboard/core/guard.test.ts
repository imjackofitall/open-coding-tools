import { describe, expect, it } from "vitest";
import { guard } from "./guard";

const req = (host: string, origin?: string) => new Request("http://127.0.0.1/api/write", { headers: { host, ...(origin ? { origin } : {}) } });

describe("guard", () => {
  it("DASH-9 refuses a foreign host, as DNS rebinding sends", () => {
    expect(guard(req("evil.example:3333"))?.status).toBe(403);
    expect(guard(req("127.0.0.1.evil.example"))?.status).toBe(403);
  });

  it("DASH-9 refuses a local host with another site's Origin", () => {
    expect(guard(req("127.0.0.1:3333", "http://evil.example"))?.status).toBe(403);
    expect(guard(req("127.0.0.1:3333", "http://127.0.0.1:4444"))?.status).toBe(403);
  });

  it("DASH-9 admits 127.0.0.1, localhost and [::1] with a matching Origin or none", () => {
    expect(guard(req("127.0.0.1:3333", "http://127.0.0.1:3333"))).toBeUndefined();
    expect(guard(req("localhost:3333"))).toBeUndefined();
    expect(guard(req("[::1]:3333", "http://[::1]:3333"))).toBeUndefined();
  });
});
