import { z } from "zod";

export const performanceMetricSchema = z.enum([
  "http.bootstrap", "http.chats", "http.settings", "http.models", "http.activity", "http.automations",
  "http.trajectory", "http.serialize", "runtime.acquire", "runtime.claim", "runtime.queue",
  "runtime.model", "runtime.resources", "runtime.session-open", "runtime.agent-session",
  "runtime.extension-bind", "runtime.model-restore", "reload.queue", "selection.acquire",
  "reload.idle", "reload.paused", "reload.rebind", "reload.owner.read", "reload.owner.write", "reload.resources", "reload.total",
  "mcp.handshake", "mcp.publish", "plugin.factory", "plugin.cleanup", "chat.preview", "chat.watch",
  "message.accept", "message.first-text",
  "plugin.session-start", "plugin.before-agent", "plugin.tool-call", "plugin.tool-result", "plugin.resources", "plugin.execute",
]);
export type PerformanceMetric = z.infer<typeof performanceMetricSchema>;
const duration = z.number().finite().nonnegative();
export const performanceSampleSchema = z.object({
  metric: performanceMetricSchema,
  extensionId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
  durationMs: duration,
  traceId: z.string().uuid(),
  outcome: z.enum(["ok", "error", "superseded"]),
}).strict();
export const performanceSnapshotSchema = z.object({
  processId: z.number().int().positive(),
  detailed: z.boolean(),
  windowSize: z.literal(128),
  metrics: z.array(z.object({
    metric: performanceMetricSchema,
    extensionId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    count: z.number().int().nonnegative(),
    retained: z.number().int().min(0).max(128),
    minMs: duration, medianMs: duration, p95Ms: duration, maxMs: duration,
  }).strict()).max(128),
  recent: z.array(performanceSampleSchema).max(64),
  eventLoop: z.object({ maxMs: duration, p99Ms: duration }).strict().optional(),
}).strict();
export type PerformanceSnapshot = z.infer<typeof performanceSnapshotSchema>;
