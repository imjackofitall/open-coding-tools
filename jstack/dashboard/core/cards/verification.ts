import { z } from "zod";
import { ID } from "./card.ts";

export const VERIFICATION_DIR = ".scratch/orchestration/verification";
export const DASHBOARD_VERIFIER = "dashboard-verifier";

export const verificationRun = z.object({
  card: z.string().regex(ID),
  slice: z.string().min(1),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  landed: z.boolean().optional(),
  checks: z.record(z.string().regex(/^a\d+$/), z.object({
    command: z.string().min(1),
    state: z.enum(["queued", "running", "passed", "failed"]),
    detail: z.string().optional(),
  })),
});

export type VerificationRun = z.infer<typeof verificationRun>;

export const verificationSource = {
  kind: "json", path: `${VERIFICATION_DIR}/status.json`, schema: z.record(z.string(), verificationRun),
} as const;
