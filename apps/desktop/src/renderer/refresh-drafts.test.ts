import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SessionDraftStore } from "./session-memory-cache.js";
import { registerRefreshDraftSaver, saveDraftsBeforeRefresh } from "./refresh-drafts.js";

afterEach(() => vi.unstubAllGlobals());

describe("explicit update draft safety", () => {
  it("round-trips attachments for multiple chats and does not restore a sent draft", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
    });
    const schema = z.array(z.object({ name: z.string(), data: z.string() }));
    const options = { key: "attachments", parse: (value: unknown) => schema.parse(value) };
    const drafts = new SessionDraftStore(options);
    drafts.set("a", [{ name: "diagram.png", data: "aGVsbG8=" }]);
    drafts.set("b", [{ name: "notes.txt", data: "notes" }]);
    drafts.saveForRefresh();
    const restored = new SessionDraftStore(options);
    expect(restored.get("a")).toEqual(drafts.get("a"));
    expect(restored.get("b")).toEqual(drafts.get("b"));
    restored.delete("a");
    expect(new SessionDraftStore(options).get("a")).toBeUndefined();
  });
  it("blocks explicit refresh on storage failure while allowing ordinary draft editing", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => { throw new Error("Storage is full"); },
    });
    const drafts = new SessionDraftStore({ key: "attachments", parse: (value) => z.string().parse(value) });
    expect(() => drafts.set("chat", "unsent image")).not.toThrow();
    const unregister = registerRefreshDraftSaver(() => drafts.saveForRefresh());
    try { expect(saveDraftsBeforeRefresh).toThrow("Storage is full"); }
    finally { unregister(); }
    expect(drafts.get("chat")).toBe("unsent image");
  });
  it("flushes mounted owners before permitting an explicit refresh", () => {
    const save = vi.fn();
    const unregister = registerRefreshDraftSaver(save);
    try { saveDraftsBeforeRefresh(); expect(save).toHaveBeenCalledOnce(); }
    finally { unregister(); }
  });
});
