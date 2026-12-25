import { messagePreviewParts, type PendingWorkItem } from "@promi/protocol";

export type PendingMessage = Extract<PendingWorkItem, { kind: "message" }>;

export type QueuedEditPart =
  | { kind: "text" | "separator" | "note"; value: string }
  | { kind: "context" | "template"; value: string; label: string };

/** Keep boundary newlines out of the textarea: editing must not merge or normalize hidden blocks. */
export function queuedEditParts(text: string): QueuedEditPart[] {
  const source = messagePreviewParts(text);
  const parts: QueuedEditPart[] = [];
  for (const part of source) {
    if (part.kind !== "text" || source.length === 1) {
      parts.push(part);
      continue;
    }
    const { value } = part;
    if (!value.trim()) {
      parts.push({ kind: "separator", value });
      continue;
    }
    const before = /^[\r\n]*/u.exec(value)?.[0] ?? "";
    const after = /(?<![\r\n])[\r\n]+$/u.exec(value)?.[0] ?? "";
    if (before) parts.push({ kind: "separator", value: before });
    parts.push({ kind: "text", value: value.slice(before.length, value.length - after.length) });
    if (after) parts.push({ kind: "separator", value: after });
  }
  if (!parts.some(part => part.kind === "template" || part.kind === "text")) {
    parts.push({ kind: "note", value: "" });
  }
  return parts;
}

export function queuedEditText(parts: readonly QueuedEditPart[]): string {
  return parts.map(part => part.kind === "note" && part.value ? `\n\n${part.value}` : part.value).join("");
}

export function canEditPendingMessage(item: PendingWorkItem | undefined): item is PendingMessage {
  return item?.kind === "message" && item.status === "queued" && item.canEdit === true;
}

/** The draft is kept even when live delivery or another editor wins the race. */
export function queuedMessageEditConflict(initial: PendingMessage, current: PendingWorkItem | undefined): string | undefined {
  if (!current || current.id !== initial.id) return "This message is no longer pending. You can copy your edit before closing.";
  if (!canEditPendingMessage(current)) return "This message can no longer be edited. You can copy your edit before closing.";
  if (current.text !== initial.text || current.imageCount !== initial.imageCount) {
    return "This message changed elsewhere. Copy your edit, then reopen to use the latest version.";
  }
  return undefined;
}
