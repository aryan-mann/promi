import { describe, expect, it, vi } from "vitest";

import { createSidebarGroup, sidebarWidthShouldCollapse, toggleSidebar } from "./Sidebar.js";

describe("the shared Chats rail toggle", () => {
  it("closes an open panel and reopens a collapsed panel through its existing width-preserving actions", () => {
    const sidebar = { collapse: vi.fn(), expand: vi.fn(), closeOnNavigation: vi.fn() };
    toggleSidebar(sidebar, false);
    expect(sidebar.collapse).toHaveBeenCalledOnce();
    expect(sidebar.expand).not.toHaveBeenCalled();
    toggleSidebar(sidebar, true);
    expect(sidebar.expand).toHaveBeenCalledOnce();
    expect(sidebar.collapse).toHaveBeenCalledOnce();
    expect(() => toggleSidebar(null, false)).not.toThrow();
    expect(() => toggleSidebar(null, true)).not.toThrow();
  });
});

describe("sidebarWidthShouldCollapse", () => {
  it("closes below 100px without forgetting usable open widths", () => {
    expect(sidebarWidthShouldCollapse(99, 100)).toBe(true);
    expect(sidebarWidthShouldCollapse(100, 100)).toBe(false);
    expect(sidebarWidthShouldCollapse(180, 100)).toBe(false);
  });
});

describe("sidebars sharing a layout", () => {
  const member = (open: boolean) => {
    const state = { open };
    return { state, isOpen: () => state.open, collapse: vi.fn(() => { state.open = false; }) };
  };

  it("collapses the other sidebar whenever one opens, in either direction", () => {
    const group = createSidebarGroup();
    const chats = member(true);
    const canvas = member(false);
    group.join("sidebar", chats);
    group.join("canvas", canvas);
    canvas.state.open = true;
    group.opened("canvas");
    expect(chats.collapse).toHaveBeenCalledOnce();
    expect(canvas.collapse).not.toHaveBeenCalled();
    chats.state.open = true;
    group.opened("sidebar");
    expect(canvas.collapse).toHaveBeenCalledOnce();
    expect(chats.collapse).toHaveBeenCalledOnce();
  });

  it("keeps the first sidebar when both start open, and forgets one that leaves", () => {
    const group = createSidebarGroup();
    const chats = member(true);
    const canvas = member(true);
    group.join("sidebar", chats);
    const leave = group.join("canvas", canvas);
    expect(canvas.collapse).toHaveBeenCalledOnce();
    expect(chats.collapse).not.toHaveBeenCalled();
    leave();
    group.opened("other");
    expect(canvas.collapse).toHaveBeenCalledOnce();
    expect(chats.collapse).toHaveBeenCalledOnce();
  });
});
