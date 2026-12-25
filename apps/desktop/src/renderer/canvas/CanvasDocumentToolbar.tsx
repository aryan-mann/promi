import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { PeekTitleBadge } from "../components/PeekIsland.js";
import { Button } from "../components/ui/button.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/ui/dropdown-menu.js";

export function CanvasUnsavedDot() {
  return <span className="canvas-unsaved-dot" role="img" aria-label="Unsaved changes" title="Unsaved changes" />;
}

export function CanvasDocumentToolbar({ mode, dirty, children }: {
  mode: "View" | "Edit";
  dirty: boolean;
  children: ReactNode;
}) {
  return <span className="canvas-document-toolbar" data-semantic-id="canvas-document-toolbar">
    <PeekTitleBadge><span className="canvas-document-mode">{mode}</span></PeekTitleBadge>
    {dirty ? <PeekTitleBadge><CanvasUnsavedDot /></PeekTitleBadge> : null}
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label="More file actions" title="More file actions" data-keep-peek-open
        render={<Button variant="ghost" size="icon-sm" />}>
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  </span>;
}
