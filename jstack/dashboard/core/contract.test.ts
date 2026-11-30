// Type checks run under `tsc --noEmit` (npm run check-types); vitest runs the runtime part.
import { lazy } from "react";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { defineModule, type Ran, type Read, type WriteSpec } from "./contract";

describe("contract", () => {
  it("hands derive a Read it must check, never a bare value", () => {
    const Runs = z.object({ failed: z.array(z.string()) });
    const mod = defineModule({
      id: "ci",
      title: "Tests and builds",
      icon: () => null,
      summary: "What ran and what failed.",
      sources: { runs: { kind: "json", path: "ci/runs.json", schema: Runs }, status: { kind: "command", name: "ciStatus" }, now: { kind: "clock" } },
      tick: 2_000,
      derive: (s) => {
        expectTypeOf(s.runs).toEqualTypeOf<Read<{ failed: string[] }>>();
        expectTypeOf(s.status).toEqualTypeOf<Ran>();
        expectTypeOf(s.now).toEqualTypeOf<number>();
        // @ts-expect-error a missing file must be handled before its value is read
        s.runs.value;
        return { failed: s.runs.ok ? s.runs.value.failed : [] };
      },
      badge: (sec) => sec.failed.length || null,
      text: (sec) => sec.failed.map((f) => [f]),
      View: lazy(async () => ({ default: () => null })),
    });
    expectTypeOf(mod.derive).returns.toEqualTypeOf<{ failed: string[] }>();
  });

  it("refuses a write that does not say whether it is destructive", () => {
    // @ts-expect-error destructive is required: an undeclared flag must never default to allowed
    const w: WriteSpec = { input: z.object({ plan: z.string() }), run: () => ({ ok: true }) };
    expectTypeOf(w).not.toBeAny();
  });
});
