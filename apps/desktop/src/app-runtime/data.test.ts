// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SortableList } from "./sortable.js";
import { DataTable } from "./table.js";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function button(name: string) {
  const match = Array.from(host.querySelectorAll("button")).find(node =>
    (node.getAttribute("aria-label") ?? node.textContent.trim()) === name);
  if (!match) throw new Error(`No button named ${name}`);
  return match;
}

it("filters all pages including sparse fields, sorts raw numbers and resets the page", async () => {
  const rows = [{ name: null, cost: 10 }, { name: "Ink", cost: 2 }, { name: "Paper", cost: 4 }];
  await act(async () => root.render(createElement(DataTable<typeof rows[number]>, {
    rows, pageSize: 2, columns: [
      { key: "name" }, { key: "cost", label: "Cost", render: row => `$${row.cost}` },
    ],
  })));
  const body = () => host.querySelector("tbody")?.textContent;
  expect(body()).toBe("$10Ink$2");
  expect(button("Previous").disabled).toBe(true);
  await act(async () => button("Next").click());
  expect(body()).toBe("Paper$4");
  expect(button("Next").disabled).toBe(true);
  await act(async () => button("Cost").click());
  expect(body()).toBe("Ink$2Paper$4");
  expect(button("Cost").closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  await act(async () => button("Cost").click());
  expect(body()).toBe("$10Paper$4");
  await act(async () => button("Next").click());
  const input = host.querySelector("input");
  if (!input) throw new Error("Missing filter");
  const filter = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await filter("PAP");
  expect(body()).toBe("Paper$4");
  await filter("missing");
  expect(body()).toBe("No matching rows");
  await filter("");
  expect(body()).toBe("$10Paper$4");
});

const items = [{ id: 0, label: "Ink" }, { id: 1, label: "Paper" }];
function List() {
  const [order, setOrder] = useState(items);
  return createElement(SortableList<typeof items[number]>, {
    items: order, onChange: setOrder, renderItem: item => item.label.toUpperCase(),
  });
}

function mountList() {
  act(() => root.render(createElement(List)));
  // Supply geometry only; let the real sensors, collision detection and React update run.
  host.querySelectorAll("li").forEach((row, i) => {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50 * i, 200, 40));
  });
  return button("Reorder Ink");
}

it("provides single-click reordering without mutating the input", () => {
  mountList();
  expect(button("Move Ink up").disabled).toBe(true);
  act(() => button("Move Ink down").click());
  expect(host.querySelector("ol")?.textContent).toBe("PAPERINK");
  expect(items[0]?.label).toBe("Ink");
});

it("cancels or commits a keyboard drag on the handle", async () => {
  const handle = mountList();
  handle.focus();
  const key = (code: string) => act(async () => {
    handle.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));
    // KeyboardSensor attaches its document listener on the next task.
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await key("Space");
  await key("ArrowDown");
  await key("Escape");
  expect(host.querySelector("ol")?.textContent).toBe("INKPAPER");
  await key("Space");
  await key("ArrowDown");
  await key("Space");
  expect(host.querySelector("ol")?.textContent).toBe("PAPERINK");
});

it.each(["mouse", "touch"])("reorders by %s pointer drag", async pointerType => {
  const handle = mountList();
  const pointer = (type: string, clientY: number) => act(async () => {
    handle.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType, isPrimary: true, button: 0, clientX: 10, clientY,
    }));
  });
  await pointer("pointerdown", 10);
  await pointer("pointermove", 20);
  await pointer("pointermove", 60);
  await pointer("pointerup", 60);
  expect(host.querySelector("ol")?.textContent).toBe("PAPERINK");
});
