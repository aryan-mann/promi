import { describe, expect, it } from "vitest";
import { PerformanceMetrics, performanceTraceId, validPerformanceTraceId, withPerformanceTrace } from "../src/core/lifecycle/performance.js";

const traceId = "00000000-0000-4000-8000-000000000001";
describe("bounded local performance diagnostics", () => {
  it("retains only the latest duration window and bounded outliers, without payloads", () => {
    const metrics = new PerformanceMetrics();
    for (let i = 0; i < 1000; i++) metrics.record("runtime.acquire", 1000 + i, "ok", traceId);
    const snapshot = metrics.snapshot();
    expect(snapshot.metrics).toEqual([{ metric: "runtime.acquire", count: 1000, retained: 128,
      minMs: 1872, medianMs: 1935, p95Ms: 1993, maxMs: 1999 }]);
    expect(snapshot.recent).toHaveLength(64);
    expect(Object.keys(snapshot.recent[0]!)).toEqual(["metric", "durationMs", "traceId", "outcome"]);
    metrics.record("runtime.acquire", NaN);
    metrics.record("runtime.acquire", -1);
    expect(metrics.snapshot()).toEqual(snapshot);
  });
  it("bounds per-extension series as resource generations change", () => {
    const metrics = new PerformanceMetrics(true);
    for (let i = 0; i < 400; i++) metrics.record("plugin.session-start", i, "ok", traceId, i.toString(16).padStart(12, "0"));
    expect(metrics.snapshot().metrics).toHaveLength(128);
    expect(metrics.snapshot().recent).toHaveLength(64);
  });
  it("keeps fast detailed traces optional and rejects arbitrary correlation text", () => {
    const quiet = new PerformanceMetrics();
    quiet.record("runtime.acquire", 10);
    expect(quiet.snapshot().recent).toEqual([]);
    const detailed = new PerformanceMetrics(true);
    detailed.record("runtime.acquire", 10, "error", traceId);
    expect(detailed.snapshot().recent[0]?.traceId).toBe(traceId);
    expect(validPerformanceTraceId(traceId)).toBe(traceId);
    expect(validPerformanceTraceId("Bearer private-input")).not.toContain("private-input");
    detailed.record("runtime.acquire", 10, "ok", "Bearer private-input", "/private/extension");
    detailed.record("runtime.acquire", 10, "ok", "ffffffff-ffff-ffff-ffff-ffffffffffff");
    const safe = detailed.snapshot();
    expect(safe.recent).toHaveLength(3);
    expect(JSON.stringify(safe)).not.toContain("private-input");
    expect(JSON.stringify(safe)).not.toContain("/private/extension");
  });
  it("correlates nested asynchronous work without crossing concurrent requests", async () => {
    expect(performanceTraceId()).toBeUndefined();
    const other = "00000000-0000-4000-8000-000000000002";
    const values = await Promise.all([traceId, other].map((id) => withPerformanceTrace(id, async () => {
      await Promise.resolve();
      return performanceTraceId();
    })));
    expect(values).toEqual([traceId, other]);
    expect(performanceTraceId()).toBeUndefined();
  });
});
