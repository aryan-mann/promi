import { describe, expect, it } from "vitest";
import { lifecycleStatusSchema, lifecyclePrepareRequestSchema, lifecyclePrepareResultSchema, lifecycleConfirmRequestSchema, lifecycleCancelRequestSchema, supervisorStatusSchema as protocolSupervisorStatus, supervisorDiagnosticsSchema as protocolDiagnostics } from "@promi/protocol";
import { statusSchema, prepareSchema, prepareResultSchema, confirmSchema, cancelSchema, requiresManualRecovery, supervisorStatusSchema, supervisorDiagnosticsSchema } from "../../scripts/lifecycle-wire.mjs";
import { LifecycleConfirmations } from "../../scripts/lifecycle-supervisor.mjs";

// Pure contract/policy checks: no child process, listener, or live profile.
describe("launcher wire compatibility", () => {
  it("aligns independent recovery state and bounded diagnostics with the public contract", () => {
    const owner = { pid: 2, runtime: { instanceId: "a".repeat(64), mode: "production", surface: "web" } };
    const state = { supported: true, generation: "old", rollbackAvailable: false, job: {
      id: "build", action: "rebuild", phase: "failed", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
      logs: [], summary: "Build failed", logTail: ["error TS1234"], failureKind: "build", fallbackGeneration: "old",
    }, applicationState: "running", availableActions: ["rebuild"], recoveryRequired: false, profileOwner: null,
      runningPreviousVersion: true, fallbackNotice: "Running the previous version." };
    expect(supervisorStatusSchema.parse(state)).toEqual(protocolSupervisorStatus.parse(state));
    expect(protocolSupervisorStatus.safeParse({ ...state, job: { ...state.job, logTail: Array(61).fill("line") } }).success).toBe(false);
    const diagnostics = { supervisorPid: 1, applicationPid: null, profileAvailable: false, profileOwner: owner,
      lastExit: { at: new Date(0).toISOString(), pid: 2, code: 1, signal: null }, lastHostFailure: null };
    expect(supervisorDiagnosticsSchema.parse(diagnostics)).toEqual(protocolDiagnostics.parse(diagnostics));
    expect(supervisorDiagnosticsSchema.safeParse({ ...diagnostics, token: "secret" }).success).toBe(false);
    expect(protocolDiagnostics.safeParse({ ...diagnostics, token: "secret" }).success).toBe(false);
  });
  it("uses the exact protocol request shapes, including nullable preparation generation", () => {
    const cases = [
      { host: prepareSchema, protocol: lifecyclePrepareRequestSchema, value: { action: "restart", expectedGeneration: null } },
      { host: confirmSchema, protocol: lifecycleConfirmRequestSchema, value: { confirmation: "nonce", requestId: "request" } },
      { host: cancelSchema, protocol: lifecycleCancelRequestSchema, value: { jobId: "job" } },
    ];
    for (const { host, protocol, value } of cases) {
      expect(host.parse(value)).toEqual(protocol.parse(value));
      expect(host.safeParse({ ...value, extra: true }).success).toBe(false);
      expect(protocol.safeParse({ ...value, extra: true }).success).toBe(false);
    }
    expect(confirmSchema.safeParse({ confirmation: "nonce", requestId: "request", expectedGeneration: "old" }).success).toBe(false);
  });
  it("keeps TTL private and public job timestamps compatible in every phase", () => {
    const policy = new LifecycleConfirmations({ now: () => 0, nonce: () => "nonce" });
    const prepared = policy.prepare("restart", "generation", "generation");
    expect(prepared).not.toHaveProperty("expiresAt");
    expect(prepareResultSchema.parse(prepared)).toEqual(lifecyclePrepareResultSchema.parse(prepared));
    for (const phase of ["installing", "building", "draining", "cancelling", "stopping", "starting", "publishing", "succeeded", "failed", "cancelled"]) {
      const state = { supported: true, generation: null, rollbackAvailable: false, job: {
        id: "job", action: "rebuild", phase, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), logs: [],
      } };
      expect(statusSchema.parse(state)).toEqual(lifecycleStatusSchema.parse(state));
      expect(statusSchema.safeParse({ ...state, recoveryRequired: true }).success).toBe(false);
    }
  });
});

describe("durable crash recovery policy", () => {
  it("fences any interrupted candidate startup or uncertain publication", () => {
    for (const phase of ["starting", "publishing"]) expect(requiresManualRecovery({ job: { phase } })).toBe(true);
  });
  it("retains a private recovery fence across failed and successful public status rewrites", () => {
    for (const phase of ["installing", "building", "draining", "cancelling", "stopping", "starting", "publishing", "failed", "succeeded", "cancelled"]) {
      expect(requiresManualRecovery({ job: { phase } }, { recoveryRequired: true })).toBe(true);
    }
    expect(requiresManualRecovery(null, { recoveryRequired: true })).toBe(true);
  });
  it("does not invent a migration risk before a candidate could have started", () => {
    for (const phase of ["installing", "building", "draining", "cancelling", "stopping", "failed", "succeeded", "cancelled"]) expect(requiresManualRecovery({ job: { phase } })).toBe(false);
    expect(requiresManualRecovery(null)).toBe(false);
  });
});
