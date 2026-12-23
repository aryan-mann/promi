import { describe, expect, it } from "vitest";

import { InteractionBroker } from "../src/core/state/interaction-broker.js";

function request(broker: InteractionBroker) {
  return broker.request({
    kind: "select",
    sessionId: "profile",
    title: "Choose an option",
    options: ["Analysis", "Research"],
  });
}

describe("InteractionBroker", () => {
  it("publishes a request and resolves it with an offered selection", async () => {
    const broker = new InteractionBroker();
    const waiting = request(broker);
    const pending = broker.snapshot()[0];
    expect(pending).toMatchObject({ kind: "select", sessionId: "profile" });

    broker.respond({
      kind: "select",
      interactionId: pending?.id as string,
      value: "Research",
    });

    await expect(waiting).resolves.toEqual({
      status: "submitted",
      kind: "select",
      value: "Research",
    });
    expect(broker.snapshot()).toEqual([]);
  });

  it("rejects a selection the core did not offer", () => {
    const broker = new InteractionBroker();
    void request(broker);
    const pending = broker.snapshot()[0];

    expect(() =>
      broker.respond({
        kind: "select",
        interactionId: pending?.id as string,
        value: "Unavailable",
      }),
    ).toThrow(/not offered/);
    expect(broker.snapshot()).toHaveLength(1);
    broker.close();
  });

  it("resolves a typed inline UI response for the matching tool call", async () => {
    const broker = new InteractionBroker();
    const waiting = broker.request({
      kind: "ui",
      sessionId: "chat-1",
      toolCallId: "call-ui",
      presentation: {
        kind: "questions",
        questions: [{ id: "name", kind: "text", question: "What is your name?" }],
      },
    });
    const pending = broker.snapshot()[0];

    broker.respond({
      kind: "ui",
      interactionId: pending?.id as string,
      value: { name: "Aryan" },
    });

    await expect(waiting).resolves.toEqual({
      status: "submitted",
      kind: "ui",
      value: { name: "Aryan" },
    });
    expect(broker.snapshot()).toEqual([]);
  });

  it("rejects a UI response sent to a different interaction kind", () => {
    const broker = new InteractionBroker();
    void request(broker);
    const pending = broker.snapshot()[0];

    expect(() => broker.respond({
      kind: "ui",
      interactionId: pending?.id as string,
      value: "wrong kind",
    })).toThrow(/does not match/);
    broker.close();
  });

  it("cancels waiting work when its session is disposed", async () => {
    const broker = new InteractionBroker();
    const waiting = request(broker);

    broker.cancelSession("profile");

    await expect(waiting).resolves.toEqual({ status: "cancelled" });
    expect(broker.snapshot()).toEqual([]);
  });
});
