import type { SessionSnapshot } from "@promi/protocol";
import type { ChatLease, ChatRuntime, ChatService } from "../chats/runtime.js";
import { AppError } from "./errors.js";
import { measurePerformance, performanceMetrics } from "../lifecycle/performance.js";
import { ChordStateMirror } from "./chord-state.js";

/** Shares the existing product lease. It is not a second runtime cache or writer owner. */
export class RuntimeDemandRegistry<R extends ChatRuntime> {
  private readonly entries = new Map<string, { lease: ChatLease<R>; state: ChordStateMirror<SessionSnapshot>; count: number; retired: boolean }>();
  private readonly tails = new Map<string, Promise<void>>();
  private closed = false;
  constructor(private readonly service: ChatService<R>, private readonly onError: (error: unknown) => void) {}

  async acquire(id: string) {
    // Must remain outside serialization: a native transaction acquires its own target via ALS.
    await measurePerformance("runtime.claim", () => this.service.awaitNativeObservation ? this.service.awaitNativeObservation(id) : this.service.awaitNativeTarget(id));
    return this.transition(id, async () => {
      if (this.closed) throw new AppError("invalid_request", "Chat server is closed");
      let entry = this.entries.get(id);
      if (entry?.lease.runtime.isDisposed) {
        this.entries.delete(id);
        entry.retired = true;
        entry.state.close();
        await entry.lease.release();
        entry = undefined;
      }
      if (!entry) {
        const lease = await this.service.openSession(id);
        if (this.closed || lease.runtime.isDisposed) {
          await lease.release();
          throw new AppError("not_found", "Conversation is closed");
        }
        try {
          entry = { lease, state: new ChordStateMirror(lease.runtime.state, this.onError), count: 0, retired: false };
          this.entries.set(id, entry);
        } catch (error) {
          await lease.release();
          throw error;
        }
      }
      const owned = entry;
      owned.count++;
      let released = false;
      return {
        runtime: { agent: owned.lease.runtime, state: owned.state },
        closed: owned.lease.runtime.closed,
        release: () => this.transition(id, async () => {
          if (released) return;
          released = true;
          if (--owned.count !== 0 || owned.retired) return;
          owned.retired = true;
          if (this.entries.get(id) === owned) this.entries.delete(id);
          owned.state.close();
          await owned.lease.release();
        }),
      };
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(this.tails.values());
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const entry of entries) { entry.retired = true; entry.state.close(); }
    await Promise.all(entries.map((entry) => entry.lease.release()));
  }
  private transition<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const queuedAt = performance.now();
    const result = (this.tails.get(id) ?? Promise.resolve()).then(() => {
      performanceMetrics.record("runtime.queue", performance.now() - queuedAt);
      return operation();
    });
    const tail = result.then(() => {}, () => {});
    this.tails.set(id, tail);
    void tail.then(() => { if (this.tails.get(id) === tail) this.tails.delete(id); });
    return result;
  }
}
export type RuntimeDemand<R extends ChatRuntime = ChatRuntime> = Awaited<ReturnType<RuntimeDemandRegistry<R>["acquire"]>>;
