import { describe, expect, it } from "vitest";
import { MERGED_SETTINGS_PAGES, SETTINGS_GROUPS, SETTINGS_PAGES, availableSettingsGroups, availableSettingsView, mobileSettingsPages, searchSettingsGroups, settingsDestination, settingsLocation, settingsPageFor, toggleSettingsGroup, type SettingsSelection, type SettingsView } from "./settings-layout.js";

const allAvailable = { web: true };
const groups = availableSettingsGroups(allAvailable);
const pages = (search: string) => searchSettingsGroups(groups, search).flatMap((group) => group.pages);
const desktop = availableSettingsGroups({ web: false });

describe("focused Settings navigation", () => {
  it("keeps sign-in under This app on supported Macs and browsers", () => {
    const mac = availableSettingsGroups({ web: false, desktopSharing: true });
    expect(settingsPageFor(mac, "other", "remote-access")).toBe("remote-access");
    expect(settingsPageFor(groups, "other", "remote-access")).toBe("remote-access");
    expect(pages("1password")).toEqual(["remote-access"]);
    expect(desktop.flatMap(group => group.pages)).not.toContain("remote-access");
  });
  it("places every page exactly once, either in a group or merged into a page that is", () => {
    const placed: SettingsView[] = SETTINGS_GROUPS.flatMap((group) => [...group.pages]);
    expect(new Set(placed).size).toBe(placed.length);
    expect(new Set(SETTINGS_GROUPS.map((group) => group.id)).size).toBe(SETTINGS_GROUPS.length);
    for (const id of Object.keys(SETTINGS_PAGES) as SettingsView[]) {
      const host = MERGED_SETTINGS_PAGES[id];
      if (host) {
        expect(placed).not.toContain(id);
        expect(placed).toContain(host);
      } else expect(placed).toContain(id);
    }
  });

  it("groups models, extensions and security into focused pages", () => {
    expect(groups.find((group) => group.id === "models")?.pages).toEqual(["models", "model-selector"]);
    expect(groups.find((group) => group.id === "extensions")?.pages).toEqual(["plugins", "skills", "connections", "voice"]);
    expect(groups.find((group) => group.id === "security")?.pages).toEqual(["workspace", "security", "vault"]);
  });

  it("always lands desktop on a page: the requested one, its section's first page, or the first page", () => {
    expect(settingsPageFor(groups, "models", "model-selector")).toBe("model-selector");
    expect(settingsPageFor(groups, "extensions", undefined)).toBe("plugins");
    expect(settingsPageFor(desktop, undefined, "connections")).toBe("connections");
    expect(settingsPageFor(groups, "workspace", undefined)).toBe("general");
    expect(settingsPageFor([], undefined, undefined)).toBeUndefined();
  });

  it("searches parent names, leaf labels and individual control terms", () => {
    expect(pages("models")).toEqual(["models", "model-selector"]);
    expect(pages("models summaries")).toEqual(["model-selector"]);
    expect(pages("quick switcher")).toEqual(["model-selector"]);
    expect(pages("model roles")).toEqual(["model-selector"]);
    expect(pages("subagents")).toEqual([]);
    expect(pages("unfindable setting")).toEqual([]);
    expect(searchSettingsGroups(groups, "  ")).toEqual(groups);
  });

  it("keeps core capabilities, like Connections, on every device", () => {
    expect(desktop.find((group) => group.id === "extensions")?.pages).toEqual(["plugins", "skills", "connections", "voice"]);
    expect(desktop.every((group) => group.pages.length > 0)).toBe(true);
    expect(availableSettingsView("connections", desktop)).toBe("connections");
    expect(availableSettingsView("plugins", desktop)).toBe("plugins");
  });

  it("sends merged pages to the page that now shows them", () => {
    expect(availableSettingsView("policies", groups)).toBe("security");
    expect(availableSettingsView("security-judge", groups)).toBe("model-selector");
    expect(availableSettingsView("compaction", groups)).toBe("model-selector");
    expect(availableSettingsView("app-identity", groups)).toBe("chat-import");
    expect(availableSettingsView("dictation", groups)).toBe("voice");
  });

  it("opens another group at its first page", () => {
    expect(toggleSettingsGroup({ view: "model-selector", expanded: true }, ["plugins", "skills"])).toEqual({ view: "plugins", expanded: true });
  });

  it("collapses the current group without changing the page, then reopens at its first child", () => {
    const models = ["models", "model-selector"] as const;
    const collapsed = toggleSettingsGroup({ view: "model-selector", expanded: true }, models);
    expect(collapsed).toEqual({ view: "model-selector", expanded: false });
    expect(toggleSettingsGroup(collapsed, models)).toEqual({ view: "models", expanded: true });
  });

  it("uses the first available child and ignores an empty group", () => {
    const current: SettingsSelection = { view: "general", expanded: true };
    const extensions = desktop.find((group) => group.id === "extensions");
    expect(toggleSettingsGroup(current, extensions?.pages ?? [])).toEqual({ view: "plugins", expanded: true });
    expect(toggleSettingsGroup(current, [])).toBe(current);
  });

  it("shows only the selected mobile section's subsections as chips, or every match while searching", () => {
    expect(mobileSettingsPages(groups, "model-selector", false)).toEqual(["models", "model-selector"]);
    expect(mobileSettingsPages(desktop, "plugins", false)).toEqual(["plugins", "skills", "connections", "voice"]);
    expect(mobileSettingsPages([], "general", false)).toEqual([]);
    expect(mobileSettingsPages(searchSettingsGroups(groups, "models"), "appearance", true)).toEqual(["models", "model-selector"]);
  });

  it("keeps existing programmatic entry points available as the corresponding leaf", () => {
    for (const id of ["general", "models", "connections", "workspace", "security", "skills", "plugins", "archived", "maintenance"] as const) {
      expect(availableSettingsView(id, groups)).toBe(id);
    }
  });
});


it("keeps leaf links under their parent and rejects unavailable or mismatched leaves", () => {
  const groups = availableSettingsGroups({ web: true });
  expect(settingsDestination("dictation")).toEqual({ section: "extensions", view: "voice" });
  expect(settingsLocation(groups, "general", "appearance").view).toBe("appearance");
  expect(settingsLocation(groups, "general", "plugins").view).toBeUndefined();
  expect(settingsLocation(groups, "extensions", "connections").view).toBe("connections");
  expect(settingsLocation(groups, "unknown", "general")).toEqual({ group: undefined, view: undefined });
});
