import { z } from "zod";

export const generationMatches = (expected, actual) => typeof expected === "string" && expected.length > 0 && expected === actual;

// Plain-Node launcher mirror of protocol/lifecycle.ts; compatibility is tested against it.
const identifier = z.string().min(1).max(256);
export const actionSchema = z.enum(["restart", "rebuild", "rollback"]);
export const jobSchema = z.object({
  id: identifier, action: actionSchema,
  phase: z.enum(["installing", "building", "draining", "cancelling", "stopping", "starting", "publishing", "succeeded", "failed", "cancelled"]),
  error: z.string().max(16_384).optional(),
  summary: z.string().max(1_500).optional(),
  logTail: z.array(z.string().max(1_024)).max(60).optional(),
  failureKind: z.enum(["dependencies", "build", "checkout", "start", "profile_in_use", "slots", "supervisor_state"]).optional(),
  fallbackGeneration: z.string().min(1).max(256).optional(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }),
  logs: z.array(z.string().max(16_384)).max(1_000),
}).strict();
export const statusSchema = z.object({ supported: z.boolean(), reason: z.string().max(16_384).optional(), generation: identifier.nullable(), rollbackAvailable: z.boolean(), job: jobSchema.nullable() }).strict();
const profileOwnerSchema = z.object({
  pid: z.number().int().safe().positive().nullable(),
  runtime: z.object({
    instanceId: z.string().regex(/^[a-f0-9]{64}$/),
    mode: z.enum(["development", "production"]),
    surface: z.enum(["web", "electron"]),
  }).strict().optional(),
}).strict();
export const supervisorStatusSchema = statusSchema.extend({
  applicationState: z.enum(["running", "starting", "stopped"]),
  availableActions: z.array(actionSchema).max(3), recoveryRequired: z.boolean(),
  boundedDrainAvailable: z.literal(true).optional(),
  drainDeadline: z.number().int().safe().positive().optional(),
  profileOwner: profileOwnerSchema.nullable().optional(),
  slotsError: z.string().max(1_024).optional(),
  runningPreviousVersion: z.boolean().optional(),
  fallbackNotice: z.string().max(1_024).optional(),
});
export const supervisorExitSchema = z.object({
  at: z.string().datetime({ offset: true }), pid: z.number().int().positive().nullable(),
  code: z.number().int().nullable(), signal: z.string().max(64).nullable(),
}).strict();
export const supervisorHostFailureSchema = z.object({
  at: z.string().datetime({ offset: true }), pid: z.number().int().positive(),
  phase: jobSchema.shape.phase.nullable(), origin: z.enum(["uncaughtException", "unhandledRejection"]),
  code: z.string().regex(/^[A-Z0-9_]{1,64}$/).nullable(),
}).strict();
export const supervisorDiagnosticsSchema = z.object({
  supervisorPid: z.number().int().positive().nullable(), applicationPid: z.number().int().positive().nullable(),
  profileAvailable: z.boolean(), profileOwner: profileOwnerSchema.nullable().optional(), lastExit: supervisorExitSchema.nullable(), lastHostFailure: supervisorHostFailureSchema.nullable(),
}).strict();
export const prepareSchema = z.object({ action: actionSchema, expectedGeneration: identifier.nullable(), interruptAfterGrace: z.literal(true).optional() }).strict();
export const prepareResultSchema = prepareSchema.extend({ confirmation: z.string().min(1).max(1024) });
export const confirmSchema = z.object({ confirmation: z.string().min(1).max(1024), requestId: identifier }).strict();
export const cancelSchema = z.object({ jobId: identifier }).strict();
export const interruptSchema = z.object({ jobId: identifier }).strict();
export const recoverySchema = z.object({ recoveryRequired: z.literal(true) }).strict();

// A candidate may migrate data before readiness, even when the published pointer is old.
export function requiresManualRecovery(previous, marker) {
  return Boolean(marker?.recoveryRequired || ["starting", "publishing"].includes(previous?.job?.phase));
}
