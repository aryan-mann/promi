import { describe, expect, it } from "vitest";

import { deferredWaitListResponseSchema, scheduledDeferredWaitSchema } from "./deferred-waits.js";

const base = { id: "deferred_wait:test", dueAt: 1, status: "pending" };

describe("scheduled check-in projection", () => {
  it("accepts legacy waits and bounded until summaries without changing delivery status", () => {
    expect(scheduledDeferredWaitSchema.safeParse(base).success).toBe(true);
    for (const status of ["pending", "delivering"]) {
      const wait = { ...base, status, poll: { checkCount: 3, maxChecks: 10, lastNote: "CI pending" }, lastError: "Tool denied" };
      expect(deferredWaitListResponseSchema.parse({ waits: [wait] })).toEqual({ waits: [wait] });
    }
  });

  it("bounds poll counts, limits and note/error text", () => {
    const poll = { checkCount: 0, maxChecks: 1_000, lastNote: "n".repeat(501) };
    expect(scheduledDeferredWaitSchema.safeParse({ ...base, poll, lastError: "e".repeat(501) }).success).toBe(true);
    for (const patch of [
      { checkCount: -1 }, { checkCount: 1.5 }, { checkCount: 1_001 },
      { maxChecks: 0 }, { maxChecks: 1.5 }, { maxChecks: 1_001 }, { lastNote: "n".repeat(502) },
    ]) {
      expect(scheduledDeferredWaitSchema.safeParse({ ...base, poll: { ...poll, ...patch } }).success).toBe(false);
    }
    expect(scheduledDeferredWaitSchema.safeParse({ ...base, poll, lastError: "e".repeat(502) }).success).toBe(false);
    expect(scheduledDeferredWaitSchema.safeParse({ ...base, status: "checking", poll }).success).toBe(false);
  });

  it("exposes only poll presentation fields, not persisted code/evidence", () => {
    expect(scheduledDeferredWaitSchema.parse({ ...base, poll: {
      code: "secret check code", everyMs: 300_000, checkCount: 2, maxChecks: 10, consecutiveErrors: 1,
      lastResult: { done: false, evidence: "raw evidence" }, lastNote: "Pending",
    } })).toEqual({ ...base, poll: { checkCount: 2, maxChecks: 10, lastNote: "Pending" } });
  });
});
