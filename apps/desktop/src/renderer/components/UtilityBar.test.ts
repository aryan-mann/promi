import { createElement } from "react";
import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { createAppRouter } from "../app-router.js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SettingsNavigationProvider } from "./SettingsNavigation.js";
import { WorkspaceNavigationProvider } from "./WorkspaceNavigation.js";
import { AutomationsButton, ChatsNavIcon, HomeButton, NewChatButtons, SettingsButton, UtilityBar } from "./UtilityBar.js";

const noop = () => undefined;

describe("utility navigation", () => {
  it.each(["/?chat=profile", "/automations", "/projects/project-a"])("links the logo to home, not Ask Promi, from %s", async (href) => {
    const router = createAppRouter(createMemoryHistory({ initialEntries: [href] }));
    await router.load();
    const markup = renderToStaticMarkup(createElement(RouterContextProvider, {
      router, children: createElement(HomeButton, { disabled: false, onNavigate: noop }),
    }));
    expect(markup).toContain('href="/"');
    expect(markup).toContain('aria-label="Promi home"');
    expect(markup).not.toContain("?chat=");
    expect(markup).toContain('src="/assets/logo.png"');
    expect(markup).toContain('data-semantic-id="home-navigation"');
    expect(markup).not.toContain("Archive");
    expect(markup).not.toContain("Delete");
  });

  it("keeps global creation controls in the rail, with explicit accessible names", () => {
    const markup = renderToStaticMarkup(createElement(WorkspaceNavigationProvider, {
      toggleChats: noop, chatsCollapsed: false, onOpenConversation: noop, canvasAvailable: true,
      children: createElement(UtilityBar, {
      children: createElement(NewChatButtons, { disabled: false, onCreate: noop, onCreateTemporary: noop }),
      footer: createElement(AutomationsButton, { active: true, onOpen: noop }),
      }),
    }));
    expect(markup).toContain('aria-label="Promi"');
    expect(markup).toContain('aria-label="New chat"');
    expect(markup).toContain('aria-label="New temporary chat"');
    expect(markup).toContain('aria-label="Automations"');
    expect(markup).toContain('aria-current="page"');
    expect(markup.indexOf('aria-label="New chat"')).toBeLessThan(markup.indexOf('aria-label="New temporary chat"'));
    expect(markup.indexOf('aria-label="New temporary chat"')).toBeLessThan(markup.indexOf('aria-label="Automations"'));
    expect(markup).not.toContain('disabled=""');
  });

  it.each([false, true])("uses one rail toggle with the right state when collapsed=%s", (chatsCollapsed) => {
    const markup = renderToStaticMarkup(createElement(WorkspaceNavigationProvider, {
      toggleChats: noop, chatsCollapsed, onOpenConversation: noop, canvasAvailable: true,
      children: createElement(UtilityBar, { children: null, footer: null, recent: createElement("span", null, "Recent shortcuts") }),
    }));
    expect(markup.match(/data-testid="toggle-chats"/g)).toHaveLength(1);
    expect(markup.includes('data-testid="recent-chats-region"')).toBe(chatsCollapsed);
    expect(markup.includes("Recent shortcuts")).toBe(chatsCollapsed);
    expect(markup).toContain('aria-label="' + (chatsCollapsed ? "Open chats" : "Collapse chats") + '"');
    expect(markup).toContain('aria-expanded="' + !chatsCollapsed + '"');
    expect(markup).toContain(chatsCollapsed ? "lucide-panel-left-open" : "lucide-panel-left-close");
    expect(markup).not.toContain(chatsCollapsed ? "lucide-panel-left-close" : "lucide-panel-left-open");
  });

  it("adds an animated stroke only while Chats is running, independently of its attention badge", () => {
    const idle = renderToStaticMarkup(createElement(ChatsNavIcon, { running: false, total: 2, needsAction: true }));
    const running = renderToStaticMarkup(createElement(ChatsNavIcon, { running: true, total: 2, needsAction: true }));
    expect(idle).not.toContain("animateTransform");
    const gradient = running.match(/<linearGradient id="([^"]+)"/)?.[1];
    expect(gradient).toBeTruthy();
    expect(running).toContain(`stroke="url(#${gradient}) currentColor"`);
    expect(running).toContain('attributeName="gradientTransform"');
    for (const markup of [idle, running]) expect(markup).toContain('data-needs-action="true">2</span>');
  });

  it("disables both creation controls while the conversation cannot be changed", () => {
    const markup = renderToStaticMarkup(createElement(NewChatButtons, {
      disabled: true, onCreate: noop, onCreateTemporary: noop,
    }));
    expect(markup.match(/ disabled=""/g)).toHaveLength(2);
  });

  it("exposes global Settings without requiring a mounted chat sidebar", () => {
    const markup = renderToStaticMarkup(createElement(
      SettingsNavigationProvider, { settingsOpen: false, openSettings: noop, children: createElement(SettingsButton) },
    ));
    expect(markup).toContain('aria-label="Settings"');
    expect(markup).not.toContain("aria-expanded");
    expect(markup).not.toContain("aria-haspopup");
  });
});
