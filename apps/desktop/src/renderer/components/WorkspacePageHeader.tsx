import { useLocation, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { useMobileLayout } from "../use-mobile-layout.js";
import { pageExit } from "../workspace-page.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

export function CloseWorkspacePage({ title }: { title: string }) {
  const state = useLocation({ select: location => location.state });
  const navigate = useNavigate();
  const label = `Close ${title}`;
  return <Button type="button" unstyled className="workspace-page-close" aria-label={label} title={label}
    onClick={() => void navigate({ ...pageExit(state), replace: true })}><X size={19} aria-hidden="true" /></Button>;
}

/** Utility pages opt in; conversations and panels never acquire a second navigation bar. */
export function WorkspacePageHeader({ title, children }: { title: string; children?: ReactNode }) {
  if (!useMobileLayout()) return null;
  return <header className="workspace-page-header" data-semantic-id="workspace-page-header">
    {children ? <div className="workspace-page-back"><ArrowLeft size={18} aria-hidden="true" />{children}</div> : <h1>{title}</h1>}
    <CloseWorkspacePage title={title} />
  </header>;
}

export function DiscardPageChanges({ page, onKeep, onDiscard }: {
  page: "settings" | "automation"; onKeep(): void; onDiscard(): void;
}) {
  return <Dialog open onOpenChange={open => { if (!open) onKeep(); }}>
    <DialogContent data-semantic-id={`discard-${page}-draft`}>
      <DialogTitle>Discard unsaved changes?</DialogTitle>
      <DialogDescription>{page === "settings" ? "You have unsaved changes on this settings page." : "You have unsaved changes to this automation."} Discard them to leave?</DialogDescription>
      <div className="dialog-actions">
        <Button type="button" variant="outline" onClick={onKeep}>Keep editing</Button>
        <Button type="button" variant="destructive" onClick={onDiscard}>Discard changes</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
