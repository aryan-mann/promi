import type { ChatMetadata, CoreConnection } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatInfoDialog } from "./ChatInfoDialog.js";

vi.mock("../app-state-query.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app-state-query.js")>(),
  useCoreConnection: (): CoreConnection => ({
    httpOrigin: "http://127.0.0.1:34567",
    serverId: "00000000-0000-4000-8000-000000000001",
    webSocketUrl: "ws://127.0.0.1:34567/pi",
    token: "test-token-that-is-deliberately-long-enough",
  }),
}));

// Expose portal contents for placement assertions, not browser interaction tests.
vi.mock("./ui/dialog.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./ui/dialog.js")>(),
  DialogContent: ({ children }: { children: ReactNode }) =>
    createElement("section", { "data-semantic-id": "chat-info-dialog" }, children),
}));

const chat: ChatMetadata = {
  id: "chat", kind: "chat", title: "A concise title", description: "Details belong in the modal.",
  tags: [], archived: false, createdAt: 1, updatedAt: 1, lastMessageAt: 1, trustedDirectories: [],
  messageCount: 1, needsAttention: false, emoji: { value: "💬", setBy: "user" },
};

function render(metadata: ChatMetadata | undefined, titleOverride?: string) {
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(ChatInfoDialog, { chat: metadata, fallbackTitle: "Promi",
      ...(titleOverride ? { titleOverride } : {}) })));
  return { html, trigger: html.slice(0, html.indexOf("</button>") + "</button>".length),
    dialog: html.slice(html.indexOf("<section")) };
}

describe("chat title and details placement", () => {
  it("shows the clickable title and emoji without a header description", () => {
    const { trigger, dialog } = render(chat);
    expect(trigger).toContain('data-semantic-id="chat-info-trigger"');
    expect(trigger).toContain('aria-label="Show details for A concise title"');
    expect(trigger).toContain("A concise title");
    expect(trigger).toContain("💬");
    expect(trigger).not.toContain(chat.description);
    expect(trigger).not.toContain("<p");
    expect(dialog).toContain('data-slot="dialog-description"');
    expect(dialog).toContain(chat.description);
  });

  it("keeps the project display title and its description in details only", () => {
    const { trigger, dialog } = render(chat, "Project: Website");
    expect(trigger).toContain("Project: Website");
    expect(trigger).not.toContain("A concise title");
    expect(trigger).not.toContain("💬");
    expect(trigger).not.toContain(chat.description);
    expect(dialog).toContain(chat.description);
  });

  it("keeps the no-description fallback in details rather than the header", () => {
    const { description: _description, ...metadata } = chat;
    const { trigger, dialog } = render(metadata);
    expect(trigger).not.toContain("No description");
    expect(dialog).toContain("No description has been added yet.");
  });

  it("keeps the unloaded fallback title disabled", () => {
    const { trigger } = render(undefined);
    expect(trigger).toContain("Promi");
    expect(trigger).toContain("disabled");
    expect(trigger).not.toContain("<p");
  });
});
