import { describe, expect, it, vi } from "vitest";

import { InterruptibleOperationBroker } from "../src/core/state/interruptible-operations.js";

describe("InterruptibleOperationBroker", () => {
  it("publishes active work and returns completed outcomes", async () => {
    const broker = new InterruptibleOperationBroker();
    const listener = vi.fn();
    broker.subscribe(listener);

    const running = broker.run(
      {
        sessionId: "chat-1",
        toolCallId: "tool-1",
        kind: "wait",
        label: "Waiting for 1 second",
        startedAt: 1_000,
        expectedEndAt: 2_000,
      },
      async () => "done",
    );

    expect(broker.snapshot()).toEqual([
      expect.objectContaining({
        sessionId: "chat-1",
        toolCallId: "tool-1",
        kind: "wait",
      }),
    ]);
    await expect(running).resolves.toMatchObject({ status: "completed", value: "done" });
    expect(broker.snapshot()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("cancels only operations owned by the interrupted session", async () => {
    const broker = new InterruptibleOperationBroker();
    const running = broker.run(
      {
        sessionId: "chat-1",
        toolCallId: "tool-1",
        kind: "wait",
        label: "Waiting",
        startedAt: 1_000,
      },
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );

    expect(broker.cancelSession("chat-2", "user_message")).toBe(0);
    expect(broker.cancelSession("chat-1", "user_message")).toBe(1);
    await expect(running).resolves.toMatchObject({
      status: "cancelled",
      reason: "user_message",
    });
    expect(broker.snapshot()).toEqual([]);
  });
});
