import { describe, expect, it } from "vitest";
import {
  lifecycleCancelRequestSchema, lifecycleConfirmRequestSchema, lifecyclePrepareRequestSchema,
  lifecycleStatusSchema,
} from "./lifecycle.js";

const status = {
  supported: true, generation: "build-1", rollbackAvailable: true,
  job: {
    id: "job-1", action: "rebuild", phase: "draining", logs: ["Waiting for active work"],
    createdAt: "2026-09-15T12:00:00Z", updatedAt: "2026-09-15T12:01:00Z",
  },
};

describe("lifecycle wire contract", () => {
  it("represents status independently of core availability, including unsupported launches", () => {
    expect(lifecycleStatusSchema.parse(status)).toEqual(status);
    expect(lifecycleStatusSchema.parse({
      supported: false, reason: "Development is managed by its watcher", generation: null,
      rollbackAvailable: false, job: null,
    }).supported).toBe(false);
  });

  it("preserves publication uncertainty as an active phase", () => {
    expect(lifecycleStatusSchema.parse({ ...status, job: { ...status.job, phase: "publishing" } }).job?.phase).toBe("publishing");
  });

  it("rejects unknown actions, phases, and force-interrupt flags", () => {
    expect(lifecyclePrepareRequestSchema.safeParse({ action: "install", expectedGeneration: null }).success).toBe(false);
    expect(lifecycleStatusSchema.safeParse({ ...status, job: { ...status.job, phase: "interrupting" } }).success).toBe(false);
    expect(lifecycleCancelRequestSchema.safeParse({ jobId: "job-1", force: true }).success).toBe(false);
  });

  it("requires explicit generation, confirmation, and request identity", () => {
    expect(lifecyclePrepareRequestSchema.safeParse({ action: "restart" }).success).toBe(false);
    expect(lifecycleConfirmRequestSchema.safeParse({ confirmation: "nonce" }).success).toBe(false);
    expect(lifecycleConfirmRequestSchema.safeParse({ confirmation: "", requestId: "request-1" }).success).toBe(false);
  });

  it("bounds host log output and validates timestamps", () => {
    expect(lifecycleStatusSchema.safeParse({ ...status, job: { ...status.job, logs: Array(1_001).fill("line") } }).success).toBe(false);
    expect(lifecycleStatusSchema.safeParse({ ...status, job: { ...status.job, createdAt: "yesterday" } }).success).toBe(false);
  });
});
