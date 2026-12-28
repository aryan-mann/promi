import { Type, type Static } from "typebox";
import { validator } from "./schema.js";

export const NOTIFICATION_EVENTS = ["info", "progress", "ready", "blocker", "completion"] as const;
export type NotificationEvent = typeof NOTIFICATION_EVENTS[number];
const notificationEvent = Type.Enum(NOTIFICATION_EVENTS);

const strict = { additionalProperties: false };
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const identifier = Type.String({ minLength: 1, maxLength: 256 });
const title = Type.String({ minLength: 1, maxLength: 120 });

/**
 * Tool call IDs come from the model provider and are opaque. Some providers append the model's
 * reasoning signature to them (Gemini through an OpenAI-compatible gateway), which can run to many
 * kilobytes, so the bound only keeps one value from growing without limit.
 */
export const TOOL_CALL_ID_MAX_LENGTH = 256 * 1024;

/** The TypeBox Json extension owns both recursive inference and the serialized JSON schema. */
export const JsonValueSchema = Type.Json();

export const TranscriptUsageSchema = Type.Object({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  cacheWrite1h: Type.Optional(count),
  reasoning: Type.Optional(count),
  totalTokens: count,
  cost: Type.Object({
    input: Type.Number({ minimum: 0 }),
    output: Type.Number({ minimum: 0 }),
    cacheRead: Type.Number({ minimum: 0 }),
    cacheWrite: Type.Number({ minimum: 0 }),
    total: Type.Number({ minimum: 0 }),
    // Native provider billing provenance: absent/false means a catalogue estimate.
    totalFromProvider: Type.Optional(Type.Boolean()),
  }, strict),
}, { additionalProperties: JsonValueSchema });

const text = Type.Object({
  type: Type.Literal("text"), text: Type.String(),
}, strict);
const image = Type.Object({
  type: Type.Literal("image"),
  data: Type.String({ maxLength: Math.ceil(5 * 1024 * 1024 / 3) * 4 }),
  mimeType: Type.String({ minLength: 1, maxLength: 128 }),
}, strict);
const storedImage = Type.Object({
  type: Type.Literal("storedImage"),
  index: count,
  byteLength: count,
  mimeType: Type.String({ minLength: 1, maxLength: 128 }),
}, strict);
const thinking = Type.Object({
  type: Type.Literal("thinking"), thinking: Type.String({ maxLength: 3 * 1024 * 1024 }),
  redacted: Type.Optional(Type.Boolean()),
}, strict);
const toolFields = {
  toolCallId: Type.String({ minLength: 1, maxLength: TOOL_CALL_ID_MAX_LENGTH }),
  toolName: identifier,
  input: JsonValueSchema,
  /** Presentation only; never part of tool arguments or token accounting. */
  usageHint: Type.Optional(Type.String({ maxLength: 240 })),
};
const toolCall = Type.Object({ type: Type.Literal("toolCall"), ...toolFields }, strict);
const base = { id: identifier, timestamp: count };
const assistant = {
  ...base,
  role: Type.Literal("assistant"),
  content: Type.Array(Type.Union([text, thinking, toolCall]), { maxItems: 2_000 }),
  model: Type.Object({ provider: Type.String({ minLength: 1, maxLength: 128 }), id: identifier }, strict),
  responseModel: Type.Optional(Type.String({ maxLength: 256 })),
  usage: Type.Optional(TranscriptUsageSchema),
  answeredMessageUi: Type.Optional(Type.Array(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,63}$" }), { maxItems: 64 })),
};
const tool = {
  ...base,
  role: Type.Literal("tool"),
  ...toolFields,
  content: Type.Array(Type.Union([text, image, storedImage]), { maxItems: 2_000 }),
  details: Type.Optional(JsonValueSchema),
  usage: Type.Optional(TranscriptUsageSchema),
};

export const SessionHistoryItemSchema = Type.Union([
  Type.Object({ ...base, role: Type.Literal("user"), content: Type.Array(Type.Union([text, image, storedImage]), { maxItems: 2_000 }) }, strict),
  Type.Object({ ...assistant, status: Type.Literal("streaming") }, strict),
  Type.Object({ ...assistant, status: Type.Literal("complete"), stopReason: Type.Union([Type.Literal("stop"), Type.Literal("length"), Type.Literal("toolUse")]) }, strict),
  Type.Object({ ...assistant, status: Type.Literal("error"), stopReason: Type.Literal("error"), errorMessage: Type.Optional(Type.String({ maxLength: 100_000 })) }, strict),
  Type.Object({ ...assistant, status: Type.Literal("aborted"), stopReason: Type.Literal("aborted"), errorMessage: Type.Optional(Type.String({ maxLength: 100_000 })) }, strict),
  Type.Object({
    ...base,
    role: Type.Literal("notification"),
    // Product provenance, not inferred from notification prose or delivery urgency.
    notificationKind: Type.Optional(Type.Union([
      Type.Literal("scheduled-return"), Type.Literal("handoff"), Type.Literal("automation-start"),
    ])),
    title,
    priority: Type.Union([Type.Literal("normal"), Type.Literal("high")]),
    summary: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
    // Retained for old snapshots. New transcript projections leave this empty.
    content: Type.String({ maxLength: 60_000 }),
    urgent: Type.Optional(Type.Boolean()),
    // Presentation-only link to the exact earlier host note. Never authorizes a change.
    pluginProgressId: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
    notificationId: Type.Optional(Type.String({ pattern: "^[a-f0-9-]{32,64}$" })),
    source: Type.Object({
      chatId: identifier, title, runId: Type.Optional(identifier),
      automation: Type.Optional(Type.Object({ id: identifier, name: title }, strict)),
    }, strict),
    project: Type.Optional(Type.Object({
      id: identifier, name: title, threadName: Type.String({ minLength: 1, maxLength: 64 }),
      event: notificationEvent,
      eventId: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    }, strict)),
    /** A sub-thread or fork reporting to the chat it nests under. */
    parent: Type.Optional(Type.Object({
      event: notificationEvent,
      eventId: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    }, strict)),
  }, strict),
  Type.Object({ ...tool, status: Type.Literal("running"), isError: Type.Literal(false) }, strict),
  Type.Object({ ...tool, status: Type.Literal("complete"), isError: Type.Literal(false) }, strict),
  Type.Object({ ...tool, status: Type.Literal("error"), isError: Type.Literal(true) }, strict),
]);
export type SessionHistoryItem = Static<typeof SessionHistoryItemSchema>;
export const sessionHistoryItemSchema = validator(SessionHistoryItemSchema);
