// UNRUN. True LifecycleGate units: actual issued tokens, counts and ALS scopes.
// No native graph, scheduler, judge or private-disposal quiescence claim.
import { expect, it } from "vitest";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it("asserts the exact issued maintenance token without counting that pause as work", () => {
  const gate = new LifecycleGate(), lease = gate.pauseMaintenance();
  expect(gate.snapshot()).toEqual({ paused: true, active: 0 });
  expect(() => lease.assertHeld()).not.toThrow();
  expect(() => lease.assertDrained()).not.toThrow();
  expect(() => gate.enter()).toThrow(/applying a plugin change/);
  lease.release(); lease.release();
  expect(gate.accepting).toBe(true);
  expect(() => lease.assertHeld()).toThrow(/ended/);
  expect(() => lease.assertDrained()).toThrow(/ended/);
});

it("cannot renew a released token using manual pause, another lease or a foreign gate", () => {
  const gate = new LifecycleGate(), foreign = new LifecycleGate();
  const expired = gate.pauseMaintenance(); expired.release();
  gate.setPaused(true);
  const replacement = gate.pauseMaintenance(), other = foreign.pauseMaintenance();
  expect(() => expired.assertHeld()).toThrow(/ended/);
  expect(() => expired.assertDrained.call(other)).toThrow(/ended/);
  expect(() => replacement.assertHeld()).not.toThrow();
  expect(() => other.assertDrained()).not.toThrow();
  replacement.release();
  expect(gate.accepting).toBe(false); // the independent supervisor bit is still set
  gate.setPaused(false); expect(gate.accepting).toBe(true);
  expect(foreign.accepting).toBe(false); other.release();
});

it("assertRetained ignores transient pauses while new admissions remain blocked", () => {
  const gate = new LifecycleGate();
  gate.setPaused(true);
  const first = gate.pauseMaintenance(), second = gate.pauseMaintenance();
  expect(() => gate.assertRetained()).not.toThrow();
  expect(() => gate.assertAdmission()).toThrow(/draining/);
  expect(() => first.assertDrained()).not.toThrow();
  first.release(); gate.setPaused(false);
  expect(gate.accepting).toBe(false);
  expect(() => gate.assertRetained()).not.toThrow();
  second.assertHeld(); second.release();
  expect(gate.accepting).toBe(true);
});

it("assertDrained includes admitted asynchronous setup and nested owned continuation", async () => {
  const gate = new LifecycleGate(), admitted = gate.enter("original setup"), pause = gate.pauseMaintenance();
  const entered = latch(), finish = latch();
  const work = admitted.run(async () => {
    await Promise.resolve();
    const child = gate.continue("already-owned continuation");
    try {
      entered.resolve(); await finish.promise;
      expect(gate.snapshot().active).toBe(2);
    } finally { child.release(); }
  });
  try {
    await entered.promise;
    pause.assertHeld();
    expect(() => pause.assertDrained()).toThrow(/still draining/);
    expect(gate.blockers().map(row => row.label).sort()).toEqual(["already-owned continuation", "original setup"]);
    finish.resolve(); await work;
    expect(gate.snapshot().active).toBe(1);
    expect(() => pause.assertDrained()).toThrow(/still draining/);
  } finally { finish.resolve(); await work; admitted.release(); }
  pause.assertDrained(); pause.release();
});

it("counts cleanup tracking during a maintenance hold and never treats a prior zero as permanent", async () => {
  const gate = new LifecycleGate(), pause = gate.pauseMaintenance();
  pause.assertDrained();
  const entered = latch(), finish = latch();
  const cleanup = gate.track(async () => {
    entered.resolve(); await finish.promise;
  }, "private owner cleanup");
  try {
    await entered.promise;
    expect(gate.snapshot().active).toBe(1);
    pause.assertHeld(); expect(() => pause.assertDrained()).toThrow(/still draining/);
  } finally { finish.resolve(); await cleanup; }
  expect(gate.snapshot().active).toBe(0);
  pause.assertDrained(); pause.release();
});

it("balances tracked cleanup on rejection while preserving another owner's pause", async () => {
  const gate = new LifecycleGate(), first = gate.pauseMaintenance(), second = gate.pauseMaintenance();
  await expect(gate.track(async () => {
    expect(gate.snapshot().active).toBe(1);
    expect(() => first.assertDrained()).toThrow(/still draining/);
    throw new Error("cleanup failed");
  }, "failing cleanup")).rejects.toThrow("cleanup failed");
  first.assertDrained(); first.release();
  expect(gate.accepting).toBe(false); second.assertDrained(); second.release();
  expect(gate.accepting).toBe(true);
});

it("close is monotonic and expires held assertions even after all work drains", () => {
  const gate = new LifecycleGate(), original = gate.pauseMaintenance();
  original.assertDrained(); gate.close(); gate.close();
  gate.setPaused(false); original.release();
  gate.setPaused(true); gate.setPaused(false);
  expect(gate.snapshot()).toEqual({ paused: true, active: 0 });
  expect(gate.accepting).toBe(false);
  expect(() => gate.assertRetained()).toThrow(/closed/);
  expect(() => gate.assertAdmission()).toThrow(/closed/);
  expect(() => original.assertHeld()).toThrow(/closed/);
  expect(() => original.assertDrained()).toThrow(/closed/);
  expect(() => gate.pauseMaintenance()).toThrow(/closed/);
  expect(() => gate.enter()).toThrow(/closed/);
});

it("close does not erase admitted work or prevent its genuine tracked cleanup", async () => {
  const gate = new LifecycleGate(), admitted = gate.enter("accepted setup"), pause = gate.pauseMaintenance();
  try {
    await admitted.run(async () => {
      gate.close();
      expect(gate.snapshot().active).toBe(1);
      expect(() => gate.continue("not cleanup")).toThrow(/closed/);
      await expect(gate.run(async () => {}, "not cleanup")).rejects.toThrow(/closed/);
      await gate.track(async () => {
        expect(gate.snapshot().active).toBe(2);
        expect(() => gate.assertRetained()).toThrow(/closed/);
        expect(() => pause.assertDrained()).toThrow(/closed/);
        await Promise.resolve();
      }, "accepted resource cleanup");
      expect(gate.snapshot().active).toBe(1);
    });
  } finally { admitted.release(); pause.release(); }
  expect(gate.snapshot()).toEqual({ paused: true, active: 0 });
  // Disposal may finish after host retirement; track still owns an actual count/finally.
  await gate.track(async () => { expect(gate.snapshot().active).toBe(1); }, "late disposal");
  expect(gate.snapshot().active).toBe(0);
  await expect(gate.fresh(async () => {})).rejects.toThrow(/closed/);
});

it("does not let an expired admitted ALS scope inherit permission during maintenance", async () => {
  const gate = new LifecycleGate(), admitted = gate.enter(), resume = latch();
  const oldContext = admitted.run(async () => {
    await resume.promise;
    expect(() => gate.continue()).toThrow(/applying a plugin change/);
    await expect(gate.run(async () => {})).rejects.toThrow(/applying a plugin change/);
  });
  admitted.release();
  const pause = gate.pauseMaintenance();
  try { resume.resolve(); await oldContext; pause.assertDrained(); }
  finally { pause.release(); }
});
