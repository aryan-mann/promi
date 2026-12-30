// @vitest-environment happy-dom
// @vitest-environment-options {"url":"http://localhost:1337","settings":{"enableIframePageLoading":true,"navigation":{"disableChildFrameNavigation":true}}}
import { act, createElement, StrictMode } from "react";
import { MotionConfig } from "motion/react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasPresentation, CanvasTextFileContent, PluginContribution, PluginPageOpened, PluginPagePermission } from "@promi/protocol";
import { AskPromiProvider } from "../components/AskPromiPanel.js";
import { SettingsNavigationProvider } from "../components/SettingsNavigation.js";
import { withPickBridge } from "../picking/html-bridge.js";
import { useCanvas } from "./actions.js";
import { CanvasWorkspace } from "./CanvasWorkspace.js";
import { requestCanvasTab } from "./pending-canvas-requests.js";

const layout = vi.hoisted(() => ({ mobile: false, surface: "canvas", connected: true }));
const api = vi.hoisted(() => ({
  resolveFile: vi.fn(), readFile: vi.fn(), preview: vi.fn(), markOpened: vi.fn(), writeFile: vi.fn(),
  open: vi.fn(), close: vi.fn(), permission: vi.fn(), contributions: vi.fn(), panel: vi.fn(), tools: vi.fn(), computers: vi.fn(),
}));
vi.mock("@promi/client", async (original) => ({
  ...await original<typeof import("@promi/client")>(),
  resolveSessionFile: api.resolveFile, readSessionFile: api.readFile, createHtmlPreview: api.preview, markCanvasPresentationOpened: api.markOpened, writeSessionFile: api.writeFile,
  openPluginPage: api.open, closePluginPage: api.close, readPluginPagePermission: api.permission,
  listPluginContributions: api.contributions, resolvePluginPanelFile: api.panel, callPluginPageTools: api.tools, listComputerProviders: api.computers,
}));
vi.mock("../app-state-query.js", async original => ({
  ...await original<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => layout.connected ? connection : undefined,
  settingsStateOptions: () => ({ queryKey: ["test-settings"], queryFn: async () => ({ revision: 1, state: {} }) }),
}));
vi.mock("../components/WorkspaceNavigation.js", () => ({
  useWorkspaceNavigation: () => ({ surface: layout.surface, selectSurface: () => {},
    canvasOpen: layout.surface === "canvas", setCanvasOpen: () => {} }),
  useOptionalWorkspaceNavigation: () => undefined,
}));
vi.mock("../use-mobile-layout.js", () => ({ useMobileLayout: () => layout.mobile, isMobileLayoutViewport: () => layout.mobile }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(), useNavigate: () => navigate,
}));
// Unrelated built-in contents are outside this focused page-lifetime unit.
vi.mock("../components/ExtensionUi.js", () => ({ ExtensionUiPanels: () => null }));
vi.mock("./TodoCanvas.js", () => ({ TodoCanvas: () => null }));
vi.mock("./FileTreeCanvas.js", () => ({ FileTreeCanvas: () => null }));

const navigate = async () => {};
const connection = { httpOrigin: "http://localhost:1337", webSocketUrl: "ws://localhost:1337/pi", serverId: "test", token: "test" };
const contribution: PluginContribution = { kind: "threadPanel", plugin: "test-panel", id: "form", title: "Test form", generation: "a".repeat(16), file: "form.json", tools: [] };
const permission: PluginPagePermission = {
  plugin: contribution.plugin, id: contribution.id, title: contribution.title, source: "/tmp/plugin",
  fingerprint: "a".repeat(64), remembered: true, revocation: 0,
  permissions: { capabilities: ["scripts", "tools.call"], tools: ["test_tool"], reason: "Test form work" },
};
const page: PluginPageOpened = {
  path: `/app/sessions/chat/plugin-pages/${"a".repeat(43)}`, accessToken: "b".repeat(43),
  fingerprint: permission.fingerprint, revocation: 0, capabilities: permission.permissions.capabilities,
};
let root: Root;
let container: HTMLDivElement;
let queries: QueryClient;
let chat = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  layout.mobile = false;
  layout.connected = true;
  layout.surface = "canvas";
  localStorage.clear();
  localStorage.setItem("promi-canvas-collapsed", "false");
  vi.clearAllMocks();
  api.markOpened.mockResolvedValue({ opened: true });
  api.preview.mockImplementation(async (_connection, _chat, html: string) => `data:text/html,${encodeURIComponent(html)}`);
  api.open.mockResolvedValue(page);
  api.close.mockResolvedValue(undefined);
  api.permission.mockResolvedValue(permission);
  api.contributions.mockResolvedValue([contribution]);
  api.computers.mockResolvedValue([]);
  api.panel.mockResolvedValue({ path: "/tmp/form.json", exists: false });
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await settle();
  queries.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); }
async function render(sessionId: string, placement: "side" | "overlay" = "side", presentations?: CanvasPresentation[]) {
  await act(async () => root.render(createElement(StrictMode, null,
    createElement(MotionConfig, { isStatic: true },
      createElement(QueryClientProvider, { client: queries },
        createElement(CanvasWorkspace, { sessionId, placement, presentations, children: createElement("p", null, "Conversation") }))))));
}
async function openPanel(sessionId: string) {
  await act(async () => requestCanvasTab(sessionId, { kind: "plugin_panel", config: { plugin: contribution.plugin, id: contribution.id, title: contribution.title } }));
  await vi.waitFor(async () => { await settle(); expect(container.querySelector("iframe"), container.textContent ?? "Missing canvas page").not.toBeNull(); });
  return container.querySelector<HTMLIFrameElement>("iframe")!;
}
async function click(selector: string) {
  const button = container.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  await act(async () => button!.click());
  await settle();
}

const htmlPath = "/tmp/mockup.html";
const file = (revision: string, content: string): CanvasTextFileContent => ({
  kind: "text", name: "mockup.html", path: htmlPath, size: content.length, writable: true,
  revision: revision.repeat(64), content, editable: true, truncated: false,
});

function presentFile(sessionId: string): CanvasPresentation {
  return { id: crypto.randomUUID(), sessionId, createdAt: Date.now(), item: { kind: "file", config: { path: htmlPath } } };
}

async function waitForPreview(content: string) {
  await vi.waitFor(async () => {
    await settle();
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe(`data:text/html,${encodeURIComponent(withPickBridge(content))}`);
  });
  return container.querySelector("iframe")!;
}

it("restores the pinned Promi tab only in its own chat and keeps it out of Main Chat", async () => {
  layout.connected = false;
  async function renderPromi(sessionId: string, pageIsMainChat = false) {
    const canvas = createElement(CanvasWorkspace, { sessionId, promiAvailable: !pageIsMainChat, children: "Conversation" });
    await act(async () => root.render(createElement(MotionConfig, { isStatic: true },
      createElement(QueryClientProvider, { client: queries }, createElement(SettingsNavigationProvider, null,
        createElement(AskPromiProvider, { children: canvas, open: false, pageIsMainChat,
          mainChatId: "main-chat", connection: undefined, appState: undefined, models: [], modelReady: false,
          onOpen: () => {}, onClose: () => {}, onExpand: () => {}, onRespond: async () => {} }))))));
    await settle();
  }
  const tab = '[data-testid="canvas-tab"][aria-label="Promi"]';
  const panel = '[data-semantic-id="ask-promi-panel-conversation"]';
  localStorage.setItem("promi-canvas-tab-layout", JSON.stringify({ order: ["todo", "workspace", "promi"], closed: ["promi"] }));
  await renderPromi("first-chat");
  expect(container.querySelector(`${tab} [data-semantic-id="agent-mark"]`)).not.toBeNull();
  expect(container.querySelector(panel)).toBeNull();
  await click(tab);
  expect(container.querySelectorAll(panel)).toHaveLength(1);
  await click('[aria-label="Pin open"]');
  await renderPromi("second-chat");
  expect(container.querySelector(tab)?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(panel)).toBeNull();
  await renderPromi("main-chat", true);
  expect(container.querySelector(tab)).toBeNull();
  expect(container.querySelector(panel)).toBeNull();
  await renderPromi("first-chat");
  expect(container.querySelector(tab)?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelectorAll(panel)).toHaveLength(1);
  expect(container.querySelector('[aria-label="Close Promi"]')).toBeNull();
  await click('.peek-island-head [aria-label="Collapse Promi"]');
  expect(container.querySelector(tab)?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(panel)).toBeNull();
  await click(tab);
  expect(container.querySelectorAll(panel)).toHaveLength(1);
});

it("opens a chat link as a dismissible preview and never selects Promi after closing the last document", async () => {
  const sessionId = "link-preview";
  localStorage.setItem("promi-canvas-tab-layout", JSON.stringify({ order: ["todo", "workspace", "promi"], closed: ["todo", "workspace"] }));
  api.resolveFile.mockResolvedValue({ kind: "file", path: htmlPath });
  api.readFile.mockResolvedValue(file("a", "<p>Document</p>"));
  function Link() {
    const canvas = useCanvas();
    return createElement("button", { id: "chat-link", onClick: () => canvas.openPath(htmlPath) }, "Document");
  }
  await act(async () => root.render(createElement(MotionConfig, { isStatic: true },
    createElement(QueryClientProvider, { client: queries }, createElement(CanvasWorkspace, {
      sessionId, promiAvailable: true, children: createElement(Link),
    })))));
  await click("#chat-link");
  const rail = container.querySelector('[data-testid="canvas-rail"]')!;
  const outside = () => act(async () => {
    const chat = container.querySelector("#chat-link")!;
    chat.addEventListener("pointerdown", event => event.stopPropagation(), { once: true });
    chat.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(rail.getAttribute("data-open")).toBe("true");
  const fileTab = () => rail.querySelector('[data-testid="canvas-tab"][aria-label="mockup.html"]');
  expect(fileTab()).not.toBeNull();
  await outside();
  expect(rail.getAttribute("data-open")).toBe("false");
  expect(fileTab()).toBeNull();
  await click("#chat-link");
  await click('[aria-label="Keep open"]');
  await outside();
  expect(fileTab()).not.toBeNull();
  expect(rail.getAttribute("data-pinned")).toBe("false");
  await click("#chat-link");
  await click('[aria-label="Pin open"]');
  await outside();
  expect(rail.getAttribute("data-pinned")).toBe("true");
  expect(fileTab()).not.toBeNull();
  await click('.canvas-island-tab-close[aria-label="Close mockup.html"]');
  expect(rail.getAttribute("data-open")).toBe("false");
  expect(rail.querySelector('[data-testid="canvas-tab"][aria-label="Promi"]')?.getAttribute("aria-expanded")).toBe("false");
});

it("docks a regular Canvas only in the chat that pinned it and ignores an old global pin", async () => {
  const rail = '[data-testid="canvas-rail"]';
  localStorage.setItem("promi-canvas-pinned", "canvas");
  await render("canvas-owner");
  expect(container.querySelector(rail)?.getAttribute("data-open")).toBe("false");
  await click('[data-testid="canvas-tab"][aria-label="Workspace"]');
  await click('[aria-label="Pin open"]');
  expect(container.querySelector(rail)?.getAttribute("data-pinned")).toBe("true");
  await render("unrelated-chat");
  expect(container.querySelector(rail)?.getAttribute("data-open")).toBe("false");
  expect(container.querySelector(rail)?.getAttribute("data-pinned")).toBe("false");
  await render("canvas-owner");
  expect(container.querySelector(rail)?.getAttribute("data-pinned")).toBe("true");
  expect(container.querySelector('[role="tabpanel"][aria-label="Workspace"]')?.hasAttribute("hidden")).toBe(false);
});

it("keeps Review state when resizing and restores the dock when closing an expanded tab", async () => {
  const id = "review-panel";
  await render(id);
  await act(async () => requestCanvasTab(id, { kind: "review", config: { repoPath: "" } }));
  const rail = container.querySelector('[data-testid="canvas-rail"]')!;
  const head = '[data-semantic-id="peek-header"]';
  expect(rail.querySelectorAll('[title="Full screen"]')).toHaveLength(1);
  await click('[aria-label="Hide changed files"]');
  await click('[aria-label="Pin open"]');
  await click(head + ' [aria-label="Open panel full screen"]');
  expect(rail.getAttribute("data-fullscreen")).toBe("true");
  await click('[data-testid="canvas-rail"]');
  expect(rail.hasAttribute("data-fullscreen")).toBe(false);
  expect(rail.getAttribute("data-open")).toBe("true");
  expect(rail.querySelector('[aria-label="Show changed files"]')).not.toBeNull();
  expect(rail.getAttribute("data-pinned")).toBe("true");
  await click(head + ' [aria-label="Open panel full screen"]');
  await click(head + ' [aria-label="Close Review"]');
  expect(rail.hasAttribute("data-fullscreen")).toBe(false);
  expect(rail.getAttribute("data-pinned")).toBe("true");
  await click(head + ' [aria-label="Open panel full screen"]');
  expect(rail.getAttribute("data-fullscreen")).toBe("true");
});

describe("Canvas file freshness", () => {
  it("keeps an unchanged iframe, then replaces it when an already-open file is presented with newer contents", async () => {
    const id = `canvas-freshness-${++chat}`;
    api.readFile.mockResolvedValue(file("a", "<h1>Old mockup</h1>"));
    const first = presentFile(id);
    await render(id, "side", [first]);
    const frame = await waitForPreview("<h1>Old mockup</h1>");
    await click('[data-testid="canvas-tab"][aria-label="Workspace"]');
    const readsBeforeReopen = api.readFile.mock.calls.length;
    await click('[data-testid="canvas-tab"][aria-label="mockup.html"]');
    expect(api.readFile.mock.calls.length).toBeGreaterThan(readsBeforeReopen);
    expect(container.querySelector("iframe")).toBe(frame);
    const readsBeforeFullscreen = api.readFile.mock.calls.length;
    await click('[aria-label="Open panel full screen"]');
    await click('[aria-label="Exit full screen"]');
    expect(api.readFile).toHaveBeenCalledTimes(readsBeforeFullscreen);
    expect(container.querySelector("iframe")).toBe(frame);

    let deliver!: (f: CanvasTextFileContent) => void;
    api.readFile.mockImplementation(() => new Promise<CanvasTextFileContent>((resolve) => { deliver = resolve; }));
    await render(id, "side", [first, presentFile(id)]);
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
    expect(container.querySelector("iframe")).toBe(frame);
    await act(async () => deliver(file("b", "<h1>New mockup</h1>")));
    expect(await waitForPreview("<h1>New mockup</h1>")).not.toBe(frame);
    expect(container.querySelectorAll('.canvas-tab-panel[data-kind="file"]')).toHaveLength(1);
  });

  it("keeps Pick beside the viewer controls only in HTML preview and edit and file actions in More", async () => {
    const id = `canvas-toolbar-${++chat}`;
    api.readFile.mockResolvedValue(file("a", "<p>Preview</p>"));
    await render(id, "side", [presentFile(id)]);
    await waitForPreview("<p>Preview</p>");
    const toolbar = container.querySelector(".peek-island-title-slot")!;
    expect(toolbar.textContent).toBe("View");
    const header = container.querySelector('[data-semantic-id="peek-header"]')!;
    expect(Array.from(header.querySelectorAll("button"), (button) => button.getAttribute("aria-label"))).toEqual([
      "Pick", "More file actions", "Open panel full screen", "Pin open",
    ]);
    expect(container.querySelectorAll('[data-semantic-id="html-pick"]')).toHaveLength(1);
    await click('[aria-label="More file actions"]');
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain("Download file");
    const edit = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent?.trim() === "Edit file")!;
    await act(async () => edit.click());
    expect(toolbar.textContent).toBe("Edit");
    expect(container.querySelector('[data-semantic-id="html-pick"]')).toBeNull();
    expect(container.querySelector("textarea")?.value).toBe("<p>Preview</p>");
  });

  it("keeps an unsaved HTML draft and requires a choice before saving over an outside update", async () => {
    const id = `canvas-draft-${++chat}`;
    const first = presentFile(id);
    const base = file("a", "Original");
    api.readFile.mockResolvedValue(base);
    api.writeFile.mockRejectedValue(new Error("File changed on disk"));
    localStorage.setItem("promi-canvas-document-view:html", "edit");
    await render(id, "side", [first]);
    await vi.waitFor(async () => { await settle(); expect(container.querySelector("textarea")?.value).toBe("Original"); });
    const editor = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "My draft");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('.peek-island-title-group [aria-label="Unsaved changes"]')).not.toBeNull();
    const external = file("b", "External update");
    api.readFile.mockResolvedValue(external);
    await render(id, "side", [first, presentFile(id)]);
    await vi.waitFor(async () => { await settle(); expect(container.textContent).toContain("Your unsaved edits are still here"); });
    expect(container.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("My draft");
    await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true })));
    expect(api.writeFile).not.toHaveBeenCalled();
    const keep = Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Keep my version");
    if (!keep) throw new Error("Missing conflict choice");
    await act(async () => keep.click());
    expect(api.writeFile).not.toHaveBeenCalled();
    await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true })));
    expect(api.writeFile).toHaveBeenCalledExactlyOnceWith(connection, id, { path: htmlPath, content: "My draft", revision: external.revision });
    expect(editor.value).toBe("My draft");
  });
});

/** Mounted renderer unit: real workspace, sidebar, registry, approval and bridge; HTTP is the boundary. */
describe("canvas page lifetime", () => {
  it("retains one approved page and its in-flight bridge call across tab switches and collapse, then retires it on close", async () => {
    const id = `canvas-lifetime-${++chat}`;
    localStorage.setItem("promi-canvas-tab-layout", JSON.stringify({
      order: ["todo", "workspace", "project", "plugin-panel:test-panel/form"], closed: [],
      pinned: [{ kind: "plugin_panel", config: { plugin: contribution.plugin, id: contribution.id, title: contribution.title } }],
    }));
    await render(id);
    await settle();
    // A saved launcher is not permission to execute a page that has never been selected.
    expect(api.open).not.toHaveBeenCalled();
    const frame = await openPanel(id);
    const input = frame.contentDocument!.createElement("input");
    frame.contentDocument!.body.append(input);
    input.value = "unsaved form";
    let finish!: () => void;
    api.tools.mockImplementation((_connection, _chat, _token, _calls, signal: AbortSignal) => new Promise((resolve, reject) => {
      finish = () => resolve([]);
      signal.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
    }));
    await act(async () => window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow,
      data: { type: "promi:tools.call", callId: "work", calls: [{ name: "test_tool", arguments: {} }] },
    })));
    expect(api.tools).toHaveBeenCalledTimes(1);
    const signal: AbortSignal = api.tools.mock.calls[0]![4];
    // The island is the tab bar: each open tab is a button named after it.
    await click('[data-testid="canvas-tab"][aria-label="Workspace"]');
    expect(container.querySelector("iframe")).toBe(frame);
    expect(signal.aborted).toBe(false);
    expect(api.close).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow,
      data: { type: "promi:tools.call", callId: "hidden-work", calls: [{ name: "test_tool", arguments: {} }] },
    })));
    expect(api.tools).toHaveBeenCalledTimes(2);
    await click('[data-testid="canvas-tab"][aria-label="Test form"]');
    // Clicking the open tab again puts the canvas away.
    await click('[data-testid="canvas-tab"][aria-label="Test form"]');
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.close).not.toHaveBeenCalled();
    await click('[data-testid="canvas-tab"][aria-label="Test form"]');
    expect(frame.contentDocument!.querySelector("input")?.value).toBe("unsaved form");
    expect(api.open).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    await click('[aria-label="Close Test form"]');
    expect(signal.aborted).toBe(true);
    expect(api.close).toHaveBeenCalledExactlyOnceWith(connection, id, page.accessToken);
    finish();
  });

  it("retains the page when a phone puts the canvas island away and raises it again", async () => {
    layout.mobile = true;
    const id = `canvas-mobile-${++chat}`;
    await render(id);
    const frame = await openPanel(id);
    layout.surface = "conversation";
    await render(id);
    await settle();
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.close).not.toHaveBeenCalled();
    layout.surface = "canvas";
    await render(id);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.open).toHaveBeenCalledTimes(1);
    await render(`${id}-next`);
    await settle();
    expect(api.close).toHaveBeenCalledExactlyOnceWith(connection, id, page.accessToken);
  });

  it.each(["side", "overlay"] as const)("restores a full-screen %s preview without closing or replacing its page", async (placement) => {
    const id = `canvas-fullscreen-${++chat}`;
    await render(id, placement);
    const frame = await openPanel(id);
    const wrapper = frame.closest('[data-testid="canvas-rail"], [data-semantic-id="canvas-overlay"]');
    expect(wrapper).not.toBeNull();

    await click('[aria-label="Open panel full screen"]');
    expect(wrapper?.hasAttribute("data-fullscreen")).toBe(true);
    expect(container.querySelector("iframe")).toBe(frame);
    await click('[aria-label="Exit full screen"]');
    expect(wrapper?.hasAttribute("data-fullscreen")).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Open panel full screen"]'));

    await click('[aria-label="Open panel full screen"]');
    const restore = container.querySelector('[aria-label="Exit full screen"]');
    expect(restore).not.toBeNull();
    await act(async () => restore?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(wrapper?.hasAttribute("data-fullscreen")).toBe(false);
    expect(frame.closest(".canvas-tab-panel")?.hasAttribute("hidden")).toBe(false);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.open).toHaveBeenCalledTimes(1);
    expect(api.close).not.toHaveBeenCalled();
  });

  it("keeps overlay dismissal separate from disposing the chat's page", async () => {
    const id = `canvas-overlay-${++chat}`;
    await render(id, "overlay");
    const frame = await openPanel(id);
    await click('.canvas-overlay-head [aria-label="Close"]');
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.close).not.toHaveBeenCalled();
    await openPanel(id);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(api.open).toHaveBeenCalledTimes(1);
    await render(`${id}-next`, "overlay");
    await settle();
    expect(api.close).toHaveBeenCalledExactlyOnceWith(connection, id, page.accessToken);
  });
});
