import type { SubscriptionCardState } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { coreConnectionKey } from "../app-state-query.js";
import { subscriptionsKey } from "../subscriptions-query.js";
import { SubscriptionChip } from "./SubscriptionChip.js";

function render(watches: Pick<SubscriptionCardState, "status" | "expiresAt">[]) {
  const client = new QueryClient();
  const connection = { serverId: "fixture", httpOrigin: "http://localhost", webSocketUrl: "ws://localhost/pi", token: "fixture" };
  client.setQueryData(coreConnectionKey, connection);
  client.setQueryData([...subscriptionsKey(connection), "chat"], watches.map((watch, i) => ({
    ...watch, id: String(i), name: "Five-minute live wake test", source: "discord.message", params: {}, revision: 1,
    filtered: false, pending: 0, mode: "live", retryAt: null,
  } satisfies SubscriptionCardState)));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(SubscriptionChip, { sessionId: "chat", readOnly: false })));
}

it("leaves no composer UI for empty, expired or locally elapsed watches", () => {
  expect(render([])).toBe("");
  expect(render([{ status: "expired", expiresAt: null }, { status: "paused", expiresAt: 1 }])).toBe("");
});

it("keeps names and actions behind one compact trigger, excluding expired watches", () => {
  const html = render([{ status: "listening", expiresAt: null }, { status: "paused", expiresAt: null }, { status: "expired", expiresAt: 1 }]);
  expect(html.match(/data-semantic-id="subscription-chip"/gu)).toHaveLength(1);
  expect(html).toContain("2 watches for this chat");
  expect(html).not.toContain("Five-minute live wake test");
  expect(html).not.toContain("subscription-card");
});
