// @vitest-environment happy-dom
import { Link2, SlidersHorizontal } from "lucide-react";
import { act, createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { ComposerChip } from "./ComposerChip.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.js";

it("keeps a shared chip surface for actions, statuses and both compound triggers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onAction = vi.fn();
  try {
    await act(async () => root.render(h(Fragment, null,
      h(ComposerChip, { tone: "accent", onClick: onAction, children: "Wrap up" }),
      h(ComposerChip, { as: "span", children: "Connected" }),
      h(Popover, null,
        h(PopoverTrigger, { render: h(ComposerChip, { icon: Link2, disclosure: true, children: "10 links" }) }),
        h(PopoverContent, { side: "top" }, h(PopoverTitle, null, "Links"))),
      h(DropdownMenu, null,
        h(DropdownMenuTrigger, { render: h(ComposerChip, { icon: SlidersHorizontal, disclosure: true, children: "Options" }) }),
        h(DropdownMenuContent, { side: "top" }, h(DropdownMenuItem, null, "Model"))),
    )));
    const chips = Array.from(container.querySelectorAll<HTMLElement>(".composer-chip"));
    expect(chips.map((chip) => [chip.tagName, chip.textContent])).toEqual([
      ["BUTTON", "Wrap up"], ["SPAN", "Connected"], ["BUTTON", "10 links"], ["BUTTON", "Options"],
    ]);
    await act(async () => chips[0]!.click());
    expect(onAction).toHaveBeenCalledOnce();
    await act(async () => chips[2]!.click());
    expect(chips[2]!.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[role="dialog"]')?.textContent).toBe("Links");
    await act(async () => chips[2]!.click());
    await act(async () => chips[3]!.click());
    expect(chips[3]!.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[role="menu"]')?.textContent).toBe("Model");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
