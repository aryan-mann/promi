import { ChevronLeft, ChevronRight, Clock3, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isChatSnoozed } from "../chat-snooze.js";
import { SnoozeButtons, type SnoozeTarget } from "./SnoozeActions.js";
import { snoozedUntilLabel } from "./SnoozeTime.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

/**
 * A chat's or project's actions: the everyday ones as large tiles, the rest as rows, Delete set
 * apart at the bottom. Snooze is one row that opens its own list, so its times stay out of the way.
 * A bottom sheet on phones, a small centred card on desktop.
 */
export function ChatActionSheet({ title, meta, snooze, tiles, rows, danger, onClose, semanticId }: {
  title: string;
  /** A short line under the title, such as when it was last active. */
  meta?: string;
  snooze?: SnoozeTarget;
  tiles?: ReactNode;
  rows?: ReactNode;
  danger?: ReactNode;
  onClose(): void;
  semanticId: string;
}) {
  const [view, setView] = useState<"actions" | "snooze">("actions");
  const snoozed = snooze !== undefined && isChatSnoozed(snooze);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="chat-action-sheet" data-semantic-id={semanticId} data-view={view}>
      {view === "snooze" && snooze ? <>
        <header className="chat-action-sheet-head">
          <button type="button" className="chat-action-sheet-back" onClick={() => setView("actions")} aria-label="Back to actions">
            <ChevronLeft aria-hidden="true" />
          </button>
          <div className="chat-action-sheet-heading">
            <DialogTitle>Snooze</DialogTitle>
            <DialogDescription>Hide “{title}” until…</DialogDescription>
          </div>
        </header>
        <SnoozeButtons target={snooze} />
      </> : <>
        <header className="chat-action-sheet-head">
          <div className="chat-action-sheet-heading">
            <DialogTitle>{title}</DialogTitle>
            {meta ? <DialogDescription>{meta}</DialogDescription> : null}
          </div>
        </header>
        {tiles ? <div className="chat-action-tiles">{tiles}</div> : null}
        <div className="chat-action-rows">
          {snooze ? <button type="button" className="chat-action-row" onClick={() => setView("snooze")}>
            <Clock3 aria-hidden="true" />
            <span className="chat-action-row-label">{snoozed ? "Snoozed" : "Snooze"}</span>
            {snoozed && snooze.snoozedTill !== undefined
              ? <span className="chat-action-row-meta">{snoozedUntilLabel(snooze.snoozedTill).replace(/^Snoozed /, "")}</span> : null}
            <ChevronRight className="chat-action-row-chevron" aria-hidden="true" />
          </button> : null}
          {rows}
        </div>
        {danger ? <div className="chat-action-danger">{danger}</div> : null}
      </>}
    </DialogContent>
  </Dialog>;
}

/** One of the large everyday actions at the top. */
export function ChatActionTile({ icon: Icon, label, onClick, disabled, active }: {
  icon: LucideIcon; label: string; onClick(): void; disabled?: boolean; active?: boolean;
}) {
  return <button type="button" className="chat-action-tile" onClick={onClick} disabled={disabled} data-active={active || undefined}>
    <Icon aria-hidden="true" /><span>{label}</span>
  </button>;
}

/** A plain action row. */
export function ChatActionRow({ icon: Icon, label, onClick, disabled, destructive }: {
  icon: LucideIcon; label: string; onClick(): void; disabled?: boolean; destructive?: boolean;
}) {
  return <button type="button" className="chat-action-row" onClick={onClick} disabled={disabled} data-destructive={destructive || undefined}>
    <Icon aria-hidden="true" /><span className="chat-action-row-label">{label}</span>
  </button>;
}
