// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { coreConnectionKey, coreStateKey } from "../app-state-query.js";
import { ChatVisibilityAction } from "./ChatVisibilityAction.js";
import { ComposerChatChip } from "./ComposerChatChip.js";

const update = vi.hoisted(() => vi.fn(async () => {}));
const fetchSection = vi.hoisted(() => vi.fn());
vi.mock("@promi/client", async original => ({
  ...await original<typeof import("@promi/client")>(), updateChat: update, fetchCoreStateSection: fetchSection,
}));

it("opens Options without promoting a worker, then sends only the explicit visibility choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const connection = { serverId: "fixture", httpOrigin: "http://fixture.invalid", webSocketUrl: "ws://fixture.invalid/pi", token: "fixture" };
  const worker = { id: "worker", kind: "chat", pinned: true, visibility: "background", visibilitySetBy: "model" };
  client.setQueryData(coreConnectionKey, connection);
  client.setQueryData(coreStateKey(connection, "bootstrap"), { section: "bootstrap", state: { projects: [{ coordinatorChatId: "coord" }] } });
  client.setQueryData(coreStateKey(connection, "chats"), { section: "chats", state: { chats: [worker] } });
  fetchSection.mockResolvedValue({ section: "chats", state: { chats: [{ ...worker, visibility: "foreground" }] } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(MotionConfig, { isStatic: true },
        createElement(ComposerChatChip, { modelLabel: "Model", modelPicker: null, costHistory: [], touch: true },
          createElement(ChatVisibilityAction, { chatId: worker.id, surface: "options" }))))));
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="composer-chat-chip"]');
    if (!trigger) throw new Error("Options missing");
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const action = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => item.textContent === "Bring to foreground");
    expect(action).toBeDefined();
    expect(update).not.toHaveBeenCalled();
    expect(fetchSection).not.toHaveBeenCalled();
    await act(async () => action?.click());
    expect(update).toHaveBeenCalledExactlyOnceWith(connection, worker.id, { visibility: "foreground" });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
