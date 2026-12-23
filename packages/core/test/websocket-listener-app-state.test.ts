import { randomUUID } from "node:crypto";

import { subscribeCoreState } from "@promi/client";
import type { CoreStateInvalidation } from "@promi/protocol";
import { expect, it, vi } from "vitest";

import { PromiWebSocketListener, type WebSocketListenerOptions } from "../src/core/transport/websocket-listener.js";

it("delivers every section in a single invalidation burst to the production state client", async () => {
  const listenerToken = randomUUID();
  const subscribers = new Set<(event: CoreStateInvalidation) => void>();
  const listener = new PromiWebSocketListener({
    token: listenerToken,
    appState: {
      snapshotSection: () => { throw new Error("No HTTP state request expected"); },
      revisionSnapshot: () => ({ bootstrap: 1, chats: 1, settings: 1, models: 1, activity: 1, automations: 1 }),
      subscribe: (subscriber) => {
        subscribers.add(subscriber);
        return () => { subscribers.delete(subscriber); };
      },
    },
    interactions: { respond: () => { throw new Error("No interaction expected"); } },
    // This test exercises the listener and client transport, without service HTTP calls.
    service: {} as WebSocketListenerOptions["service"],
  });
  const burst: CoreStateInvalidation[] = [
    { section: "bootstrap", revision: 2 },
    { section: "chats", revision: 2 },
    { section: "automations", revision: 2 },
  ];
  const received: CoreStateInvalidation[] = [];
  let unsubscribe: (() => void) | undefined;
  try {
    await listener.start();
    const webSocketUrl = listener.address;
    if (!webSocketUrl) throw new Error("Listener is not ready");
    let synced = false;
    unsubscribe = subscribeCoreState(
      { webSocketUrl, httpOrigin: listener.httpOrigin(), serverId: randomUUID(), token: listenerToken },
      {
        onInvalidate: (event) => received.push(event),
        onSync: () => {
          if (synced) return;
          synced = true;
          for (const event of burst) {
            for (const subscriber of subscribers) subscriber(event);
          }
        },
      },
    );
    await vi.waitFor(() => expect(received).toEqual(burst));
  } finally {
    unsubscribe?.();
    await listener.close();
  }
});
