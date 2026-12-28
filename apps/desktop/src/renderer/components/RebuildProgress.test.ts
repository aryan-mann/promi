import type { TranscriptItem } from "@promi/protocol";
import { expect, it } from "vitest";
import { outstandingRebuild } from "./RebuildProgress.js";

it("retires a rebuild only on its matching host receipt, not on a status read or another result", () => {
  const receiptId = "00000000-0000-4000-8000-000000000001";
  const row = {
    role: "tool", id: "request", toolName: "call_tools", toolCallId: "call", status: "complete", timestamp: 1, isError: false,
    input: { tool: { name: "app" }, parameters: { kind: "rebuild" } },
    content: [{ type: "text", text: JSON.stringify({ receiptId, job: { id: "job", action: "rebuild" } }) }],
  } satisfies TranscriptItem;
  const note = {
    role: "notification", id: "note", notificationId: receiptId, title: "Rebuild complete", timestamp: 2,
    priority: "normal", content: "", source: { chatId: "chat", title: "Promi" },
  } satisfies TranscriptItem;
  expect(outstandingRebuild([row, { ...note, notificationId: "another" }])).toEqual({ receiptId, jobId: "job" });
  expect(outstandingRebuild([row, note])).toBeUndefined();
  expect(outstandingRebuild([{ ...row, input: { ...row.input, parameters: { kind: "status" } } }])).toBeUndefined();
});
