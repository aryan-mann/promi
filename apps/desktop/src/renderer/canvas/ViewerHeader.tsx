import { createContext, use, type ReactElement } from "react";
import { createPortal } from "react-dom";

// One slot per mounted viewer. Only host React components can contribute;
// no registry, global active path or action channel into document code.
export const ViewerHeaderSlot = createContext<HTMLSpanElement | null>(null);

export function ViewerHeaderAction({ children }: { children: ReactElement }) {
  const slot = use(ViewerHeaderSlot);
  return slot && createPortal(children, slot);
}
