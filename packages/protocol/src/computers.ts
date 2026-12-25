import { z } from "zod";

/** Portable computer-provider contract. No implementation, executable or endpoint is selected here. */
export const COMPUTER_PROTOCOL_VERSION = 1;
export const MAX_COMPUTER_PIXELS = 32 * 1024 * 1024;
export const computerIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u);
export const computerCapabilitySchema = z.enum(["stream", "observe", "input"]);
export const computerScopeSchema = z.enum(["view", "human-input", "agent-observe", "agent-input"]);
export type ComputerScope = z.infer<typeof computerScopeSchema>;
export const computerProviderDeclarationSchema = z.object({
  kind: z.literal("computerProvider"),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
  label: z.string().min(1).max(60),
  description: z.string().min(1).max(300),
  protocolVersion: z.literal(COMPUTER_PROTOCOL_VERSION),
  capabilities: z.array(computerCapabilitySchema).min(1).max(3)
    .refine((items) => new Set(items).size === items.length, "Duplicate capability"),
  tool: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/u),
  enabledBy: z.string().min(1).max(120).optional(),
}).strict();
export type ComputerProviderDeclaration = z.infer<typeof computerProviderDeclarationSchema>;
export const computerProviderSchema = computerProviderDeclarationSchema.omit({ kind: true, tool: true, enabledBy: true }).extend({
  plugin: z.string().min(1).max(128),
  generation: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type ComputerProvider = z.infer<typeof computerProviderSchema>;
export const computerProvidersSchema = z.object({ providers: z.array(computerProviderSchema).max(100) }).strict();

export const computerTargetSchema = z.object({
  id: computerIdSchema,
  /** Stable paired device identity, shared by cooperating adapters; never a host address or credential. */
  deviceId: computerIdSchema,
  label: z.string().min(1).max(120),
  displayId: computerIdSchema,
  width: z.number().int().min(1).max(16384),
  height: z.number().int().min(1).max(16384),
  /** Change on crop, scaling, display selection or coordinate-transform changes. */
  generation: z.string().min(1).max(128),
}).strict().refine((target) => target.width * target.height <= MAX_COMPUTER_PIXELS, "Computer image dimensions are too large");
export type ComputerTarget = z.infer<typeof computerTargetSchema>;
export const computerTargetsSchema = z.object({ targets: z.array(computerTargetSchema).max(50) }).strict();
const scopes = z.array(computerScopeSchema).min(1).max(4)
  .refine((items) => new Set(items).size === items.length, "Duplicate scope");
export const computerOpenSchema = z.object({
  plugin: computerProviderSchema.shape.plugin,
  provider: computerProviderSchema.shape.id,
  target: computerTargetSchema,
  scopes,
  purpose: z.string().min(1).max(300),
}).strict();
export type ComputerOpen = z.infer<typeof computerOpenSchema>;
export const computerSessionSchema = z.object({
  id: z.uuid(),
  plugin: computerProviderSchema.shape.plugin,
  provider: computerProviderSchema.shape.id,
  target: computerTargetSchema,
  scopes,
  expiresAt: z.number().int().nonnegative(),
}).strict();
export type ComputerSession = z.infer<typeof computerSessionSchema>;
export const computerSessionStateSchema = z.object({ session: computerSessionSchema, actor: z.enum(["human", "agent"]), phase: z.enum(["active", "stopping", "stop-unconfirmed"]) }).strict();
export type ComputerSessionState = z.infer<typeof computerSessionStateSchema>;
export const computerSessionsSchema = z.object({ sessions: z.array(computerSessionStateSchema).max(50) }).strict();
export const computerTargetRequestSchema = z.object({ plugin: computerProviderSchema.shape.plugin, provider: computerProviderSchema.shape.id }).strict();
export const computerStopSchema = z.object({ sessionId: z.uuid() }).strict();
/** Private viewer authority; never put this value in canvas layouts, activity or a URL. */
export const computerOpenedSchema = z.object({ session: computerSessionSchema, accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
export type ComputerOpened = z.infer<typeof computerOpenedSchema>;
const coordinate = z.number().finite().min(0).max(16384);
export const computerInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pointer"), action: z.enum(["move", "down", "up", "click"]), x: coordinate, y: coordinate,
    button: z.enum(["left", "middle", "right"]).default("left"), clickCount: z.number().int().min(1).max(2).optional() }).strict(),
  z.object({ kind: z.literal("scroll"), x: coordinate, y: coordinate, deltaX: z.number().finite().min(-5000).max(5000), deltaY: z.number().finite().min(-5000).max(5000) }).strict(),
  z.object({ kind: z.literal("key"), action: z.enum(["down", "up", "press"]), key: z.string().min(1).max(64), code: z.string().min(1).max(64),
    modifiers: z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).max(4).refine((items) => new Set(items).size === items.length).optional() }).strict(),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(2048) }).strict(),
]);
export type ComputerInput = z.infer<typeof computerInputSchema>;
export const computerObservationSchema = z.object({
  id: z.uuid(),
  target: computerTargetSchema,
  capturedAt: z.number().int().nonnegative(),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  data: z.string().min(4).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
}).strict();
export type ComputerObservation = z.infer<typeof computerObservationSchema>;
const sessionId = z.uuid();
const signal = z.object({ type: z.enum(["offer", "answer"]), sdp: z.string().min(1).max(128_000) }).strict();
/** One bounded command. No arbitrary URLs, ports, commands, clipboard, audio or file transfer. */
export const computerCommandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("status") }).strict(),
  z.object({ operation: z.literal("signal"), signal }).strict(),
  z.object({ operation: z.literal("observe") }).strict(),
  z.object({ operation: z.literal("input"), sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    generation: computerTargetSchema.shape.generation, observationId: z.uuid().optional(), input: computerInputSchema }).strict(),
  z.object({ operation: z.literal("close") }).strict(),
]);
export type ComputerCommand = z.infer<typeof computerCommandSchema>;
export const computerCallSchema = z.object({ accessToken: computerOpenedSchema.shape.accessToken, command: computerCommandSchema }).strict();
export const computerCommandResultSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("status"), session: computerSessionSchema }).strict(),
  z.object({ operation: z.literal("signal"), signal }).strict(),
  z.object({ operation: z.literal("observe"), observation: computerObservationSchema }).strict(),
  z.object({ operation: z.literal("input"), accepted: z.literal(true) }).strict(),
  z.object({ operation: z.literal("close"), closed: z.literal(true) }).strict(),
]);
export type ComputerCommandResult = z.infer<typeof computerCommandResultSchema>;
/** Request accepted only from a genuine source-bound plugin tool; the host sets actor/chat identity. */
export const computerCanvasConfigSchema = z.object({ plugin: computerProviderSchema.shape.plugin, provider: computerProviderSchema.shape.id }).strict();
// Agent-only typed views. These never extend the viewer HTTP input union. A ref is
// tied to a single driver observation; the host never guesses its pixel position.
const controlRef = z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/u);
export const computerStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("inspect"), screenshot: z.boolean() }).strict(),
  z.object({ kind: z.literal("click"), view: z.uuid(), ref: controlRef }).strict(),
  z.object({ kind: z.literal("type"), view: z.uuid(), ref: controlRef, text: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal("scroll"), view: z.uuid(), ref: controlRef, direction: z.enum(["up", "down"]) }).strict(),
  z.object({ kind: z.literal("key"), view: z.uuid(), key: z.enum(["return", "tab", "escape", "up", "down", "left", "right"]) }).strict(),
]);
export type ComputerStep = z.infer<typeof computerStepSchema>;
export const computerViewSchema = z.object({
  view: z.uuid(), text: z.string().max(32000),
  controls: z.array(z.object({ ref: controlRef, label: z.string().max(180) }).strict()).max(200),
  image: z.object({ mimeType: z.enum(["image/png", "image/jpeg"]), data: z.string().min(4).max(2800000) }).strict().optional(),
}).strict();
export const computerHostRequestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("context") }).strict(),
  z.object({ operation: z.literal("start"), request: computerOpenSchema }).strict(),
  z.object({ operation: z.literal("step"), sessionId, step: computerStepSchema }).strict(),
  z.object({ operation: z.literal("providers") }).strict(),
  z.object({ operation: z.literal("targets"), request: computerTargetRequestSchema }).strict(),
  z.object({ operation: z.literal("present"), provider: computerProviderSchema.shape.id, plugin: computerProviderSchema.shape.plugin.optional() }).strict(),
  z.object({ operation: z.literal("open"), request: computerOpenSchema }).strict(),
  z.object({ operation: z.literal("call"), sessionId, command: computerCommandSchema }).strict(),
]);
export const computerBackendRequestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("resolve"), targetId: computerIdSchema }).strict(),
  z.object({ operation: z.literal("step"), session: computerSessionSchema, step: computerStepSchema }).strict(),
  z.object({ operation: z.literal("targets") }).strict(),
  z.object({ operation: z.literal("open"), session: computerSessionSchema }).strict(),
  ...computerCommandSchema.options.map((schema) => schema.extend({ session: computerSessionSchema })),
]);
export type ComputerBackendRequest = z.infer<typeof computerBackendRequestSchema>;
