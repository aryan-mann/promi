import { sessionHistoryItemSchema } from "@promi/protocol";
import { expect, it } from "vitest";
import { attributedInput } from "../src/core/system/product-tools/notifications.js";

function project(entry: Parameters<typeof attributedInput>[0]) {
  const attribution = attributedInput(entry, "current", "This chat");
  if (!attribution || typeof attribution !== "object" || Array.isArray(attribution)) throw new Error("Expected notification attribution");
  return sessionHistoryItemSchema.parse({ id: "fixture", timestamp: 0, role: "notification", ...attribution });
}

it("uses a scheduled return's recorded reason, not its internal prompt or check output, as the title", () => {
  const content = "Internal reminder\nUntrusted check outcome: fixture";
  expect(project({ kind: "promi.scheduled-return", data: { title: " Check build results " },
    model: [{ role: "user", content, timestamp: 0 }] })).toMatchObject({
    notificationKind: "scheduled-return", title: "Check build results", content: "",
  });
  expect(project({ kind: "promi.scheduled-return", model: [{ role: "user", content, timestamp: 0 }] })).toMatchObject({
    notificationKind: "scheduled-return", title: "Scheduled return",
  });
});

it("shows the recorded handoff title and sender, never derives copy from agent instructions", () => {
  const source = { chatId: "sender", title: "Release check" };
  const content = "Synthetic only: internal handoff instructions";
  const model = [{ role: "user", content, timestamp: 0 }];
  expect(project({ kind: "promi.handoff", data: { source, displayTitle: " Browser checklist review ", goal: content }, model })).toMatchObject({
    notificationKind: "handoff", title: "Browser checklist review", content: "", source,
  });
  expect(project({ kind: "promi.handoff", data: { source, goal: content }, model })).toMatchObject({
    notificationKind: "handoff", title: "Chat handoff", content: "", source,
  });
});

it("projects explicit human copy without the agent payload and leaves the durable entry unchanged", () => {
  const data = { title: "Build finished", priority: "normal", summary: "All tests passed.", content: "Synthetic agent payload", source: { chatId: "sender", title: "Build" } };
  expect(project({ kind: "promi.notification", data })).toMatchObject({ title: data.title, summary: data.summary, content: "" });
  expect(data.content).toBe("Synthetic agent payload");
  const legacy = { kind: "promi.legacy-custom", data: { customType: "promi.notification", display: true, details: data } };
  expect(project(legacy)).toMatchObject({ content: "" });
  expect(attributedInput(legacy, "current", "This chat", true)).toMatchObject({ content: data.content });
});

it("distinguishes an automation start without claiming that it finished", () => {
  expect(project({ kind: "promi.automation" })).toMatchObject({ notificationKind: "automation-start", title: "Automation started" });
});
