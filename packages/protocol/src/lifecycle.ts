import { z } from "zod";

export const lifecycleActionSchema = z.enum(["restart", "rebuild", "rollback"]);
export type LifecycleAction = z.infer<typeof lifecycleActionSchema>;
export const lifecyclePhaseSchema = z.enum([
  "installing", "building", "draining", "cancelling", "stopping", "starting", "publishing", "succeeded", "failed", "cancelled",
]);
export type LifecyclePhase = z.infer<typeof lifecyclePhaseSchema>;
const identifierSchema = z.string().min(1).max(256);
export const lifecycleJobSchema = z.object({
  id: identifierSchema,
  action: lifecycleActionSchema,
  phase: lifecyclePhaseSchema,
  error: z.string().max(16_384).optional(),
  summary: z.string().max(1_500).optional(),
  logTail: z.array(z.string().max(1_024)).max(60).optional(),
  failureKind: z.enum(["dependencies", "build", "checkout", "start", "profile_in_use", "slots", "supervisor_state"]).optional(),
  fallbackGeneration: z.string().min(1).max(256).optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  logs: z.array(z.string().max(16_384)).max(1_000),
}).strict();
export type LifecycleJob = z.infer<typeof lifecycleJobSchema>;
export const lifecycleStatusSchema = z.object({
  supported: z.boolean(),
  reason: z.string().max(16_384).optional(),
  generation: identifierSchema.nullable(),
  rollbackAvailable: z.boolean(),
  job: lifecycleJobSchema.nullable(),
}).strict();
export type LifecycleStatus = z.infer<typeof lifecycleStatusSchema>;
const profileOwnerSchema = z.object({
  pid: z.number().int().safe().positive().nullable(),
  runtime: z.object({
    instanceId: z.string().regex(/^[a-f0-9]{64}$/),
    mode: z.enum(["development", "production"]),
    surface: z.enum(["web", "electron"]),
  }).strict().optional(),
}).strict();
/** Public supervisor state does not require a running core or renderer. */
export const supervisorStatusSchema = lifecycleStatusSchema.extend({
  applicationState: z.enum(["running", "starting", "stopped"]),
  availableActions: z.array(lifecycleActionSchema).max(3),
  recoveryRequired: z.boolean(),
  boundedDrainAvailable: z.literal(true).optional(),
  drainDeadline: z.number().int().safe().positive().optional(),
  profileOwner: profileOwnerSchema.nullable().optional(),
  slotsError: z.string().max(1_024).optional(),
  runningPreviousVersion: z.boolean().optional(),
  fallbackNotice: z.string().max(1_024).optional(),
});
export type SupervisorStatus = z.infer<typeof supervisorStatusSchema>;
export const supervisorExitSchema = z.object({
  at: z.string().datetime({ offset: true }), pid: z.number().int().positive().nullable(),
  code: z.number().int().nullable(), signal: z.string().max(64).nullable(),
}).strict();
export const supervisorHostFailureSchema = z.object({
  at: z.string().datetime({ offset: true }), pid: z.number().int().positive(),
  phase: lifecyclePhaseSchema.nullable(), origin: z.enum(["uncaughtException", "unhandledRejection"]),
  code: z.string().regex(/^[A-Z0-9_]{1,64}$/).nullable(),
}).strict();
export const supervisorDiagnosticsSchema = z.object({
  supervisorPid: z.number().int().positive().nullable(), applicationPid: z.number().int().positive().nullable(),
  profileAvailable: z.boolean(), profileOwner: profileOwnerSchema.nullable().optional(), lastExit: supervisorExitSchema.nullable(),
  lastHostFailure: supervisorHostFailureSchema.nullable(),
}).strict();
export type SupervisorDiagnostics = z.infer<typeof supervisorDiagnosticsSchema>;
export const lifecyclePrepareRequestSchema = z.object({
  action: lifecycleActionSchema,
  expectedGeneration: identifierSchema.nullable(),
  interruptAfterGrace: z.literal(true).optional(),
}).strict();
export type LifecyclePrepareRequest = z.infer<typeof lifecyclePrepareRequestSchema>;
export const lifecyclePrepareResultSchema = lifecyclePrepareRequestSchema.extend({
  confirmation: z.string().min(1).max(1_024),
});
export type LifecyclePrepareResult = z.infer<typeof lifecyclePrepareResultSchema>;
export const lifecycleConfirmRequestSchema = z.object({
  confirmation: z.string().min(1).max(1_024),
  requestId: identifierSchema,
}).strict();
export type LifecycleConfirmRequest = z.infer<typeof lifecycleConfirmRequestSchema>;
export const lifecycleCancelRequestSchema = z.object({ jobId: identifierSchema }).strict();
export type LifecycleCancelRequest = z.infer<typeof lifecycleCancelRequestSchema>;
/** Stop waiting for active work during drain; shutdown then interrupts it. Human-only. */
export const lifecycleInterruptRequestSchema = z.object({ jobId: identifierSchema }).strict();
export type LifecycleInterruptRequest = z.infer<typeof lifecycleInterruptRequestSchema>;
