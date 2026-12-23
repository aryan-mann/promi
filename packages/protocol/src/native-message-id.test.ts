import { describe, expect, it } from "vitest";
import { conversationMessageIdSchema, conversationReplaySchema, conversationRewindSchema } from "./core.js";

describe("native and historical conversation message identities", () => {
  it.each(["m-1", "h-imported_123-abc", "d-59-0", "d-600-2"])("accepts the same actual identity in rewind and replay: %s", messageId => {
    expect(conversationMessageIdSchema.parse(messageId)).toBe(messageId);
    expect(conversationRewindSchema.parse({ messageId })).toEqual({ messageId });
    expect(conversationReplaySchema.parse({ messageId, model: { provider: "fixture", id: "fixture" } }).messageId).toBe(messageId);
  });
  it.each(["d-0-0", "d-01-0", "d-1--1", "d-1-x", "d-1", "d-1-0-extra", "d-1-0/../../"])("rejects malformed/noncanonical native identity: %s", messageId => {
    expect(() => conversationRewindSchema.parse({ messageId })).toThrow();
    expect(() => conversationReplaySchema.parse({ messageId, model: { provider: "fixture", id: "fixture" } })).toThrow();
  });
  it("keeps the request envelopes strict", () => {
    expect(() => conversationRewindSchema.parse({ messageId: "d-59-0", authority: true })).toThrow();
    expect(() => conversationReplaySchema.parse({ messageId: "d-59-0", model: { provider: "fixture", id: "fixture" }, authority: true })).toThrow();
  });
});
