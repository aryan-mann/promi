import { useCommandState } from "cmdk";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { CommandList } from "./ui/command.js";

/** Keep controlled selection visible when keyboard focus stays in the composer. */
export function ComposerCommandList({ children }: { children: ReactNode }) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedValue = useCommandState((state) => state.value);

  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]');
    if (!list || !selected) return;
    const top = list.getBoundingClientRect().top + list.clientTop;
    const delta = commandSelectionScrollDelta(
      { top, bottom: top + list.clientHeight },
      selected.getBoundingClientRect(),
    );
    // Scroll only this list, not the conversation or any surrounding scroll containers.
    if (delta !== 0) list.scrollTop += delta;
  }, [selectedValue]);

  return <CommandList ref={listRef}>{children}</CommandList>;
}

export function commandSelectionScrollDelta(
  viewport: { top: number; bottom: number },
  item: { top: number; bottom: number },
): number {
  if (item.top < viewport.top || item.bottom - item.top > viewport.bottom - viewport.top) {
    return item.top - viewport.top;
  }
  return Math.max(0, item.bottom - viewport.bottom);
}
