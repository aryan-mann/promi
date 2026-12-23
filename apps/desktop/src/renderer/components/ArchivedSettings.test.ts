// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { bootstrapStateOptions, chatStateOptions } from "../app-state-query.js";
import { ArchivedSettings } from "./ArchivedSettings.js";

const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => connection,
}));

it("shows six chats per page, clamps after removal, and resets both pages when filtering by name", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const chatKey = [...chatStateOptions(connection).queryKey];
  const projectKey = [...bootstrapStateOptions(connection).queryKey];
  const chats = Array.from({ length: 13 }, (_, i) => ({ id: `chat-${i}`, archived: true,
    title: `${i < 9 ? "Trip" : "Notes"} ${i + 1}`, lastMessageAt: 0 }));
  const projects = Array.from({ length: 21 }, (_, i) => ({ id: `project-${i}`, archived: true,
    name: `${i === 0 ? "Trip" : "Personal"} project ${i + 1}` }));
  client.setQueryData(chatKey, { state: { chats } });
  client.setQueryData(projectKey, { state: { projects } });
  const chatRows = () => container.querySelectorAll('[data-semantic-id="archived-chats-settings"] li');
  const projectRows = () => container.querySelectorAll('.archived-projects li');
  const click = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click());
  const search = async (value: string) => {
    const field = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(ArchivedSettings, { onRestore: vi.fn(), onDelete: vi.fn() }))));
    expect(chatRows()).toHaveLength(6);
    expect(projectRows()).toHaveLength(20);
    await click("Next page of archived chats");
    await click("Next page of archived chats");
    await click("Next page of archived projects");
    expect(chatRows()).toHaveLength(1);
    expect(projectRows()).toHaveLength(1);
    await act(async () => {
      client.setQueryData(chatKey, { state: { chats: chats.slice(0, -1) } });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(chatRows()).toHaveLength(6);
    expect(chatRows()[0]?.textContent).toContain("Trip 7");
    await search("  tRiP  ");
    expect(chatRows()).toHaveLength(6);
    expect(chatRows()[0]?.textContent).toContain("Trip 1");
    expect(projectRows()).toHaveLength(1);
    expect(projectRows()[0]?.textContent).toContain("Trip project 1");
    await click("Next page of archived chats");
    expect(chatRows()).toHaveLength(3);
    await search("nothing matches this");
    expect(container.textContent).toContain("No matching archived chats");
    expect(container.textContent).toContain("No matching archived projects");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
