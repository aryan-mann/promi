import { describe, expect, it } from "vitest";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("lifecycle admission", () => {
  it("holds asynchronous preflight and detached completion, but not an expired context", async () => {
    const gate = new LifecycleGate();
    const setup = deferred();
    const completion = deferred();
    let turn!: Promise<void>;
    let late!: () => Promise<void>;
    const accepted = gate.run(async () => {
      late = () => gate.run(async () => {});
      await setup.promise;
      turn = gate.run(() => completion.promise);
    });
    gate.setPaused(true);
    expect(gate.snapshot()).toEqual({ paused: true, active: 1 });
    await expect(gate.fresh(async () => {})).rejects.toThrow("draining");
    setup.resolve();
    await accepted;
    expect(gate.snapshot().active).toBe(1);
    completion.resolve();
    await turn;
    expect(gate.snapshot()).toEqual({ paused: true, active: 0 });
    await expect(late()).rejects.toThrow("draining");
    gate.setPaused(false);
    await gate.run(async () => {});
    expect(gate.snapshot().active).toBe(0);
  });

  it("rejects fresh child/extension admissions inside a still-running parent", async () => {
    const gate = new LifecycleGate();
    await gate.run(async () => {
      gate.setPaused(true);
      await expect(gate.fresh(async () => {})).rejects.toThrow("draining");
      await gate.run(async () => {}); // already accepted orchestration can settle
      expect(gate.snapshot().active).toBe(1);
    });
    expect(gate.snapshot().active).toBe(0);
  });

  it("revokes inherited asynchronous authority when its owner settles", async () => {
    const gate = new LifecycleGate();
    const fire = deferred();
    let timer!: Promise<void>;
    await gate.run(async () => {
      timer = fire.promise.then(() => gate.run(async () => {}));
    });
    gate.setPaused(true);
    fire.resolve();
    await expect(timer).rejects.toThrow("draining");
    expect(gate.snapshot().active).toBe(0);
  });

  it("counts paused initialization without authorizing autonomous extension inference", async () => {
    const gate = new LifecycleGate();
    gate.setPaused(true);
    const ready = deferred();
    const initialization = gate.track(async () => {
      await gate.run(async () => {
        await expect(gate.fresh(async () => {})).rejects.toThrow("draining");
        await ready.promise;
      });
    });
    expect(gate.snapshot()).toEqual({ paused: true, active: 2 });
    ready.resolve();
    await initialization;
    expect(gate.snapshot()).toEqual({ paused: true, active: 0 });
  });

  it("reports grouped blocker kinds and removes them on release", () => {
    const gate = new LifecycleGate();
    const first = gate.enter("conversation");
    const second = gate.enter("conversation");
    const delegated = gate.enter("delegated work");

    expect(gate.blockers(Date.now() + 100)).toEqual([
      { label: "conversation", active: 2, oldestMs: expect.any(Number) },
      { label: "delegated work", active: 1, oldestMs: expect.any(Number) },
    ]);
    first.release();
    second.release();
    delegated.release();
    expect(gate.blockers()).toEqual([]);
  });

  it("releases failed and explicitly released leases exactly once", async () => {
    const gate = new LifecycleGate();
    const lease = gate.enter();
    lease.release(); lease.release();
    await expect(gate.run(async () => { throw new Error("failed"); })).rejects.toThrow("failed");
    expect(gate.snapshot().active).toBe(0);
  });
});
