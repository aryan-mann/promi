import { describe, expect, expectTypeOf, it } from "vitest";
import { Compile } from "typebox/compile";
import { Value } from "typebox/value";
import { type Static, type TSchema } from "typebox";
import { type InputOf, type Ref } from "@earendil-works/chord";
import {
  Chat, Presentation, SessionSnapshotSchema, chatSnapshotSchema, chatSnapshotHeaderSchema,
  PresentationSnapshotSchema, presentationSnapshotSchema, SelectionResultSchema, selectionResultSchema,
  editQueuedMessageSchema, PendingWorkItemSchema,
  QueuedMessageSchema, queuedMessageSchema, type QueuedMessage, type SessionSnapshot, type SelectionResult,
} from "./chat.js";
import { SessionHistoryItemSchema, sessionHistoryItemSchema, type SessionHistoryItem } from "./transcript.js";
import { validator } from "./schema.js";

const user: SessionHistoryItem = { id: "m-0", timestamp: 0, role: "user", content: [{ type: "text", text: "Hello" }] };
const snapshot: SessionSnapshot = {
  id: "chat", cwd: "/work", createdAt: 0, updatedAt: 1, phase: "idle", model: { provider: "test", id: "model" },
  thinkingLevel: "off", revision: 0, transcript: [user], pendingWork: [],
};
const attachment = { serverId: "server", sessionId: "chat", attachmentId: "attachment" };

function parity<S extends TSchema>(schema: S, values: readonly { value: unknown; valid: boolean }[]) {
  const compiled = Compile(schema);
  const adapter = validator(schema);
  for (const { value, valid } of values) {
    expect(Value.Check(schema, value)).toBe(valid);
    expect(compiled.Check(value)).toBe(valid);
    expect(adapter.safeParse(value).success).toBe(valid);
  }
}

describe("canonical Chord product contracts", () => {
  it("infers state, address and selection call types from the actual remote contracts", () => {
    expectTypeOf<Static<typeof SessionSnapshotSchema>>().toEqualTypeOf<SessionSnapshot>();
    expectTypeOf<Ref<typeof Chat>["state"]["value"]>().toEqualTypeOf<SessionSnapshot>();
    expectTypeOf<InputOf<typeof Chat>>().toEqualTypeOf<{ sessionId: string; attachmentId: string }>();
    expectTypeOf<Awaited<ReturnType<Ref<typeof Presentation>["attach"]>>>().toEqualTypeOf<SelectionResult>();
    expectTypeOf<ReturnType<typeof queuedMessageSchema.parse>>().toEqualTypeOf<QueuedMessage>();
    expect(Chat.def.variants.default.state.state).toBe(SessionSnapshotSchema);
    expect(Presentation.def.variants.default.state.state).toBe(PresentationSnapshotSchema);
    expect(Presentation.def.variants.default.methods.attach.result).toBe(SelectionResultSchema);
    expect(Chat.def.host).toEqual({ name: "server" });
  });

  it("checks real snapshot values without reparsing substitutes or cloning transcript identities", () => {
    parity(SessionSnapshotSchema, [
      { value: snapshot, valid: true },
      { value: { ...snapshot, transcript: [{ ...user, content: [{ type: "text", text: 123 }] }] }, valid: false },
      { value: { ...snapshot, revision: -1 }, valid: false },
      { value: { ...snapshot, revision: 0.5 }, valid: false },
      { value: { ...snapshot, thinkingLevel: "invented" }, valid: false },
      { value: { ...snapshot, pendingWork: undefined }, valid: false },
      { value: { ...snapshot, extra: true }, valid: false },
      { value: { ...snapshot, transcript: Array.from({ length: 161 }, () => user) }, valid: false },
    ]);
    expect(chatSnapshotSchema.parse(snapshot)).toBe(snapshot);
    expect(sessionHistoryItemSchema.parse(user)).toBe(user);
    expect(chatSnapshotHeaderSchema.parse(snapshot).transcript[0]).toBe(user);
  });

  it("keeps presentation selection and capability validation identical", () => {
    const selection = { revision: 1, attachment };
    const presentation = { serverId: "server", revision: 1, attachment };
    parity(SelectionResultSchema, [
      { value: selection, valid: true },
      { value: { revision: 1, attachment: null }, valid: false },
      { value: { revision: 1, attachment: { ...attachment, attachmentId: "" } }, valid: false },
    ]);
    parity(PresentationSnapshotSchema, [
      { value: presentation, valid: true },
      { value: { ...presentation, attachment: null }, valid: true },
      { value: { ...presentation, revision: -1 }, valid: false },
    ]);
    expect(selectionResultSchema.parse(selection)).toBe(selection);
    expect(presentationSnapshotSchema.parse(presentation)).toBe(presentation);
  });

  it("retains transcript variants, recursive JSON and upstream usage extensions", () => {
    const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, providerMetric: { nested: [1, null, true] } };
    const assistant = { id: "m-1", timestamp: 1, role: "assistant", model: snapshot.model,
      content: [{ type: "thinking", thinking: "", redacted: true }], usage };
    const tool = { id: "m-2", timestamp: 2, role: "tool", toolCallId: "call", toolName: "test",
      input: { nested: [{ deeper: [null, { ok: true }] }] }, details: { answer: [1, "two"] }, content: [] };
    parity(SessionHistoryItemSchema, [
      { value: user, valid: true },
      { value: { ...assistant, status: "streaming" }, valid: true },
      { value: { ...assistant, status: "complete", stopReason: "toolUse" }, valid: true },
      { value: { ...assistant, status: "error", stopReason: "error" }, valid: true },
      { value: { ...assistant, status: "aborted", stopReason: "aborted" }, valid: true },
      { value: { ...assistant, status: "complete", stopReason: "error" }, valid: false },
      { value: { ...tool, status: "running", isError: false }, valid: true },
      { value: { ...tool, status: "complete", isError: false }, valid: true },
      { value: { ...tool, status: "error", isError: true }, valid: true },
      { value: { ...tool, status: "running", isError: true }, valid: false },
      { value: { ...tool, status: "complete", isError: false, input: { nested: { bad: undefined } } }, valid: false },
      { value: { ...tool, status: "complete", isError: false, details: { bad: Infinity } }, valid: false },
      { value: { id: "notice", timestamp: 0, role: "notification", title: "Done", priority: "normal", content: "Ready", source: { chatId: "other", title: "Other" } }, valid: true },
    ]);
  });

  it("bounds text edits and exposes only an explicit pending-message edit capability", () => {
    const input = { text: "after", expectedText: "before" };
    expect(editQueuedMessageSchema.parse(input)).toEqual(input);
    for (const value of [{ text: "after" }, { ...input, text: "x".repeat(60_001) },
      { ...input, expectedText: "x".repeat(60_001) }, { ...input, images: [] }]) {
      expect(editQueuedMessageSchema.safeParse(value).success).toBe(false);
    }
    const message = { kind: "message", id: "12345678-1234-4234-8234-123456789abc", text: "queued", imageCount: 0, status: "queued" };
    parity(PendingWorkItemSchema, [
      { value: message, valid: true },
      { value: { ...message, canEdit: true }, valid: true },
      { value: { ...message, canEdit: "yes" }, valid: false },
      { value: { ...message, kind: "command", status: "waiting", canEdit: true }, valid: false },
    ]);
  });

  it("keeps the composable queue validator in parity with its canonical schema", () => {
    const queue = { id: "12345678-1234-4234-8234-123456789abc", text: "send", imageCount: 0, status: "queued" };
    for (const value of [queue, { ...queue, error: "failed" }, { ...queue, imageCount: 5 }, { ...queue, id: "invalid" }, { ...queue, extra: true }]) {
      expect(queuedMessageSchema.safeParse(value).success).toBe(Value.Check(QueuedMessageSchema, value));
    }
  });
});
