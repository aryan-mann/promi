// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorldMap } from "./maps.js";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function render(props: ComponentProps<typeof WorldMap>) {
  act(() => root.render(createElement(WorldMap, props)));
}

function country(title: string) {
  const path = Array.from(container.querySelectorAll("path")).find(node => node.textContent === title);
  if (!path) throw new Error(`Missing country: ${title}`);
  return path;
}

describe("sandbox WorldMap", () => {
  it("shades actual atlas paths by numeric or padded ISO, ignoring unknown codes and non-finite values", () => {
    render({ countryValues: { 36: 0, "076": 20, 124: Infinity, 999: 100 } });
    const australia = country("Australia: 0");
    const brazil = country("Brazil: 20");
    expect(australia.getAttribute("d")).toMatch(/^M/u);
    expect(australia.getAttribute("fill")).not.toBe(brazil.getAttribute("fill"));
    expect(brazil.getAttribute("fill")).toContain("100%");
    expect(country("Canada").getAttribute("fill")).toBe(country("Kosovo").getAttribute("fill"));
    expect(container.innerHTML).not.toMatch(/NaN|Infinity|<(?:image|script|iframe)\b|\s(?:href|src)=/u);
  });

  it("selects a country or marker, keeps labels as text and offers the same choices in the picker", () => {
    const onSelect = vi.fn();
    const marker = { id: "036", label: "<img src=x>", lat: -33.87, lon: 151.21 };
    render({ markers: [marker, marker, { ...marker, id: "bad", lat: 95 }], countryValues: { "036": 7 }, onSelect });
    expect(container.querySelectorAll(".map-point")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
    act(() => { country("Australia: 7").dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "country", id: "036", label: "Australia", value: 7 });
    const picker = container.querySelector("select");
    if (!picker) throw new Error("Missing location picker");
    expect(picker.value).toBe("country:036");
    act(() => {
      picker.value = "marker:036";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "marker", ...marker });
    expect(container.querySelector(".map-point[data-selected]")?.textContent).toBe(marker.label);
  });

  it("pans in viewport pixels without treating the end of a drag as a selection", () => {
    const onSelect = vi.fn();
    render({ onSelect });
    const view = container.querySelector(".map-view");
    if (!view) throw new Error("Missing map viewport");
    vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 260));
    act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')?.click(); });
    const path = country("Brazil");
    function pointer(type: string, clientX: number) {
      act(() => { path.dispatchEvent(new PointerEvent(type, { clientX, pointerId: 1, isPrimary: true, bubbles: true })); });
    }
    pointer("pointerdown", 150);
    pointer("pointermove", 100);
    pointer("pointerup", 100);
    pointer("click", 100);
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("300 130 500 260");
    expect(onSelect).not.toHaveBeenCalled();
    pointer("pointerdown", 100);
    pointer("pointerup", 100);
    pointer("click", 100);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "country", id: "076" }));
  });

  it("zooms and pans within the world extent and restores the initial view without selecting", () => {
    const onSelect = vi.fn();
    render({ onSelect });
    const view = container.querySelector(".map-view");
    const svg = container.querySelector("svg");
    if (!view || !svg) throw new Error("Missing map viewport");
    const press = (key: string) => act(() => { view.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    const bounds = () => svg.getAttribute("viewBox")?.split(" ").map(Number);
    const initial = bounds();
    act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')?.click(); });
    expect(bounds()).toEqual([250, 130, 500, 260]);
    for (let n = 0; n < 5; n++) press("ArrowRight");
    expect(bounds()).toEqual([500, 130, 500, 260]);
    press("Home");
    expect(bounds()).toEqual(initial);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
