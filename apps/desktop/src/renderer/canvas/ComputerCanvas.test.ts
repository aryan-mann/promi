// @vitest-environment happy-dom
// Component unit harness. The real client/core/plugin workflow is covered separately in core E2E.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComputerOpen, ComputerOpened, CoreConnection } from "@promi/protocol";
import { CanvasActionsProvider } from "./actions.js";
import { ComputerCanvas } from "./ComputerCanvas.js";

const mocks = vi.hoisted(() => ({
  providers: vi.fn(), targets: vi.fn(), sessions: vi.fn(), stop: vi.fn(), call: vi.fn(), video: vi.fn(),
  open: vi.fn<(connection: CoreConnection, chat: string, input: ComputerOpen, signal?: AbortSignal) => Promise<ComputerOpened>>(),
  connection: { httpOrigin: "http://127.0.0.1:12345", webSocketUrl: "ws://127.0.0.1:12345/pi", token: "fixture-only-bearer", serverId: "fixture-server" },
}));
vi.mock("@promi/client", () => ({ listComputerProviders: mocks.providers, listComputerTargets: mocks.targets,
  listComputerSessions: mocks.sessions, openComputer: mocks.open, callComputer: mocks.call, stopComputer: mocks.stop }));
vi.mock("../app-state-query.js", () => ({ useCoreConnection: () => mocks.connection }));
vi.mock("./computer-video.js", async (original) => ({ ...await original<typeof import("./computer-video.js")>(), connectComputerVideo: mocks.video }));
const target = { id: "screen", deviceId: "device", displayId: "display", label: "Fake screen", width: 100, height: 100, generation: "g" };
const opened: ComputerOpened = { session: { id: "11111111-1111-4111-8111-111111111111", plugin: "fixture", provider: "screen", target,
  scopes: ["view", "human-input"], expiresAt: Date.now() + 60_000 }, accessToken: "a".repeat(43) };
let root: Root, host: HTMLDivElement, query: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  mocks.providers.mockResolvedValue([{ plugin: "fixture", pluginName: "Fixture", id: "screen", label: "Fake connection", description: "Fake provider", protocolVersion: 1, capabilities: ["stream", "input"], generation: "a".repeat(64) }]);
  mocks.targets.mockResolvedValue([target]); mocks.sessions.mockResolvedValue([]); mocks.stop.mockResolvedValue(undefined);
  mocks.call.mockImplementation(async (_connection, _chat, _id, _token, command) => command.operation === "input"
    ? { operation: "input", accepted: true } : { operation: "status", session: opened.session });
  mocks.video.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  query = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(async () => { await act(async () => root.unmount()); query.clear(); host.remove(); Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT"); });
const button = (label: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
};
async function render(visible: boolean) {
  await act(async () => root.render(createElement(QueryClientProvider, { client: query },
    createElement(CanvasActionsProvider, { value: { sessionId: "chat", open: () => undefined, openPath: () => undefined, replace: () => undefined },
      children: createElement(ComputerCanvas, { config: { plugin: "fixture", provider: "screen" }, visible }) }))));
}
async function settle() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); }
async function chooseScreen() {
  await vi.waitFor(async () => { await settle(); expect(button("Find screens")).toBeDefined(); });
  await act(async () => button("Find screens").click());
  await vi.waitFor(async () => { await settle(); expect(host.querySelector("select")?.options.length).toBe(2); });
  await act(async () => {
    const select = host.querySelector("select");
    if (!select) throw new Error("No screen selector");
    select.value = "screen"; select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("cancels an unfinished connection on hide and stops a late successful result instead of streaming it", async () => {
  let finish: ((value: ComputerOpened) => void) | undefined;
  mocks.open.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await render(true); await chooseScreen();
  await act(async () => button("Connect").click());
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
  const signal = mocks.open.mock.calls[0]?.[3];
  await render(false);
  expect(signal?.aborted).toBe(true);
  await act(async () => finish?.({ ...opened, session: { ...opened.session, scopes: ["view"] } }));
  await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalled());
  expect(mocks.video).not.toHaveBeenCalled();
});

it("releases a captured remote button at its last valid position when the pointer ends outside the image", async () => {
  mocks.open.mockResolvedValue(opened);
  await render(true); await chooseScreen();
  await act(async () => {
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!checkbox) throw new Error("No optional control choice");
    checkbox.click();
  });
  await act(async () => button("Connect").click());
  await vi.waitFor(() => expect(mocks.video).toHaveBeenCalledTimes(1));
  const video = host.querySelector("video");
  if (!video) throw new Error("No fake viewer");
  Object.defineProperty(video, "getBoundingClientRect", { value: () => new DOMRect(0, 0, 100, 100) });
  Object.defineProperty(video, "setPointerCapture", { value: () => undefined });
  await act(async () => {
    video.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 30 }));
    video.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 150, clientY: 150 }));
  });
  await vi.waitFor(() => expect(mocks.call.mock.calls.filter((call) => call[4].operation === "input")).toHaveLength(2));
  const inputs = mocks.call.mock.calls.filter((call) => call[4].operation === "input").map((call) => call[4].input);
  expect(inputs).toEqual([{ kind: "pointer", action: "down", button: "left", x: 20, y: 30 }, { kind: "pointer", action: "up", button: "left", x: 20, y: 30 }]);
});
