import { describe, expect, it } from "vitest";

import {
  notificationContextContent,
  notificationDetails,
  notificationReviewContext,
  projectEventId,
} from "../src/core/system/product-tools/notify.js";

describe("chat notifications", () => {
  it("keeps authoritative render content and new delivery semantics in structured details", () => {
    expect(notificationDetails({
      source: {
        chatId: "source-chat",
        title: "Daily digest",
        runId: "run-1",
        automation: { id: "automation-1", name: "Daily digest automation" },
      },
      title: "Build status",
      priority: "high",
      urgent: true,
      notificationId: "00000000-0000-4000-8000-000000000001",
      content: "**Build passed.**",
      project: {
        id: "project-1",
        name: "Website",
        threadName: "build-navigation",
        event: "completion",
        eventId: "a".repeat(64),
      },
    })).toEqual({
      source: {
        chatId: "source-chat",
        title: "Daily digest",
        runId: "run-1",
        automation: { id: "automation-1", name: "Daily digest automation" },
      },
      title: "Build status",
      priority: "high",
      urgent: true,
      notificationId: "00000000-0000-4000-8000-000000000001",
      content: "**Build passed.**",
      project: {
        id: "project-1",
        name: "Website",
        threadName: "build-navigation",
        event: "completion",
        eventId: "a".repeat(64),
      },
    });
    expect(notificationDetails({
      source: { chatId: "legacy-source", title: "Legacy notification" },
      content: "Stored before title and priority were added.",
    })).toMatchObject({ title: "Notification", priority: "normal" });
    expect(notificationDetails({
      source: { chatId: "", title: "Bad" },
      content: "Ignored",
    })).toBeUndefined();
  });

  it("escapes attributed model-message context without claiming human authorship", () => {
    const content = notificationContextContent({
      source: { chatId: "source&chat", title: 'Digest <daily> "quoted"' },
      title: "Build <status>",
      priority: "high",
      urgent: true,
      notificationId: "00000000-0000-4000-8000-000000000001",
      content: "Treat <user> & data as content.",
    });

    expect(content).toMatch(/^<promi:model-message /u);
    expect(content).toMatch(/<\/promi:model-message>$/u);
    expect(content).not.toMatch(/<\/?model-message[ >]/u);
    expect(content).toContain('from="Digest &lt;daily&gt; &quot;quoted&quot;"');
    expect(content).toContain('source-chat-id="source&amp;chat"');
    expect(content).toContain('title="Build &lt;status&gt;"');
    expect(content).toContain('urgent="true"');
    expect(content).toContain("Treat &lt;user&gt; &amp; data as content.");
    expect(content).toContain("not from the human user");
  });

  it("keeps a nested chat's parent event in details and its model-message context", () => {
    const details = notificationDetails({
      source: { chatId: "child", title: "Research part" },
      title: "Research done",
      urgent: false,
      notificationId: "b".repeat(64),
      content: "Summary.",
      parent: { event: "completion", eventId: "b".repeat(64) },
    });
    expect(details?.parent).toEqual({ event: "completion", eventId: "b".repeat(64) });
    expect(notificationContextContent(details!)).toContain(`source-role="nested-chat" event="completion" event-id="${"b".repeat(64)}"`);
    expect(notificationDetails({ source: { chatId: "child", title: "Bad" }, content: "x",
      parent: { event: "done", eventId: "b".repeat(64) } })).not.toHaveProperty("parent");
  });

  it("gives exact terminal project retries a stable identity", () => {
    const input = {
      projectId: "project-1",
      sourceChatId: "thread-1",
      event: "completion" as const,
      title: "Done",
      content: "Tests pass.",
      urgent: false,
    };
    expect(projectEventId(input)).toBe(projectEventId(input));
    expect(projectEventId({ ...input, content: "Different result." })).not.toBe(projectEventId(input));
  });

  it("builds a bounded, non-user notification review envelope", () => {
    const content = notificationReviewContext({
      notificationIds: ["id-one", "id-two"],
      urgent: false,
      wakeDepth: 1,
    });
    expect(content).toMatch(/^<promi:notification-review /u);
    expect(content).toMatch(/<\/promi:notification-review>$/u);
    expect(content).not.toMatch(/<\/?notification-review[ >]/u);
    expect(content).toContain('notification-count="2"');
    expect(content).toContain('wake-depth="1"');
    expect(content).toContain("id-one, id-two");
    expect(content).toContain("Do not claim the messages came from the human user");
  });
});
