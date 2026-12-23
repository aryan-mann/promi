import { canonical } from "@promi/runtime";
import type { Observation, Observer } from "@promi/runtime/native";
import type { NativeSourceGuard } from "../../vault/private-authority.js";

/** Adoption fence only; NOT an alternate host owner or permission engine. */
export class NativeHostActionFence implements NativeSourceGuard {
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;
  private readonly cleanups: (() => void)[] = [];
  private disposed = false;
  constructor(signals: AbortSignal[], private readonly check: () => void) {
    this.signal = AbortSignal.any([this.controller.signal, ...signals]);
    this.signal.addEventListener("abort", this.dispose, { once: true });
    if (this.signal.aborted) this.dispose();
  }
  assertCurrent = () => {
    try { this.signal.throwIfAborted(); this.check(); this.signal.throwIfAborted(); }
    catch { this.dispose(); throw new Error("Original host action authority expired; explicitly retry"); }
  };
  // Called on the native writer's commit line: NO nested Harness reads.
  assertFresh = async () => { this.assertCurrent(); };
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true; this.signal.removeEventListener("abort", this.dispose); this.controller.abort();
    for (const close of this.cleanups.splice(0)) close();
  };
  async observe<T>(attach: (observer: Observer<T>) => Promise<Observation<T> | undefined>, select: (value: T) => unknown) {
    let initial: string | undefined;
    const early: string[] = [];
    const observation = await attach({ advance: call => {
      if (call.kind !== "value" || call.retired) { this.dispose(); return; }
      try {
        const value = canonical(select(call.value));
        if (initial === undefined) { if (early.length === 32) this.dispose(); else early.push(value); }
        else if (initial !== value) this.dispose();
      } catch { this.dispose(); }
    }, end: this.dispose });
    if (!observation) throw new Error("Host action observation unavailable");
    if (this.disposed) { observation.detach(); this.assertCurrent(); }
    this.cleanups.push(() => observation.detach());
    initial = canonical(select(observation.value));
    if (early.some(value => value !== initial)) this.dispose();
    this.assertCurrent();
    return observation.value;
  }
}
