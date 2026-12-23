import { describe, expect, it } from "vitest";
import { PresentationController, type PresentationDemand } from "../src/core/transport/presentation-controller.js";
import type { SessionPresentation } from "../src/core/transport/session-presentation.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const closed = new Map<string, ReturnType<typeof deferred<void>>>();
  const captured = new Map<string, SessionPresentation>();
  const released: string[] = [];
  const errors: unknown[] = [];
  let acquireBarrier: Promise<void> | undefined;
  let releaseBarrier: Promise<void> | undefined;
  const controller = new PresentationController("server", {
    async acquire(id): Promise<PresentationDemand<string>> {
      await acquireBarrier;
      let end = closed.get(id);
      if (!end) { end = deferred<void>(); closed.set(id, end); }
      return { runtime: id, closed: end.promise, async release() { released.push(id); await releaseBarrier; } };
    },
    capture: (id, capability) => { captured.set(id, capability); },
    onError: (error) => { errors.push(error); },
  });
  return { controller, closed, captured, released, errors,
    blockAcquire: (barrier?: Promise<void>) => { acquireBarrier = barrier; },
    blockRelease: (barrier?: Promise<void>) => { releaseBarrier = barrier; },
  };
}

describe("presentation ownership (pure product controller)", () => {
  it("moves only the initiator and returns before source retirement; stale cleanup cannot detach target", async () => {
    const a = fixture(), b = fixture();
    const source = await a.controller.select("source");
    await b.controller.select("source");
    const barrier = deferred<void>();
    a.blockRelease(barrier.promise);
    const initiator = a.captured.get("source")!;
    await initiator.attachSession("target");
    expect(a.controller.state.value.attachment?.sessionId).toBe("target");
    expect(b.controller.state.value.attachment?.sessionId).toBe("source");
    expect(() => initiator.assertCurrent()).toThrow("no longer attached");
    a.controller.detach(source.attachment.attachmentId);
    expect(a.controller.state.value.attachment?.sessionId).toBe("target");
    expect(a.released).toEqual(["source"]);
    barrier.resolve();
    await Promise.all([a.controller.close(), b.controller.close()]);
  });

  it("fences native movement after asynchronous acquisition if explicit navigation won", async () => {
    const f = fixture();
    await f.controller.select("source");
    const barrier = deferred<void>();
    f.blockAcquire(barrier.promise);
    const movement = f.captured.get("source")!.attachSession("native");
    f.blockAcquire();
    await f.controller.select("explicit");
    barrier.resolve();
    await expect(movement).rejects.toThrow("no longer attached");
    expect(f.controller.state.value.attachment?.sessionId).toBe("explicit");
    expect(f.released).toContain("native");
    await f.controller.close();
  });

  it("does not put native movement behind an explicit navigation waiting on the native target", async () => {
    const f = fixture();
    await f.controller.select("source");
    const barrier = deferred<void>();
    const navigation = f.controller.select(async () => { await barrier.promise; return "other"; });
    await f.captured.get("source")!.attachSession("target");
    expect(f.controller.state.value.attachment?.sessionId).toBe("target");
    barrier.resolve();
    await navigation;
    await f.controller.close();
  });

  it("publishes newer navigation before a slow acquisition settles and releases the stale demand", async () => {
    const f = fixture();
    await f.controller.select("source");
    const barrier = deferred<void>();
    f.blockAcquire(barrier.promise);
    const stale = f.controller.select("slow");
    const rejected = expect(stale).rejects.toThrow("superseded");
    f.blockAcquire();
    await f.controller.select("latest");
    expect(f.controller.state.value.attachment?.sessionId).toBe("latest");
    barrier.resolve();
    await rejected;
    expect(f.released).toContain("slow");
    expect(f.captured.has("slow")).toBe(false);
    expect(f.controller.state.value.attachment?.sessionId).toBe("latest");
    await f.controller.close();
  });

  it("awaits superseded admitted work on close and never publishes its late result", async () => {
    const f = fixture();
    const barrier = deferred<void>();
    f.blockAcquire(barrier.promise);
    const stale = f.controller.select("slow");
    const rejected = expect(stale).rejects.toThrow("closed");
    f.blockAcquire();
    await f.controller.select("latest");
    let closed = false;
    const closing = f.controller.close().then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    barrier.resolve();
    await rejected;
    await closing;
    expect(f.released).toContain("slow");
    expect(f.controller.state.value.attachment).toBeNull();
  });

  it("runtime closure invalidates exact selection and disconnect rejects an in-flight acquisition", async () => {
    const f = fixture();
    const first = await f.controller.select("source");
    f.closed.get("source")!.resolve();
    await Promise.resolve();
    expect(f.controller.state.value.attachment).toBeNull();
    expect(f.controller.state.value.revision).toBeGreaterThan(first.revision);
    const barrier = deferred<void>();
    f.blockAcquire(barrier.promise);
    const selection = f.controller.select("target");
    await Promise.resolve();
    const closing = f.controller.close();
    barrier.resolve();
    await expect(selection).rejects.toThrow("closed");
    await closing;
    expect(f.released).toContain("target");
  });

  it("call cancellation before commit releases acquisition, not an accepted model operation", async () => {
    const f = fixture();
    const barrier = deferred<void>();
    f.blockAcquire(barrier.promise);
    const abort = new AbortController();
    const selection = f.controller.select("target", abort.signal);
    await Promise.resolve();
    abort.abort(); barrier.resolve();
    await expect(selection).rejects.toThrow();
    expect(f.controller.state.value.attachment).toBeNull();
    expect(f.released).toEqual(["target"]);
    await f.controller.close();
  });
});
