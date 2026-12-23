// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { settingsStateOptions } from "../app-state-query.js";
import { tailscaleSharingOptions } from "../tailscale-sharing.js";
import { TailscaleSharingSettings } from "./TailscaleSharingSettings.js";
import { WorkspaceSettings } from "./WorkspaceSettings.js";

const add = vi.hoisted(() => vi.fn(async () => ({})));
const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
vi.mock("@promi/client", async original => ({ ...await original<typeof import("@promi/client")>(), addTrustedDirectory: add }));
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => connection, invalidateCoreState: async () => {},
}));
vi.mock("./FolderPicker.js", () => ({
  FolderPickerButton: ({ children, onChoose }: { children: ReactNode; onChoose(path: string): void }) =>
    createElement("button", { onClick: () => onChoose("/Users/fixture/new folder") }, children),
}));
vi.mock("./SettingsSection.js", async original => ({ ...await original<typeof import("./SettingsSection.js")>(),
  SettingsIconButton: ({ label }: { label: string }) => createElement("button", { "aria-label": label }),
}));

let client: QueryClient;
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  add.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});
async function mount(child: ReactNode) {
  await act(async () => root.render(createElement(QueryClientProvider, { client }, child)));
}

it("does not render the Remote access control when the launch mode does not support it", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  const key = tailscaleSharingOptions().queryKey;
  client.setQueryData(key, { supported: false, revision: "unsupported", enabled: false, allowedLogin: "", origin: null, state: "off", message: null });
  await mount(createElement(TailscaleSharingSettings));
  expect(container.textContent).toBe("");
});

it("lists only additional folders and sends new selections as read-only", async () => {
  // This fixture seeds only the filesystem slice observed by WorkspaceSettings.
  client.setQueryData([...settingsStateOptions(connection).queryKey], { section: "settings", state: { filesystem: {
    workspaceDirectory: "/Users/fixture/workspace",
    trustedDirectories: [{ path: "/Users/fixture/photos", access: "read-write" }],
  } } });
  await mount(createElement(WorkspaceSettings));
  expect(container.querySelectorAll("li")).toHaveLength(1);
  expect(container.textContent).toContain("~/photos");
  expect(container.textContent).not.toContain("workspace");
  const addFolder = container.querySelector<HTMLButtonElement>(".settings-section-head button");
  expect(addFolder?.textContent).toBe("Add folder");
  await act(async () => addFolder?.click());
  expect(add).toHaveBeenCalledExactlyOnceWith(connection, "/Users/fixture/new folder", "read");
});
