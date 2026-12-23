import { describe, expect, it } from "vitest";

import { SessionDraftStore, SessionMemoryCache } from "./session-memory-cache.js";

describe("SessionDraftStore", () => {
  it("notifies only the active subscribers for the changed chat draft", () => {
    const drafts = new SessionDraftStore<string>();
    const observed: (string | undefined)[] = [];
    const unsubscribe = drafts.subscribe("chat-a", () => observed.push(drafts.get("chat-a")));
    drafts.set("chat-b", "other attachment");
    drafts.set("chat-a", "reference appeared after switching back");
    drafts.delete("chat-a");
    unsubscribe();
    drafts.set("chat-a", "Not subscribed");
    expect(observed).toEqual(["reference appeared after switching back", undefined]);
  });

  it("keeps user-authored state without silently evicting older sessions", () => {
    const drafts = new SessionDraftStore<string>();
    for (let index = 0; index < 100; index += 1) {
      drafts.set(`chat-${index}`, `draft-${index}`);
    }

    expect(drafts.get("chat-0")).toBe("draft-0");
    expect(drafts.get("chat-99")).toBe("draft-99");
  });
});

describe("SessionMemoryCache", () => {
  it("keeps values isolated by session and evicts the least recently used", () => {
    const cache = new SessionMemoryCache<string>(2);
    cache.set("chat-a", "A");
    cache.set("chat-b", "B");
    expect(cache.get("chat-a")).toBe("A");

    cache.set("chat-c", "C");
    expect(cache.get("chat-b")).toBeUndefined();
    expect(cache.get("chat-a")).toBe("A");
    expect(cache.get("chat-c")).toBe("C");
  });
});
