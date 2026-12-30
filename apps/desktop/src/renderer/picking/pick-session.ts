import { useCallback, useEffect, useSyncExternalStore } from "react";
import { SessionDraftStore } from "../session-memory-cache.js";
import { MAX_PICKS, removePicks, restorePick, savePick, type DraftPick, type Excerpt } from "./picks.js";

// One selection across the composer, reply and all previews of this chat. A preview owns
// a unique handle, not a path: opening the same file twice must not activate both frames.
export type PickMode = "reply" | symbol;
export interface PickEdit {
  readonly key: string;
  readonly source: string;
  readonly choices: readonly Excerpt[];
  readonly index: number;
  readonly comment: string;
  readonly existing?: DraftPick;
}
interface Picking {
  readonly mode?: PickMode;
  readonly edit?: PickEdit;
  readonly warning?: string;
  readonly removed?: { pick: DraftPick; index: number };
}
const idle: Picking = {};
const sessions = new SessionDraftStore<Picking>();
export const selection = (id: string) => sessions.get(id) ?? idle;
export function usePicking(id: string | undefined, select: (state: Picking) => boolean): boolean;
export function usePicking(id: string | undefined): Picking;
export function usePicking(id: string | undefined, select?: (state: Picking) => boolean) {
  return useSyncExternalStore(
    useCallback(listener => id ? sessions.subscribe(id, listener) : () => {}, [id]),
    () => {
      const state = id ? selection(id) : idle;
      return select ? select(state) : state;
    },
    () => select ? select(idle) : idle,
  );
}

export function detachPreview(id: string) {
  const current = selection(id);
  sessions.set(id, { ...current, mode: undefined, edit: canLeavePick(id, false) ? undefined : current.edit });
}
export function clearPicking(id: string) { sessions.delete(id); }

// Switching between the inline and portalled composers must not dismiss Undo.
export function usePickingLifetime(sessionId: string | undefined) {
  useEffect(() => () => { if (sessionId) clearPicking(sessionId); }, [sessionId]);
}

export function cancelEdit(id: string) {
  sessions.set(id, { ...selection(id), edit: undefined, warning: undefined });
}
export function updateEdit(id: string, edit: PickEdit, update: Partial<Pick<PickEdit, "comment" | "index">>) {
  const current = selection(id);
  if (current.edit !== edit) return;
  sessions.set(id, { ...current, edit: { ...edit, ...update }, warning: undefined });
}
export function canLeavePick(id: string, warn = true) {
  const current = selection(id);
  const edit = current.edit;
  if (!edit || (edit.comment === (edit.existing?.comment ?? "") && edit.index === 0)) return true;
  if (warn) sessions.set(id, { ...current, warning: "Save this note first, or press Escape to cancel." });
  return false;
}
export function setPickMode(id: string, mode?: PickMode) {
  if (!canLeavePick(id)) return;
  sessions.set(id, { mode, removed: selection(id).removed });
}
export function openPick(id: string, source: string, choices: readonly Excerpt[], existing?: DraftPick) {
  if (!choices.length || !canLeavePick(id)) return;
  const edit: PickEdit = { key: crypto.randomUUID(), source, choices, existing, comment: existing?.comment ?? "", index: 0 };
  sessions.set(id, { ...selection(id), edit, warning: undefined });
}
export function editPick(id: string, pick: DraftPick) {
  if (!canLeavePick(id)) return;
  // The composer can always reopen a snapshot, even when the document is no longer open.
  setPickMode(id, pick.source.startsWith("Assistant reply ") ? "reply" : undefined);
  openPick(id, pick.source, [pick], pick);
}
export function confirmPick(id: string, edit: PickEdit) {
  const selected = edit.choices[edit.index];
  const current = selection(id);
  if (!selected || current.edit !== edit) return;
  const pick = { ...selected, source: edit.source, id: edit.existing?.id ?? edit.key, comment: edit.comment.trim() };
  if (savePick(id, pick, Boolean(edit.existing))) sessions.set(id, { mode: current.mode });
  else sessions.set(id, { ...current, warning: edit.existing ? "That pick is no longer in the draft." : `Remove a pick first. You can attach up to ${MAX_PICKS}.` });
}
export function discardPick(id: string, pick: DraftPick, index: number) {
  const current = selection(id);
  removePicks(id, [pick]);
  sessions.set(id, { ...current, ...(current.edit?.existing === pick ? { edit: undefined, warning: undefined } : {}), removed: { pick, index } });
}
export function undoRemove(id: string) {
  const current = selection(id);
  const removed = current.removed;
  if (removed && restorePick(id, removed.pick, removed.index)) sessions.set(id, { ...current, removed: undefined });
}
