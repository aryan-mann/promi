import { createContext, use, type ReactNode } from "react";

import type { CanvasRequest } from "./types.js";

/** A plugin page a tool's transcript entry offers to open (tool-linked UI). */
export interface CanvasToolLink {
  tool: string;
  label: string;
  request: CanvasRequest;
}

export interface CanvasActions {
  sessionId: string;
  /** Pages that tools in this chat's transcript link to. */
  toolLinks?: readonly CanvasToolLink[];
  open(request: CanvasRequest): void;
  openPath(path: string, origin?: "chat" | "canvas"): void;
  replace(current: CanvasRequest, replacement: CanvasRequest): void;
}

const CanvasActionsContext = createContext<CanvasActions | undefined>(undefined);

export function CanvasActionsProvider({
  value,
  children,
}: {
  value: CanvasActions | undefined;
  children: ReactNode;
}) {
  return <CanvasActionsContext value={value}>{children}</CanvasActionsContext>;
}

export function useCanvas(): CanvasActions {
  const value = useOptionalCanvas();
  if (!value) throw new Error("Canvas content must render inside the canvas workspace");
  return value;
}

export function useOptionalCanvas(): CanvasActions | undefined {
  return use(CanvasActionsContext);
}
