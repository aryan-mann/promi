import { coreStateEnvelopeSchema, type ChatResource } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CanvasActionsProvider, type CanvasActions } from "../canvas/actions.js";
import { ChatResourceList, ChatResourcesControl, chatResourcesLabel } from "./ChatResources.js";

const pr = { title: "PR #482", description: "Open pull request", uri: "https://github.com/acme/app/pull/482" };
const report = { title: "Report", description: "Generated summary", uri: "/home/me/.agents/artifacts/report.md" };

function renderControl(resources?: ChatResource[]) {
  const client = new QueryClient();
  client.setQueryData(["core", "pending", "state", "chats"], coreStateEnvelopeSchema.parse({
    section: "chats", revision: 1, state: {
      workingSessionIds: [],
      chats: [{ id: "chat", title: "Chat", kind: "chat", tags: [], archived: false,
        trustedDirectories: [], createdAt: 1, updatedAt: 1, lastMessageAt: 1, messageCount: 1, needsAttention: false,
        ...(resources ? { resources } : {}) }],
    },
  }));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ChatResourcesControl, { sessionId: "chat" })));
}

function withCanvas(children: ReactNode): ReactNode {
  const canvas: CanvasActions = { sessionId: "chat", open: () => {}, openPath: () => {}, replace: () => {} };
  return createElement(CanvasActionsProvider, { value: canvas, children });
}

describe("ChatResourcesControl", () => {
  it("stays hidden until the chat has links", () => {
    expect(renderControl()).toBe("");
    expect(renderControl([])).toBe("");
  });

  it("shows a counted, labelled popover trigger", () => {
    const html = renderControl([pr, report]);
    expect(html).toContain('class="composer-chip-label">2 links</span>');
    expect(html).toContain("composer-chip-chevron");
    expect(html).toContain('aria-label="2 links for this chat"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('data-semantic-id="chat-resources-trigger"');
    expect(chatResourcesLabel(1)).toBe("1 link");
  });
});

describe("ChatResourceList", () => {
  it("opens web links in a new tab and local files in the canvas", () => {
    const html = renderToStaticMarkup(withCanvas(createElement(ChatResourceList, { sessionId: undefined, resources: [pr, report], onOpened: () => {} })));
    expect(html).toContain(`href="${pr.uri}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toMatch(new RegExp(`<button type="button"[^>]*aria-label="Open ${report.title}"[^>]*chat-resource-link`, "u"));
    expect(html).not.toContain(`href="${report.uri}"`);
    for (const text of ["PR #482", "Open pull request", "Report", "Generated summary"]) expect(html).toContain(text);
  });

  it("gives every link in a chat its own remove button", () => {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      withCanvas(createElement(ChatResourceList, { sessionId: "chat", resources: [pr, report], onOpened: () => {} }))));
    expect(html.match(/data-semantic-id="chat-resource-remove"/gu)).toHaveLength(2);
    expect(html).toContain(`aria-label="Remove ${pr.title}"`);
    expect(html).toContain(`aria-label="Remove ${report.title}"`);
  });

  it("shows a local file as unavailable where there is no canvas", () => {
    const html = renderToStaticMarkup(createElement(ChatResourceList, { sessionId: undefined, resources: [report], onOpened: () => {} }));
    expect(html).toContain('class="chat-resource-link unavailable"');
    expect(html).not.toContain("<button");
  });
});
