// DASH-26's two scenarios: a sample reads as sysctl printed it; anything else is failed, never zero.
import { describe, expect, it } from "vitest";
import machine from "./index";

const ran = (stdout: string, code = 0) => ({ done: true as const, code, stdout, stderr: "", at: 1 });

describe("machine derive", () => {
  it("DASH-26 reads load, cores and swap exactly as sysctl prints them", () => {
    const s = machine.derive({ sysctl: ran("{ 6.50 4.00 2.00 }\ntotal = 3072.00M  used = 1536.00M  free = 1536.00M  (encrypted)\n10\n") });
    expect(s).toEqual({ ok: true, load: [6.5, 4, 2], cores: 10, swapUsedMB: 1536, swapTotalMB: 3072, at: 1 });
    expect(machine.badge?.(s)).toBeNull();
  });

  it("DASH-26 shows unreadable or failed output as failed, naming sysctl", () => {
    for (const r of [ran("nonsense\n"), ran("{ 1.0 1.0 1.0 }\n8\n"), ran("", 1)]) {
      const s = machine.derive({ sysctl: r });
      expect(s).toMatchObject({ ok: false, pending: false, why: expect.stringContaining("sysctl") });
      expect(machine.badge?.(s)).toBe("failed");
    }
  });
});
