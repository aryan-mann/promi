import type { PluginPageOpened } from "@promi/protocol";
import { describe, expect, it, vi } from "vitest";
import { createPluginPageLifetime } from "./plugin-page-lifetime.js";

function page(letter: string): PluginPageOpened {
  return { path: `/app/sessions/chat/plugin-pages/${letter.repeat(43)}`, accessToken: letter.repeat(43),
    revocation: 0, capabilities: ["scripts", "tools.call"], fingerprint: letter.repeat(64) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("approved plugin page lifetime", () => {
  it("releases replaced authority and requests, while forwarding each explicit approval decision", async () => {
    const first = page("a"), second = page("b"), third = page("c");
    const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
    const close = vi.fn().mockResolvedValue(undefined);
    const lifetime = createPluginPageLifetime({ open, close });
    const initial = await lifetime.open("once");
    expect(initial.signal.aborted).toBe(false);
    const replacement = await lifetime.open("remember");
    expect(initial.signal.aborted).toBe(true);
    initial.close(); // A stale frame cannot retire its replacement.
    expect(replacement.signal.aborted).toBe(false);
    expect(close.mock.calls).toEqual([[first]]);
    lifetime.release();
    expect(replacement.signal.aborted).toBe(true);
    const restored = await lifetime.open(undefined);
    expect(restored.signal.aborted).toBe(false);
    expect(open.mock.calls).toEqual([["once"], ["remember"], [undefined]]);
    lifetime.dispose();
    lifetime.dispose();
    expect(restored.signal.aborted).toBe(true);
    expect(close.mock.calls).toEqual([[first], [second], [third]]);
  });

  it("closes a superseded acquisition that succeeds after the replacement", async () => {
    const slow = deferred<PluginPageOpened>(), fast = deferred<PluginPageOpened>();
    const close = vi.fn().mockResolvedValue(undefined);
    const lifetime = createPluginPageLifetime({
      open: vi.fn().mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise), close,
    });
    const first = lifetime.open("once");
    const rejected = expect(first).rejects.toThrow("closed or replaced");
    const second = lifetime.open("once");
    fast.resolve(page("b"));
    const active = await second;
    slow.resolve(page("a"));
    await rejected;
    expect(close.mock.calls).toEqual([[page("a")]]);
    expect(active.signal.aborted).toBe(false);
    lifetime.dispose();
    expect(close.mock.calls).toEqual([[page("a")], [page("b")]]);
  });

  it("closes late successful approval after owner disposal and refuses further acquisition", async () => {
    const pending = deferred<PluginPageOpened>();
    const open = vi.fn(() => pending.promise), close = vi.fn().mockResolvedValue(undefined);
    const lifetime = createPluginPageLifetime({ open, close });
    const opening = lifetime.open("once");
    const rejected = expect(opening).rejects.toThrow("closed or replaced");
    lifetime.dispose();
    pending.resolve(page("a"));
    await rejected;
    await expect(lifetime.open("remember")).rejects.toThrow("closed");
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledExactlyOnceWith(page("a"));
  });

  it("retiring requests can reentrantly dispose the owner without closing twice or acquiring again", async () => {
    const open = vi.fn().mockResolvedValue(page("a")), close = vi.fn().mockResolvedValue(undefined);
    const lifetime = createPluginPageLifetime({ open, close });
    const active = await lifetime.open("once");
    active.signal.addEventListener("abort", () => lifetime.dispose(), { once: true });
    await expect(lifetime.open("remember")).rejects.toThrow("closed");
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledExactlyOnceWith(page("a"));
  });
});
