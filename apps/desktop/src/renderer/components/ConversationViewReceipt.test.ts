// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { coreStateKey } from "../app-state-query.js";
import { ConversationViewReceipt } from "./ConversationViewReceipt.js";

const mark = vi.hoisted(() => vi.fn());
vi.mock("@promi/client", async (original) => ({
  ...await original<typeof import("@promi/client")>(), markSessionViewed: mark,
}));
vi.mock("../app-state-query.js", async (original) => ({
  ...await original<typeof import("../app-state-query.js")>(), useCoreConnection: () => connection,
}));
vi.mock("../use-mobile-layout.js", () => ({ useMobileLayout: () => false }));
vi.mock("./WorkspaceNavigation.js", () => ({ useOptionalWorkspaceNavigation: () => ({ surface: "conversation" }) }));

const connection = { httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", serverId: "test", token: "test" };

it("refreshes the acknowledged read immediately without changing the count while hidden or before acknowledgment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const onError = vi.fn();
  let acknowledge!: () => void;
  mark.mockImplementation(() => new Promise<void>((resolve) => { acknowledge = resolve; }));
  const client = new QueryClient();
  const key = coreStateKey(connection, "chats");
  client.setQueryData(key, { unread: 1 });
  const fetch = vi.fn(async () => ({ unread: 0 }));
  const observer = new QueryObserver(client, { queryKey: key, queryFn: fetch, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(ConversationViewReceipt, { chatId: "chat", enabled: true, onError }))));
    expect(mark).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mark).toHaveBeenCalledExactlyOnceWith(connection, "chat");
    expect(fetch).not.toHaveBeenCalled();
    expect(client.getQueryData(key)).toEqual({ unread: 1 });
    await act(async () => acknowledge());
    expect(fetch).toHaveBeenCalledOnce();
    expect(client.getQueryData(key)).toEqual({ unread: 0 });
    expect(onError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    visibility.mockRestore();
    unsubscribe();
    client.clear();
    vi.unstubAllGlobals();
  }
});
