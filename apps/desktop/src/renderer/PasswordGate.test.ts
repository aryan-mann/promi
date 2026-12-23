// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { coreFetch, PasswordRequiredError } from "@promi/client";
import { PasswordGate } from "./PasswordGate.js";
import { coreConnectionKey } from "./app-state-query.js";
import { registerRefreshDraftSaver } from "./refresh-drafts.js";

const connection = { httpOrigin: "http://localhost", webSocketUrl: "ws://localhost/pi", token: "scratch", serverId: "scratch" };
const api = vi.hoisted(() => ({ coreConnection: vi.fn() }));
vi.mock("./api.js", async original => ({ ...await original<typeof import("./api.js")>(), api: () => api }));
vi.mock("./pwa-identity.js", () => ({ loginAppearanceOptions: () => ({ queryKey: ["login-appearance"], queryFn: async () => ({ loginBackgroundUrl: null }) }) }));
let root: Root | undefined;
let element: HTMLDivElement | undefined;
let queries: QueryClient | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  queries?.clear();
  element?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Isolated renderer policy: expiry locks an already mounted workspace. HTTP and
// socket enforcement have separate real-host transport tests.
it("flushes drafts and requires a fresh sign-in after a host 401 without replaying the failed request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.coreConnection.mockResolvedValue(connection);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queries = client;
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root?.render(createElement(QueryClientProvider, { client },
    createElement(PasswordGate, { children: createElement("div", { id: "workspace" }, "Workspace") }))));
  expect(element.querySelector("#workspace")).not.toBeNull();
  const flush = vi.fn();
  const unregister = registerRefreshDraftSaver(flush);
  const request = vi.fn(async () => Response.json({ error: "password_required" }, { status: 401 }));
  vi.stubGlobal("fetch", request);
  try {
    await act(async () => {
      await expect(coreFetch("http://localhost/app/config", { method: "PATCH" })).rejects.toBeInstanceOf(PasswordRequiredError);
    });
    expect(flush).toHaveBeenCalledOnce();
    expect(element.querySelector("#workspace")).toBeNull();
    expect(queries.getQueryData(coreConnectionKey)).toBeUndefined();
    const form = element.querySelector("form");
    const password = element.querySelector<HTMLInputElement>("input[type=password]");
    if (!form || !password) throw new Error("Missing sign-in form");
    password.value = "scratch-password";
    vi.useFakeTimers();
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(api.coreConnection).toHaveBeenLastCalledWith("scratch-password");
    expect(element.querySelector("#workspace")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(element.querySelector("#workspace")).not.toBeNull();
    expect(request).toHaveBeenCalledOnce();
  } finally { unregister(); }
});
