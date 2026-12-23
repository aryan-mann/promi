import { z } from "zod";

import { registerRefreshDraftSaver } from "../refresh-drafts.js";
import { SessionDraftStore } from "../session-memory-cache.js";

export function documentDraftKey(sessionId: string, path: string): string {
  return `${sessionId}\u0000${path}`;
}

const draftSchema = z.object({
  baseRevision: z.string(),
  baseContent: z.string(),
  content: z.string(),
});

type Draft = z.infer<typeof draftSchema>;
export type DocumentKind = "text" | "markdown" | "table";
export type DocumentEdit = Readonly<Draft> & { readonly saving?: boolean; readonly error?: string };

// One live draft per chat/path, including while a save outlives the view that started it.
// Session storage is only a checkpoint, never written on every keystroke. Keep the existing
// recovery keys and formats, and never persist ordinary text drafts.
const live = new SessionDraftStore<DocumentEdit>();
const recovery = {
  markdown: new SessionDraftStore({ key: "promi-canvas-markdown-drafts", parse: (value) => draftSchema.parse(value) }),
  table: new SessionDraftStore({ key: "promi-canvas-table-drafts", parse: (value) => draftSchema.parse(value) }),
};
const outstanding = new Map<string, keyof typeof recovery>();
const needsFlush = new Set<SessionDraftStore<Draft>>();

function removeCheckpoint(key: string, except?: SessionDraftStore<Draft>): void {
  for (const store of Object.values(recovery)) {
    if (store === except || !store.get(key)) continue;
    needsFlush.add(store);
    store.delete(key);
  }
}

export const documentDrafts = {
  get(key: string): DocumentEdit | undefined {
    return live.get(key) ?? recovery.markdown.get(key) ?? recovery.table.get(key);
  },

  subscribe(key: string, listener: () => void): () => void {
    const subscriptions = [live, ...Object.values(recovery)].map((store) => store.subscribe(key, listener));
    return () => subscriptions.forEach((unsubscribe) => unsubscribe());
  },

  set(key: string, kind: DocumentKind, edit: DocumentEdit | undefined): void {
    if (!edit) {
      outstanding.delete(key);
      removeCheckpoint(key);
      live.delete(key);
      return;
    }
    if (kind === "text") outstanding.delete(key);
    else outstanding.set(key, kind);
    live.set(key, edit);
    if (kind === "text") removeCheckpoint(key);
  },

  checkpoint(key: string): void {
    const kind = outstanding.get(key);
    const edit = live.get(key);
    if (!kind || !edit) return;
    const { baseRevision, baseContent, content } = edit;
    if (kind === "table" && baseContent.length + content.length > 1024 * 1024) {
      removeCheckpoint(key);
      return; // Memory only: never evict it or restore an older persisted copy.
    }
    const store = recovery[kind];
    needsFlush.add(store);
    store.set(key, { baseRevision, baseContent, content });
    removeCheckpoint(key, store);
    outstanding.delete(key);
  },
};

registerRefreshDraftSaver(() => {
  for (const key of outstanding.keys()) documentDrafts.checkpoint(key);
  const count = outstanding.size;
  if (count) {
    throw new Error(count === 1
      ? "A large table has unsaved edits that cannot be kept across a refresh. Save or discard them first."
      : `${count} large tables have unsaved edits that cannot be kept across a refresh. Save or discard them first.`);
  }
  // A best-effort checkpoint may have hit the browser quota; fail the refresh in that case.
  for (const store of needsFlush) store.saveForRefresh();
  needsFlush.clear();
});
