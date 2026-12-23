import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { performanceSnapshotSchema, type PerformanceMetric, type PerformanceSnapshot } from "@promi/protocol";

const WINDOW_SIZE = 128;
const traces = new AsyncLocalStorage<string>();
export function performanceTraceId(): string | undefined { return traces.getStore(); }
export function withPerformanceTrace<T>(id: string, operation: () => T): T { return traces.run(id, operation); }
export function validPerformanceTraceId(value: unknown): string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)
    ? value : randomUUID();
}

/** Fixed-name, fixed-window local measurements. Never accepts paths, payloads or exception text. */
export class PerformanceMetrics {
  private readonly metrics = new Map<string, { metric: PerformanceMetric; extensionId?: string; count: number; values: number[] }>();
  private readonly recent: PerformanceSnapshot["recent"] = [];
  constructor(readonly detailed = false) {}
  record(metric: PerformanceMetric, durationMs: number, outcome: "ok" | "error" | "superseded" = "ok", traceId = performanceTraceId() ?? randomUUID(), extensionId?: string): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    traceId = validPerformanceTraceId(traceId);
    extensionId = extensionId && /^[a-f0-9]{12}$/.test(extensionId) ? extensionId : undefined;
    const sample = { metric, ...(extensionId ? { extensionId } : {}), durationMs: Math.round(durationMs * 100) / 100, traceId, outcome };
    const key = `${metric}:${extensionId ?? ""}`;
    let entry = this.metrics.get(key);
    if (!entry) {
      if (this.metrics.size >= 128) {
        const oldest = this.metrics.keys().next().value;
        if (oldest !== undefined) this.metrics.delete(oldest);
      }
      entry = { metric, ...(extensionId ? { extensionId } : {}), count: 0, values: [] };
      this.metrics.set(key, entry);
    }
    entry.count += 1;
    entry.values.push(sample.durationMs);
    if (entry.values.length > WINDOW_SIZE) entry.values.shift();
    // Keep bounded outliers even without verbose tracing. No user data is retained.
    if (this.detailed || durationMs >= 1_000 || outcome !== "ok") {
      this.recent.push(sample);
      if (this.recent.length > 64) this.recent.shift();
    }
  }
  snapshot(): PerformanceSnapshot {
    return performanceSnapshotSchema.parse({
      processId: process.pid, detailed: this.detailed, windowSize: WINDOW_SIZE,
      metrics: [...this.metrics.values()].map(({ metric, extensionId, count, values }) => {
        const sorted = [...values].sort((a, b) => a - b);
        return { metric, ...(extensionId ? { extensionId } : {}), count, retained: sorted.length, minMs: sorted[0] ?? 0,
          medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1] ?? 0,
          p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0, maxMs: sorted.at(-1) ?? 0 };
      }),
      recent: this.recent,
    });
  }
}
export const performanceMetrics = new PerformanceMetrics(process.env.PROMI_PERFORMANCE === "1");

/** Monotonic process-local span; nested operations inherit only a random correlation ID. */
export async function measurePerformance<T>(metric: PerformanceMetric, operation: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  let outcome: "ok" | "error" = "error";
  try { const value = await operation(); outcome = "ok"; return value; }
  finally { performanceMetrics.record(metric, performance.now() - startedAt, outcome); }
}

/** Enable the native event-loop histogram only for detailed profiling; it has no JS heartbeat. */
export function observePerformanceEventLoop(): { snapshot(): PerformanceSnapshot["eventLoop"]; close(): void } {
  const histogram = performanceMetrics.detailed ? monitorEventLoopDelay({ resolution: 20 }) : undefined;
  histogram?.enable();
  return {
    snapshot: () => histogram ? { maxMs: histogram.max / 1e6, p99Ms: histogram.percentile(99) / 1e6 } : undefined,
    close: () => histogram?.disable(),
  };
}
