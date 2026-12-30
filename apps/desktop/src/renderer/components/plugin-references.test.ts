// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { pluginContributionSchema } from "@promi/protocol";
import { expect, it, vi } from "vitest";

import fixture from "../../../../../packages/core/test/fixtures/reference-panel/plugin.json";
import { coreConnectionKey, coreStateKey } from "../app-state-query.js";
import { CanvasActionsProvider } from "../canvas/actions.js";
import { pluginContributionsOptions } from "../canvas/plugin-contributions.js";
import { ChatMarkdown } from "./ChatMarkdown.js";
import { Popover } from "./ui/popover.js";
import { useComposerSuggestions } from "./composer/ComposerSuggestions.js";
import { insertReference, referenceMentions } from "./composer/reference-mentions.js";
import { pluginReferences } from "./plugin-references.js";

const panel = fixture.extensions["com.promi"].contributions[0];
const page = pluginContributionSchema.parse({
  kind: panel?.kind, id: panel?.id, plugin: fixture.name, title: panel?.title, file: panel?.file,
  tools: [], generation: "a".repeat(16), references: panel?.references,
});
const references = [...pluginReferences([page]).values()];

it("replaces only the active mention, including quoted searches, and ignores email addresses", () => {
  const text = 'Ask @"Person Na tomorrow';
  const cursor = text.indexOf(" tomorrow");
  const [hit] = referenceMentions(references, text, cursor);
  if (!hit) throw new Error("Missing suggestion");
  const link = "[Person Name](person://will)";
  expect(insertReference(text, hit.start, cursor, hit.reference)).toEqual({
    text: "Ask " + link + " tomorrow", cursor: 4 + link.length,
  });
  expect(insertReference('Ask @"Person Na" tomorrow', hit.start, cursor, hit.reference)).toEqual({
    text: "Ask " + link + " tomorrow", cursor: 4 + link.length,
  });
  expect(referenceMentions(references, "a@will", 6)).toEqual([]);
  expect(referenceMentions(references, "@review", 7)).toHaveLength(1);
});

it("keeps Markdown inert until preview and opens only the owning panel on explicit Open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const connection = { serverId: "fixture", httpOrigin: "http://localhost", webSocketUrl: "ws://localhost/pi", token: "fixture" };
  query.setQueryData(coreConnectionKey, connection);
  query.setQueryData(coreStateKey(connection, "settings"), { revision: 1, state: {} });
  query.setQueryData(coreStateKey(connection, "bootstrap"), { state: { projects: [], projectThreads: [] } });
  query.setQueryData(coreStateKey(connection, "chats"), { state: { chats: [] } });
  query.setQueryData(pluginContributionsOptions(connection, 1).queryKey, [page]);
  query.setQueryData(["composer-autocomplete", connection.httpOrigin, "chat", 1], { triggerCharacters: ["/"], generation: 1 });
  const open = vi.fn(), openPath = vi.fn(), updateDraftText = vi.fn(), submit = vi.fn();
  function Draft() {
    const textarea = useRef<HTMLTextAreaElement>(null);
    const textRef = useRef("@WiL");
    const menu = useComposerSuggestions({
      connection, sessionId: "chat", extensionGeneration: 1, disabled: false, commands: [], allCommands: [],
      text: textRef.current, textRef, updateDraftText, textarea, runVoiceCommand: vi.fn(),
    });
    return createElement(Popover, { open: menu.open },
      createElement("div", { ref: menu.anchor }, createElement("textarea", {
        ref: textarea, defaultValue: textRef.current,
        onFocus: () => menu.syncCursor(textRef.current, 4),
        onKeyDown: event => menu.handleKeyDown(event, submit),
      })), menu.popup);
  }
  const render = (text: string) => act(async () => root.render(createElement(QueryClientProvider, { client: query },
    createElement(CanvasActionsProvider, { value: { open, openPath, sessionId: "chat", replace: vi.fn() },
      children: createElement(ChatMarkdown, { children: text }) }))));
  try {
    const [hit] = referenceMentions(references, "@WiL", 4);
    if (!hit) throw new Error("Missing suggestion");
    await act(async () => root.render(createElement(QueryClientProvider, { client: query }, createElement(Draft))));
    const input = host.querySelector("textarea");
    if (!input) throw new Error("Missing composer");
    input.setSelectionRange(4, 4);
    await act(async () => input.focus());
    expect(document.querySelector("[cmdk-item]")?.textContent).toContain("Person Name");
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    const text = "[Person Name](person://will) ";
    expect(updateDraftText).toHaveBeenCalledExactlyOnceWith(text);
    expect(submit).not.toHaveBeenCalled();
    await render(text + "[Missing](person://missing) [Other](other://will) [Bad](javascript://will) [Path](person://will/x) ![Photo](person://will) [![Nested](/tmp/p.png)](bad://id)");
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(1);
    const trigger = host.querySelector("button");
    expect(trigger?.textContent).toBe("Person Name");
    expect(document.querySelector('[data-semantic-id="reference-preview"]')).toBeNull();
    await act(async () => trigger?.click());
    const preview = document.querySelector('[data-semantic-id="reference-preview"]');
    expect(preview?.textContent).toContain("Design review contact");
    expect(open).not.toHaveBeenCalled();
    await act(async () => preview?.querySelector("button")?.click());
    expect(open).toHaveBeenCalledExactlyOnceWith({
      kind: "plugin_panel", config: { plugin: fixture.name, id: "directory", title: "Directory" },
    });
    const label = "A](https://evil) ![x](/tmp/image.png) <promi:html> \\(x\\) & *B*";
    await render(insertReference("@", 0, 1, { ...hit.reference, label }).text);
    expect(host.querySelector("button")?.textContent).toBe(label);
    expect(host.querySelector("a,img,iframe")).toBeNull();
    expect(openPath).not.toHaveBeenCalled();
    await render("[Docs](https://example.org) [File](/tmp/note.md) `[Literal](person://will)`");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.org");
    expect(host.querySelector("button")?.textContent).toBe("File");
    expect(host.querySelector("code")?.textContent).toBe("[Literal](person://will)");
  } finally {
    await act(async () => root.unmount());
    query.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
