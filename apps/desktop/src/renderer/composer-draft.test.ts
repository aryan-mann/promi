import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  composerDraftStorageKey,
  flushComposerDrafts,
  readComposerDraft,
  saveComposerDraft,
} from "./composer-draft.js";
import { saveDraftsBeforeRefresh } from "./refresh-drafts.js";

function createMemoryStorage() {
  const data = new Map<string, string>();
  const getItem = vi.fn((key: string) => data.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string) => { data.set(key, value); });
  const removeItem = vi.fn((key: string) => { data.delete(key); });
  return { data, getItem, setItem, removeItem };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  flushComposerDrafts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("composer draft storage", () => {
  it("isolates drafts by encoded chat ID", () => {
    expect(composerDraftStorageKey("chat/one")).toBe(
      "promi-composer-draft:chat%2Fone",
    );
    expect(composerDraftStorageKey("chat/one")).not.toBe(
      composerDraftStorageKey("chat/two"),
    );
  });

  it("updates memory synchronously and debounces localStorage writes", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    saveComposerDraft("chat-debounce", "h");
    saveComposerDraft("chat-debounce", "he");
    saveComposerDraft("chat-debounce", "hello");

    expect(readComposerDraft("chat-debounce")).toBe("hello");
    expect(storage.setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(storage.data.get(composerDraftStorageKey("chat-debounce"))).toBe("hello");

    // Clean up draft so subsequent tests don't see it in pendingDrafts.
    saveComposerDraft("chat-debounce", "");
    flushComposerDrafts("chat-debounce");
  });

  it("removes empty drafts immediately in memory and deletes them from storage on flush", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    saveComposerDraft("chat-clear", "unsent text");
    flushComposerDrafts("chat-clear");
    expect(storage.data.get(composerDraftStorageKey("chat-clear"))).toBe("unsent text");

    saveComposerDraft("chat-clear", "");
    expect(readComposerDraft("chat-clear")).toBe("");
    expect(storage.removeItem).not.toHaveBeenCalled();

    flushComposerDrafts("chat-clear");
    expect(storage.removeItem).toHaveBeenCalledWith(composerDraftStorageKey("chat-clear"));
    expect(storage.data.has(composerDraftStorageKey("chat-clear"))).toBe(false);
  });

  it("flushes debounced drafts during explicit refresh and blocks on storage errors", () => {
    const storage = createMemoryStorage();
    storage.setItem.mockImplementation(() => { throw new Error("Quota exceeded"); });
    vi.stubGlobal("localStorage", storage);

    saveComposerDraft("chat-refresh", "keep this");
    expect(() => saveDraftsBeforeRefresh()).toThrow("Quota exceeded");

    // Clearing the draft removes it from pendingDrafts so refresh is no longer blocked.
    storage.setItem.mockImplementation((key: string, value: string) => { storage.data.set(key, value); });
    saveComposerDraft("chat-refresh", "");
    expect(() => saveDraftsBeforeRefresh()).not.toThrow();
  });
});
