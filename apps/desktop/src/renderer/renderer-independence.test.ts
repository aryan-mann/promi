// @vitest-environment happy-dom
import { ChatClient, ChatSession } from "@promi/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterContextProvider, RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createAppRouter } from "./app-router.js";
import { coreConnectionKey, coreStateKey, useCoreAppState } from "./app-state-query.js";
import { useChatRuntime } from "./app-shell/use-chat-runtime.js";
import { copyText } from "./clipboard.js";
import { AppSettings } from "./components/AppSettings.js";
import { SettingsRouteContent } from "./route-pages.js";
import { userInfoQueryOptions } from "./user-info-query.js";

vi.mock("./App.js", async () => ({ App: (await import("@tanstack/react-router")).Outlet }));
const layout = vi.hoisted(() => ({ mobile: false }));
vi.mock("./use-mobile-layout.js", () => ({ useMobileLayout: () => layout.mobile }));
const fetchSection = vi.hoisted(() => vi.fn());
vi.mock("@promi/client", async original => ({
  ...await original<typeof import("@promi/client")>(),
  createWebSocketTransportFactory: () => () => Promise.reject(new Error("Unexpected transport request")),
  subscribeCoreState: () => () => {},
  fetchCoreStateSection: fetchSection,
}));

const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  layout.mobile = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(coreConnectionKey, connection);
  client.setQueryData(coreStateKey(connection, "settings"), { section: "settings", revision: 1, state: {
    filesystem: { workspaceDirectory: "/workspace" }, config: { value: { timezone: "UTC" }, revisions: { "core.personalization": 1 } },
  } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchSection.mockReset();
});
async function render(child: ReactNode) {
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(MotionConfig, { isStatic: true }, child))));
}

it("requests a new chat and exposes pending interactions before other catalogues load", async () => {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
  vi.spyOn(ChatClient.prototype, "connect").mockResolvedValue(undefined);
  const create = vi.spyOn(ChatSession, "create").mockRejectedValue(new Error("Could not create"));
  const setNotice = vi.fn();
  fetchSection.mockImplementation((_connection, section) => section === "models"
    ? Promise.reject(new Error("Catalogue unavailable"))
    : new Promise(() => {}));
  const activity = { interactions: [{ sessionId: "chat" }] };
  client.setQueryData(coreStateKey(connection, "activity"), { section: "activity", revision: 1, state: activity });
  let current: ReturnType<typeof useCoreAppState> | undefined;
  function Probe() {
    current = useCoreAppState();
    const { createChat } = useChatRuntime({
      connection: current.connection, workspaceDirectory: current.workspaceDirectory, refreshRequired: current.refreshRequired,
      routeIsLoading: false, appPage: "chat", navigateToChat: async () => {}, setNotice,
    });
    return createElement("button", { onClick: () => void createChat() }, "New chat");
  }
  const show = () => render(createElement(RouterContextProvider, { router, children: createElement(Probe) }));
  await show();
  await act(async () => container.querySelector("button")?.click());
  expect(create).toHaveBeenCalledWith(expect.any(ChatClient), { cwd: "/workspace" });
  expect(setNotice).toHaveBeenCalledWith("Could not create");
  const modelsKey = coreStateKey(connection, "models");
  expect(client.getQueryState(modelsKey)?.status).toBe("error");
  expect(current).toMatchObject({ activity, workspaceDirectory: "/workspace", modelProviders: undefined, bootstrapChatsReady: false, error: undefined });
  expect(fetchSection.mock.calls.map(([, section]) => section)).not.toContain("automations");
  client.setQueryData(modelsKey, { section: "models", revision: 1, state: { modelProviders: [] } });
  await show();
  expect(current).toMatchObject({ modelProviders: [] });
});

it.each(["/settings", "/settings?section=general&view=general"])("keeps a single guarded draft across breakpoints at %s", async href => {
  client.setQueryData(userInfoQueryOptions(connection, 1).queryKey, { revision: "notes", content: "Notes" });
  const history = createMemoryHistory({ initialEntries: [href] });
  const router = createAppRouter(history);
  await router.load();
  const show = () => render(createElement(SettingsRouteContent, {
    value: createElement(AppSettings, { theme: "light", onThemeChange: vi.fn(), onReloaded: vi.fn(), onDelete: vi.fn(), onRestore: vi.fn() }),
  }, createElement(RouterProvider, { router })));
  await show();
  const field = container.querySelector<HTMLSelectElement>("#user-timezone");
  if (!field) throw new Error("Missing profile editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(field, "Europe/London");
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  for (const mobile of [true, false, true]) {
    layout.mobile = mobile;
    await show();
    expect(container.querySelectorAll("#user-timezone")).toHaveLength(1);
    expect(container.querySelector("#user-timezone")).toBe(field);
    expect(field.value).toBe("Europe/London");
    expect(container.textContent).toContain("Unsaved");
    expect(Boolean(container.querySelector(".settings-workspace-path"))).toBe(mobile);
  }
  expect(history.length).toBe(1);
  await act(async () => container.querySelector<HTMLAnchorElement>(".settings-workspace-path a")?.click());
  expect(document.body.textContent).toContain("Discard unsaved changes?");
});

it("guards mobile automation Back and Close and keeps the form while editing", async () => {
  layout.mobile = true;
  client.setQueryData(coreStateKey(connection, "automations"), { section: "automations", revision: 1, state: { automations: [], runs: [] } });
  client.setQueryData(coreStateKey(connection, "models"), { section: "models", revision: 1, state: { modelProviders: [] } });
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/automations"] }));
  await router.load();
  await render(createElement(RouterProvider, { router }));
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent.trim()) === label);
    if (!button) throw new Error(`Missing button: ${label}`);
    await act(async () => button.click());
  };
  await click("New automation");
  const field = container.querySelector<HTMLInputElement>(".automation-name-field input");
  if (!field) throw new Error("Missing automation name");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Morning briefing");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const exit of ["All automations", "Cancel", "Close Automations"]) {
    await click(exit);
    await click("Keep editing");
    expect(container.querySelector(".automation-name-field input")).toBe(field);
    expect(field.value).toBe("Morning briefing");
  }
  await click("Close Automations");
  await click("Discard changes");
  expect(router.state.location.href).toBe("/");
  expect(container.querySelector(".workspace-page-header")).toBeNull();
});

it("falls back after denied clipboard access and removes the temporary text even if copying throws", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
  const copy = vi.fn(() => {
    expect(document.querySelector("textarea")?.value).toBe("full path");
    throw new Error("Copy failed");
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  try {
    await expect(copyText("full path")).rejects.toThrow("Copy failed");
    expect(copy).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});
