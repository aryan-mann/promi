// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsStateOptions } from "../app-state-query.js";
import { AskPromiProvider, WorkspacePromiRail } from "./AskPromiPanel.js";
import { SettingsDraftProvider } from "./SettingsDraftGuard.js";
import { SettingsNavigationProvider } from "./SettingsNavigation.js";
import { UserPreferencesSettings } from "./UserPreferencesSettings.js";

const fetchNotes = vi.hoisted(() => vi.fn());
const connection = { serverId: "fixture", httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", token: "fixture" };
vi.mock("@promi/client", async original => ({ ...await original<typeof import("@promi/client")>(), fetchUserInfo: fetchNotes }));
vi.mock("../app-state-query.js", async original => ({ ...await original<typeof import("../app-state-query.js")>(), useCoreConnection: () => connection }));
vi.mock("./SettingsSection.js", async original => ({ ...await original<typeof import("./SettingsSection.js")>(),
  SettingsIconButton: ({ label, onClick }: { label: string; onClick?(): void }) => createElement("button", { onClick }, label),
  SettingsRow: ({ status, control }: { status: ReactNode; control: ReactNode }) => createElement("div", null, status, control),
}));

let client: QueryClient;
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  fetchNotes.mockReset();
});
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
async function mount(child: ReactNode) {
  await act(async () => root.render(createElement(QueryClientProvider, { client }, child)));
}

it("exposes a labeled, reversible collaboration control without sending a message", async () => {
  function Fixture() {
    const [open, setOpen] = useState(false);
    // Promi opens inside the rail, and its conversation can link into Settings, as in the app shell.
    return createElement(SettingsNavigationProvider, { settingsOpen: true, openSettings: () => {},
      children: createElement(AskPromiProvider, { children: createElement(WorkspacePromiRail, { children: null }), open, pageIsMainChat: false,
        mainChatId: "main", connection: undefined, appState: undefined, models: [], modelReady: false,
        onOpen: () => setOpen(true), onClose: () => setOpen(false), onExpand: vi.fn(), onRespond: async () => {} }) });
  }
  await mount(createElement(MotionConfig, { isStatic: true }, createElement(Fixture)));
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Promi"]')!;
  expect(button.textContent).toBe("");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("false");
});

it("refreshes open notes as their core revision changes and leaves a conflicting draft intact", async () => {
  const key = [...settingsStateOptions(connection).queryKey];
  const publish = (revision: number) => client.setQueryData(key, { section: "settings", revision, state: { config: { revisions: { "core.personalization": revision } } } });
  fetchNotes.mockResolvedValueOnce({ revision: "one", content: "Original notes" })
    .mockResolvedValueOnce({ revision: "two", content: "Saved from chat" })
    .mockResolvedValueOnce({ revision: "three", content: "Another change from chat" });
  publish(1);
  await mount(createElement(SettingsDraftProvider, { children: createElement(UserPreferencesSettings) }));
  await act(flush);
  expect(container.textContent).toContain("Original notes");
  await act(async () => { publish(2); await flush(); });
  await act(flush);
  expect(container.textContent).toContain("Saved from chat");
  await act(async () => container.querySelector("button")?.click());
  const editor = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "Keep my draft");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { publish(3); await flush(); });
  await act(flush);
  expect(editor.value).toBe("Keep my draft");
  expect(container.textContent).toContain("Personalization changed while you were editing");
  expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
});
