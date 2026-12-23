import { describe, expect, it } from "vitest";

import { pagePanelTurn, type PagePanels } from "./page-panel-turns.js";

const chat: PagePanels = { page: false, settingsOpen: false, promiOpen: false, docked: false };
const automations: PagePanels = { ...chat, page: true };
const settings: PagePanels = { ...chat, page: true, settingsOpen: true };

describe("side panels on pages without a chat", () => {
  it("closes the pinned peek when Promi opens second", () => {
    expect(pagePanelTurn({ ...automations, docked: true }, { ...automations, docked: true, promiOpen: true }, false)).toBe("suspend-peek");
  });

  it("closes Promi when a peek is pinned second", () => {
    expect(pagePanelTurn({ ...settings, promiOpen: true }, { ...settings, promiOpen: true, docked: true }, false)).toBe("close-promi");
  });

  it("keeps the page's Promi when arriving with both open", () => {
    expect(pagePanelTurn({ ...chat, docked: true, promiOpen: true }, { ...automations, docked: true, promiOpen: true }, false)).toBe("suspend-peek");
  });

  it("folds a pinned peek away when Settings opens, even without Promi", () => {
    expect(pagePanelTurn({ ...chat, docked: true }, { ...settings, docked: true }, false)).toBe("suspend-peek");
  });

  it("brings the peek back pinned on returning to a chat", () => {
    expect(pagePanelTurn({ ...automations, promiOpen: true }, { ...chat, promiOpen: true }, true)).toBe("restore-peek");
    expect(pagePanelTurn({ ...automations, promiOpen: true }, { ...chat, promiOpen: true }, false)).toBeUndefined();
  });

  it("leaves chat pages alone", () => {
    expect(pagePanelTurn({ ...chat, docked: true }, { ...chat, docked: true, promiOpen: true }, false)).toBeUndefined();
  });
});
