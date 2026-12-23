import type { SessionImage } from "@promi/protocol";
import { registerRefreshDraftSaver } from "./refresh-drafts.js";

const DRAFT_PERSIST_DEBOUNCE_MS = 250;

const pendingDrafts = new Map<string, string>();
const dirtySessions = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function writeDraftToStorage(sessionId: string, text: string): void {
  const key = composerDraftStorageKey(sessionId);
  if (text.length === 0) localStorage.removeItem(key);
  else localStorage.setItem(key, text);
}

function clearFlushTimer(): void {
  if (flushTimer === undefined) return;
  clearTimeout(flushTimer);
  flushTimer = undefined;
}

function scheduleFlush(): void {
  clearFlushTimer();
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    flushComposerDrafts();
  }, DRAFT_PERSIST_DEBOUNCE_MS);
}

/** Synchronously persist debounced composer drafts to localStorage. */
export function flushComposerDrafts(sessionId?: string): void {
  if (sessionId !== undefined) {
    if (!dirtySessions.has(sessionId)) return;
    dirtySessions.delete(sessionId);
    if (dirtySessions.size === 0) clearFlushTimer();
    try {
      writeDraftToStorage(sessionId, pendingDrafts.get(sessionId) ?? "");
    } catch {
      // Draft persistence should never prevent typing or switching chats.
    }
    return;
  }
  clearFlushTimer();
  if (dirtySessions.size === 0) return;
  for (const id of dirtySessions) {
    try {
      writeDraftToStorage(id, pendingDrafts.get(id) ?? "");
    } catch {
      // Draft persistence should never prevent typing or page unload.
    }
  }
  dirtySessions.clear();
}

registerRefreshDraftSaver(() => {
  clearFlushTimer();
  const sessionIds = new Set<string>([...pendingDrafts.keys(), ...dirtySessions]);
  for (const sessionId of sessionIds) {
    saveComposerDraftForRefresh(sessionId, pendingDrafts.get(sessionId) ?? "");
  }
  dirtySessions.clear();
});

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    flushComposerDrafts();
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushComposerDrafts();
  });
}

export interface ComposerDraft {
  readonly id: number;
  readonly text: string;
  readonly images?: readonly SessionImage[];
  readonly mode?: "replace" | "append";
}

export function applyComposerDraft(current: string, draft: ComposerDraft): string {
  return draft.mode === "append" && current.trim()
    ? `${current}\n\n${draft.text}`
    : draft.text;
}

const COMPOSER_DRAFT_PREFIX = "promi-composer-draft:";

export function composerDraftStorageKey(sessionId: string): string {
  return `${COMPOSER_DRAFT_PREFIX}${encodeURIComponent(sessionId)}`;
}

export function readComposerDraft(sessionId: string | undefined): string {
  if (!sessionId) return "";
  const inMemory = pendingDrafts.get(sessionId);
  if (inMemory !== undefined) return inMemory;
  if (dirtySessions.has(sessionId)) return "";
  try {
    return localStorage.getItem(composerDraftStorageKey(sessionId)) ?? "";
  } catch {
    return "";
  }
}

export function saveComposerDraft(
  sessionId: string | undefined,
  text: string,
): void {
  if (!sessionId) return;
  if (text.length === 0) pendingDrafts.delete(sessionId);
  else pendingDrafts.set(sessionId, text);
  dirtySessions.add(sessionId);
  scheduleFlush();
}

/** Used only by explicit refresh: unlike background saves, failure must stop navigation. */
export function saveComposerDraftForRefresh(sessionId: string | undefined, text: string): void {
  if (!sessionId) {
    if (text) throw new Error("Copy this draft before loading the update.");
    return;
  }
  writeDraftToStorage(sessionId, text);
  if (text.length === 0) pendingDrafts.delete(sessionId);
  else pendingDrafts.set(sessionId, text);
  dirtySessions.delete(sessionId);
  if (dirtySessions.size === 0) clearFlushTimer();
}
