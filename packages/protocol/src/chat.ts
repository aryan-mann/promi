import { hostNamed, method, remote } from "@earendil-works/chord";
import { Type, type Static } from "typebox";
import { z } from "zod";
import { SessionHistoryItemSchema, type SessionHistoryItem } from "./transcript.js";
import { validator } from "./schema.js";

export type { JsonValue } from "@earendil-works/chord";
export type TranscriptItem = SessionHistoryItem;
export type UserTranscriptItem = Extract<TranscriptItem, { role: "user" }>;
export type AssistantTranscriptItem = Extract<TranscriptItem, { role: "assistant" }>;
export type ToolTranscriptItem = Extract<TranscriptItem, { role: "tool" }>;
export type NotificationTranscriptItem = Extract<TranscriptItem, { role: "notification" }>;
export type Usage = NonNullable<AssistantTranscriptItem["usage"]>;

const strict = { additionalProperties: false };
// Matches Zod's UUID contract, including the nil and max UUIDs; no global format registration.
const uuid = Type.String({ pattern: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$" });
const id = Type.String({ minLength: 1 });
const revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const ThinkingLevelSchema = Type.Union([
  Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"),
  Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max"),
]);
export const thinkingLevelSchema = validator(ThinkingLevelSchema);
export type ThinkingLevel = Static<typeof ThinkingLevelSchema>;
export const SessionPhaseSchema = Type.Union([
  Type.Literal("idle"), Type.Literal("turn"), Type.Literal("compaction"), Type.Literal("branch_summary"), Type.Literal("retry"),
]);
export const sessionPhaseSchema = validator(SessionPhaseSchema);
export type SessionPhase = Static<typeof SessionPhaseSchema>;
export const ModelRefSchema = Type.Object({ provider: id, id }, strict);
export const modelRefSchema = validator(ModelRefSchema);
export type ModelRef = Static<typeof ModelRefSchema>;
export const ModelEffortSelectionSchema = Type.Object({ model: ModelRefSchema, thinkingLevel: ThinkingLevelSchema }, strict);
export const modelEffortSelectionSchema = validator(ModelEffortSelectionSchema);
export type ModelEffortSelection = Static<typeof ModelEffortSelectionSchema>;
export const ModelMetadataSchema = Type.Object({
  ...ModelRefSchema.properties,
  name: Type.String(), api: Type.String(), reasoning: Type.Boolean(),
  input: Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")])),
  contextWindow: Type.Number({ exclusiveMinimum: 0 }), maxTokens: Type.Number({ exclusiveMinimum: 0 }),
  cost: Type.Object({ input: Type.Number(), output: Type.Number(), cacheRead: Type.Number(), cacheWrite: Type.Number() }, strict),
  supportedThinkingLevels: Type.Array(ThinkingLevelSchema), authenticated: Type.Boolean(),
}, strict);
export const modelMetadataSchema = validator(ModelMetadataSchema);
export type ModelMetadata = Static<typeof ModelMetadataSchema>;
export const SessionMetadataSchema = Type.Object({
  id, createdAt: Type.Number(), updatedAt: Type.Optional(Type.Number()),
  parentSessionId: Type.Optional(Type.String()), sessionName: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()),
}, strict);
export const sessionMetadataSchema = validator(SessionMetadataSchema);
export type SessionMetadata = Static<typeof SessionMetadataSchema>;

const pendingFields = {
  id: uuid, text: Type.String({ maxLength: 60_000 }), imageCount: Type.Integer({ minimum: 0, maximum: 4 }),
  error: Type.Optional(Type.String({ maxLength: 1_000 })),
};
export const QueuedMessageSchema = Type.Object({
  ...pendingFields, status: Type.Union([Type.Literal("queued"), Type.Literal("sending"), Type.Literal("failed")]),
}, strict);
// Storage composes this object's fields with .omit/.extend. All constraints still come from TypeBox.
export const queuedMessageSchema = z.object({
  id: validator(QueuedMessageSchema.properties.id),
  text: validator(QueuedMessageSchema.properties.text),
  imageCount: validator(QueuedMessageSchema.properties.imageCount),
  status: validator(QueuedMessageSchema.properties.status),
  error: validator(QueuedMessageSchema.properties.error).optional(),
}).strict();
export type QueuedMessage = Static<typeof QueuedMessageSchema>;
export const CommandActivitySchema = Type.Object({
  ...pendingFields, status: Type.Union([Type.Literal("waiting"), Type.Literal("running"), Type.Literal("failed")]),
}, strict);
export const commandActivitySchema = validator(CommandActivitySchema);
export type CommandActivity = Static<typeof CommandActivitySchema>;
export const PendingWorkItemSchema = Type.Union([
  Type.Object({ ...QueuedMessageSchema.properties, kind: Type.Literal("message"),
    canEdit: Type.Optional(Type.Literal(true)),
  }, strict),
  Type.Object({ ...CommandActivitySchema.properties, kind: Type.Literal("command") }, strict),
]);
export const pendingWorkItemSchema = validator(PendingWorkItemSchema);
export type PendingWorkItem = Static<typeof PendingWorkItemSchema>;
export const sendQueuedMessagesSchema = validator(Type.Object({ ids: Type.Array(uuid, { minItems: 1, maxItems: 1_000 }) }, strict));
export const reorderPendingWorkSchema = validator(Type.Object({ ids: Type.Array(uuid, { maxItems: 1_000 }) }, strict));
export const editQueuedMessageSchema = validator(Type.Object({
  text: pendingFields.text,
  expectedText: pendingFields.text,
}, strict));
export type QueuedMessageEdit = z.infer<typeof editQueuedMessageSchema>;

export const SessionRunFailureSchema = Type.Object({
  reason: Type.String({ minLength: 1, maxLength: 64 }),
  detail: Type.Optional(Type.String({ maxLength: 2_000 })),
}, strict);
export type SessionRunFailure = Static<typeof SessionRunFailureSchema>;

export const SessionCompactionFailureSchema = Type.Object({
  trigger: Type.String({ minLength: 1, maxLength: 64 }),
  error: Type.String({ minLength: 1, maxLength: 2_000 }),
}, strict);
export type SessionCompactionFailure = Static<typeof SessionCompactionFailureSchema>;

/** The same bounded, presentation-safe projection serves HTTP previews and live replication. */
export const SessionSnapshotSchema = Type.Object({
  id, name: Type.Optional(Type.String()), cwd: Type.String(), createdAt: Type.Number(), updatedAt: Type.Number(),
  phase: SessionPhaseSchema, model: ModelRefSchema, thinkingLevel: ThinkingLevelSchema, revision,
  extensionGeneration: Type.Optional(revision),
  runFailure: Type.Optional(SessionRunFailureSchema),
  compactionFailure: Type.Optional(SessionCompactionFailureSchema),
  transcript: Type.Array(SessionHistoryItemSchema, { maxItems: 160 }),
  pendingWork: Type.Array(PendingWorkItemSchema, { maxItems: 1_000 }),
}, strict);
export const chatSnapshotSchema = validator(SessionSnapshotSchema);
export type SessionSnapshot = Static<typeof SessionSnapshotSchema>;
/** Only the changed transcript items need full validation after an immutable Chord update. */
export const SessionSnapshotHeaderSchema = Type.Object({
  ...SessionSnapshotSchema.properties, transcript: Type.Array(Type.Unknown(), { maxItems: 160 }),
}, strict);
export const chatSnapshotHeaderSchema = validator(SessionSnapshotHeaderSchema);
export const CreateChatOptionsSchema = Type.Object({
  id: Type.Optional(uuid), parentChatId: Type.Optional(uuid), cwd: Type.Optional(Type.String()),
  name: Type.Optional(Type.String({ maxLength: 120 })), model: Type.Optional(ModelRefSchema),
}, strict);
export const createChatSchema = validator(CreateChatOptionsSchema);
export type CreateChatOptions = Static<typeof CreateChatOptionsSchema>;
export const ChatPromptSchema = Type.Object({ text: Type.String({ minLength: 1, maxLength: 60_000 }) }, strict);
export const chatPromptSchema = validator(ChatPromptSchema);
const ChatSubmitSchema = Type.Object({ ...ChatPromptSchema.properties,
  timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
}, strict);
export const chatSubmitSchema = validator(ChatSubmitSchema);

export const AttachmentDescriptorSchema = Type.Object({ serverId: id, sessionId: id, attachmentId: id }, strict);
export type AttachmentDescriptor = Static<typeof AttachmentDescriptorSchema>;
export const attachmentDescriptorSchema = validator(AttachmentDescriptorSchema);
export const SelectionResultSchema = Type.Object({ revision, attachment: AttachmentDescriptorSchema }, strict);
export type SelectionResult = Static<typeof SelectionResultSchema>;
export const selectionResultSchema = validator(SelectionResultSchema);
export const PresentationSnapshotSchema = Type.Object({
  serverId: id, revision, attachment: Type.Union([AttachmentDescriptorSchema, Type.Null()]),
}, strict);
export type PresentationSnapshot = Static<typeof PresentationSnapshotSchema>;
export const presentationSnapshotSchema = validator(PresentationSnapshotSchema);

/** Each principal owns one presentation; attachment capabilities never enter product metadata. */
export const Presentation = remote("promi.presentation", {
  version: 1, input: Type.Object({}, strict), host: hostNamed("server"),
  variants: { default: {
    state: { state: PresentationSnapshotSchema },
    methods: {
      list: method(undefined, Type.Array(SessionMetadataSchema)),
      create: method(CreateChatOptionsSchema, SelectionResultSchema),
      attach: method(Type.Object({ sessionId: id, traceId: Type.Optional(Type.String({ format: "uuid" })) }, strict), SelectionResultSchema),
      detach: method(Type.Object({ attachmentId: id }, strict)),
    },
  } },
});

export const Chat = remote("promi.chat", {
  version: 1, input: Type.Object({ sessionId: id, attachmentId: id }, strict), host: hostNamed("server"),
  variants: { default: {
    state: { state: SessionSnapshotSchema },
    methods: {
      submit: method(ChatSubmitSchema), steer: method(ChatPromptSchema), abort: method(),
      setModel: method(ModelRefSchema), setThinking: method(ThinkingLevelSchema),
      setModelEffort: method(ModelEffortSelectionSchema),
    },
  } },
});
