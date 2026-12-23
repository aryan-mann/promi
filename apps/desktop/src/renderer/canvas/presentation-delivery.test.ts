import type { CanvasPresentation } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { PresentationDelivery } from "./presentation-delivery.js";

const ids = {
  report: "00000000-0000-4000-8000-000000000001",
  unseen: "00000000-0000-4000-8000-000000000002",
  later: "00000000-0000-4000-8000-000000000003",
  other: "00000000-0000-4000-8000-000000000004",
  app: "00000000-0000-4000-8000-000000000005",
};

function presented(id: string, extra: Partial<CanvasPresentation> = {}): CanvasPresentation {
  return {
    id,
    sessionId: "chat-a",
    item: { kind: "file", config: { path: `/tmp/${id}.html` } },
    createdAt: 1,
    ...extra,
  };
}

const opened = (delivery: PresentationDelivery, sessionId: string, presentations: CanvasPresentation[]) =>
  delivery.take(sessionId, presentations).map((presentation) => presentation.id);

describe("canvas presentation delivery", () => {
  it("does not reopen a closed tab when the chat's canvas mounts again", () => {
    const delivery = new PresentationDelivery();
    delivery.observe([]);
    expect(opened(delivery, "chat-a", [presented(ids.report)])).toEqual([ids.report]);
    // Leaving for a project or Automations page and coming back remounts the canvas.
    expect(opened(delivery, "chat-a", [presented(ids.report, { openedAt: 2 })])).toEqual([]);
  });

  it("opens earlier items after a reload or in a new window only when nothing showed them", () => {
    const delivery = new PresentationDelivery();
    const items = [presented(ids.report, { openedAt: 2 }), presented(ids.unseen)];
    delivery.observe(items);

    expect(opened(delivery, "chat-a", items)).toEqual([ids.unseen]);
  });

  it("opens items presented while this window is open, even when another window showed them first", () => {
    const delivery = new PresentationDelivery();
    delivery.observe([presented(ids.report, { openedAt: 2 })]);

    expect(opened(delivery, "chat-a", [presented(ids.report, { openedAt: 2 }), presented(ids.later, { openedAt: 3 })]))
      .toEqual([ids.later]);
  });

  it("leaves other chats' items for their own canvas", () => {
    const delivery = new PresentationDelivery();
    delivery.observe([]);
    const items = [presented(ids.report), presented(ids.other, { sessionId: "chat-b" })];

    expect(opened(delivery, "chat-a", items)).toEqual([ids.report]);
    expect(opened(delivery, "chat-b", items)).toEqual([ids.other]);
  });

  it("does not open an MCP App that already ended", () => {
    const delivery = new PresentationDelivery();
    delivery.observe([]);

    expect(opened(delivery, "chat-a", [presented(ids.app, { closed: { at: 2, reason: "host-closed" } })])).toEqual([]);
  });
});
