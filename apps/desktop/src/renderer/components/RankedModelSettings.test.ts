// @vitest-environment happy-dom
import type { ModelSelectorPair } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { modelStateOptions, settingsStateOptions } from "../app-state-query.js";
import { RankedModelSettings } from "./RankedModelSettings.js";

const update = vi.hoisted(() => vi.fn(async () => ({})));
const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
vi.mock("@promi/client", async original => ({ ...await original<typeof import("@promi/client")>(), updateConfig: update }));
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => connection, invalidateCoreState: async () => {},
}));
vi.mock("./SettingsSection.js", async original => ({ ...await original<typeof import("./SettingsSection.js")>(),
  SettingsIconButton: () => null,
  SettingsRow: ({ description }: { description: ReactNode }) => createElement("p", null, description),
}));

const pairs: ModelSelectorPair[] = [{ model: "test/strong", thinking: "high" }, { model: "test/light", thinking: "off" }];
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  update.mockClear();
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  cleanup.push(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); });
  const publish = (revision: number, order = pairs) => client.setQueryData([...settingsStateOptions(connection).queryKey],
    { section: "settings", revision, state: { config: { value: { modelSelector: { enabled: true, pairs: order } }, revisions: { "core.model_selector": revision } } } });
  publish(5);
  client.setQueryData(modelStateOptions(connection).queryKey, { section: "models", revision: 1, state: { modelProviders: [] } });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(RankedModelSettings))));
  const rows = [...container.querySelectorAll("li")];
  const grip = rows[0]!.querySelector<HTMLElement>(".ranked-model-drag")!;
  const capture = vi.spyOn(grip, "setPointerCapture").mockImplementation(() => {});
  const hit = vi.spyOn(document, "elementFromPoint").mockImplementation((_x, y) => y < 0 ? null : rows[y < 44 ? 0 : 1] ?? null);
  rows.forEach((row, rank) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, rank * 44, 500, 44)));
  const pointer = (type: string, clientY: number, pointerType = "touch") => grip.dispatchEvent(new PointerEvent(type,
    { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerId: 7, clientX: 12, clientY, pointerType }));
  return { container, rows, capture, hit, pointer, publish };
}

it("previews the insertion and saves the ranked order once a touch drag drops", async () => {
  const { container, rows, capture, pointer } = await mount();
  expect(container.textContent).toContain("Order your models from strongest to weakest.");
  await act(async () => { pointer("pointerdown", 22); pointer("pointermove", 77); });
  expect(capture).toHaveBeenCalledWith(7);
  expect(rows[1]?.dataset.drop).toBe("after");
  expect(update).not.toHaveBeenCalled();
  await act(async () => { pointer("pointerup", 77); });
  expect(update).toHaveBeenCalledExactlyOnceWith(connection, { modelSelector: { pairs: [...pairs].reverse(), expectedRevision: 5 } });
  expect(rows[1]?.dataset.drop).toBeUndefined();
});

it("does not save cancelled, out-of-list, or stale drops", async () => {
  const { container, rows, pointer, publish } = await mount();
  await act(async () => { pointer("pointerdown", 22); pointer("pointermove", 77); pointer("pointercancel", 77); });
  expect(rows[0]?.dataset.dragSource).toBeUndefined();
  await act(async () => { pointer("pointerdown", 22, "mouse"); pointer("pointerup", -10, "mouse"); });
  await act(async () => { pointer("pointerdown", 22); publish(6); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await act(async () => { pointer("pointerup", 77); });
  expect(container.textContent).toContain("The list changed during this drag");
  expect(update).not.toHaveBeenCalled();
});
