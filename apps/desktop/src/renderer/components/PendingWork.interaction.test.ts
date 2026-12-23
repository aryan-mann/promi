// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PendingWorkItem } from "@promi/protocol";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingWork } from "./PendingWork.js";

const api = vi.hoisted(() => ({ remove: vi.fn(), reorder: vi.fn(), send: vi.fn() }));
vi.mock("@promi/client", async (original) => ({
  ...await original<typeof import("@promi/client")>(),
  removeQueuedMessage: api.remove, reorderPendingWork: api.reorder, sendQueuedMessages: api.send,
}));
vi.mock("../app-state-query.js", () => ({ useCoreConnection: () => connection }));
const connection = { httpOrigin: "http://localhost", webSocketUrl: "ws://localhost/pi", serverId: "test", token: "test" };
const message: PendingWorkItem = {
  kind: "message", id: "message", text: "First line\nSecond line " + "long text ".repeat(50),
  imageCount: 2, status: "queued", canEdit: true,
};
const command: PendingWorkItem = { kind: "command", id: "command", text: "/compact", imageCount: 0, status: "waiting" };
let root: Root;
let container: HTMLDivElement;
let queries: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  api.remove.mockResolvedValue(undefined);
  api.reorder.mockResolvedValue(undefined);
  api.send.mockResolvedValue(undefined);
  queries = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queries.clear();
  container.remove();
  vi.unstubAllGlobals();
});
async function render(items: readonly PendingWorkItem[]) {
  await act(async () => root.render(createElement(QueryClientProvider, { client: queries },
    createElement(PendingWork, { sessionId: "chat", items, interrupting: true }))));
}
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find((node) =>
    node.getAttribute("aria-label") === label || node.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => { button.click(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

describe("pending-work touch actions", () => {
  it("opens the full message for editing and retains it if delivery wins the race", async () => {
    await render([message]);
    await click("Queued message options");
    expect(document.querySelector("[data-semantic-id='pending-work-options']")?.textContent).toContain(message.text);
    await click("Edit message");
    expect(document.querySelector("textarea")?.value).toBe(message.text);
    await render([]);
    expect(document.querySelector("textarea")?.value).toBe(message.text);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("no longer pending");
    expect(api.send).not.toHaveBeenCalled();
  });

  it("reorders mixed work from the modal without sending or removing it", async () => {
    await render([message, command]);
    await click("Queued message options");
    await click("Move later");
    expect(api.reorder).toHaveBeenCalledWith(connection, "chat", ["command", "message"]);
    expect(api.send).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("withdraws modal mutations when work starts or leaves the queue", async () => {
    await render([command]);
    await click("Pending command options");
    expect(document.querySelector("[aria-label='Send message now']")).toBeNull();
    await render([{ ...command, status: "running" }]);
    expect(document.querySelector("[data-semantic-id='pending-work-options']")?.textContent).toContain("has started");
    expect([...document.querySelectorAll("button")].some((node) => node.textContent === "Remove")).toBe(false);
    await render([]);
    expect(document.querySelector("[data-semantic-id='pending-work-options']")?.textContent).toContain("no longer pending");
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("removes only the selected item and keeps Send now as a separate explicit action", async () => {
    await render([message, command]);
    await click("Pending command options");
    await click("Remove");
    expect(api.remove).toHaveBeenCalledWith(connection, "chat", "command");
    expect(api.send).not.toHaveBeenCalled();
    await click("Send message now");
    expect(api.send).toHaveBeenCalledWith(connection, "chat", ["message"]);
  });
});
