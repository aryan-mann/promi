import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatHeaderActions, ChatActionMenuItem } from "./ChatHeaderActions.js";
import { WorkExpansionMenuItem, WorkExpansionProvider } from "./WorkExpansion.js";

describe("chat header overflow", () => {
  it.each(["Archive chat", "Unarchive chat"])("hides %s and other secondary actions behind one labeled button", (archiveLabel) => {
    const html = renderToStaticMarkup(createElement(WorkExpansionProvider, { sessionId: "chat",
      children: createElement(ChatHeaderActions, {
        children: [
          createElement(ChatActionMenuItem, { key: "project", children: "Open project: Website" }),
          createElement(ChatActionMenuItem, { key: "parent", children: "Open parent chat: Source" }),
          createElement(WorkExpansionMenuItem, { key: "work" }),
          createElement(ChatActionMenuItem, { key: "archive", disabled: true, children: archiveLabel }),
        ],
      }),
    }));
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('data-semantic-id="chat-actions-menu"');
    expect(html).toContain('aria-label="Chat actions"');
    expect(html).toContain('aria-haspopup="menu"');
    // Base UI omits the closed expanded state until client hydration.
    expect(html).not.toContain('aria-expanded="true"');
    expect(html).toContain('type="button"');
    expect(html).not.toContain(archiveLabel);
    expect(html).not.toContain("Open project");
    expect(html).not.toContain("Open parent chat");
    expect(html).not.toContain("Collapse all activity");
  });
});
