import type { PendingWorkItem } from "@promi/protocol";

export type PendingMessage = Extract<PendingWorkItem, { kind: "message" }>;

export function canEditPendingMessage(item: PendingWorkItem | undefined): item is PendingMessage {
  return item?.kind === "message" && item.status === "queued" && item.canEdit === true;
}

/** The draft is kept even when live delivery or another editor wins the race. */
export function queuedMessageEditConflict(initial: PendingMessage, current: PendingWorkItem | undefined): string | undefined {
  if (!current || current.id !== initial.id) return "This message is no longer pending. You can copy your edit before closing.";
  if (!canEditPendingMessage(current)) return "This message can no longer be edited. You can copy your edit before closing.";
  if (current.text !== initial.text) return "This message changed elsewhere. Copy your edit, then reopen to use the latest version.";
  return undefined;
}
