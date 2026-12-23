import { describe, expect, it } from "vitest";
import { canEditPendingMessage, queuedMessageEditConflict, type PendingMessage } from "./queued-message-edit.js";

const message: PendingMessage = { kind: "message", id: "one", text: "Original", imageCount: 1, status: "queued", canEdit: true };

describe("queued-message editor availability", () => {
  it("requires explicit capability and a still-waiting message", () => {
    expect(canEditPendingMessage(message)).toBe(true);
    expect(canEditPendingMessage({ ...message, canEdit: undefined })).toBe(false);
    expect(canEditPendingMessage({ ...message, status: "sending" })).toBe(false);
    expect(canEditPendingMessage({ ...message, status: "failed" })).toBe(false);
    expect(canEditPendingMessage({ kind: "command", id: "command", text: "/compact", imageCount: 0, status: "waiting" })).toBe(false);
    expect(canEditPendingMessage(undefined)).toBe(false);
  });

  it("detects dispatch, removal, replacement and concurrent edits without modifying the draft source", () => {
    const initial = structuredClone(message);
    expect(queuedMessageEditConflict(initial, message)).toBeUndefined();
    expect(queuedMessageEditConflict(initial, { ...message, status: "sending" })).toContain("no longer be edited");
    expect(queuedMessageEditConflict(initial, undefined)).toContain("no longer pending");
    expect(queuedMessageEditConflict(initial, { ...message, id: "another" })).toContain("no longer pending");
    expect(queuedMessageEditConflict(initial, { ...message, text: "Changed elsewhere" })).toContain("changed elsewhere");
    expect(initial).toEqual(message);
  });
});
