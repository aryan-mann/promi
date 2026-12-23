// UNRUN. Kernel/Core ownership checks using the existing genuine native fixture.
// This is NOT HTTP/built-app acceptance; see native-platform-until.e2e.mjs.
import { describe, expect, it } from "vitest";
import { isProductUntilReady } from "@promi/runtime";
import { context } from "@promi/runtime/native";
import { fixture } from "./native-until-task-authority.fixture.js";

describe("factory-owned product until readiness (UNRUN)", () => {
  it("requires the actual factory, registered evaluator, bound engine and live real task authority", async () => {
    const f = await fixture();
    try {
      expect(f.until.productExecutionReady).toBe(true);
      expect(isProductUntilReady(f.until, f.schedules)).toBe(true);
      expect(isProductUntilReady({ ...f.until, productExecutionReady: true }, f.schedules)).toBe(false);
      expect(isProductUntilReady(f.until.check, f.schedules)).toBe(false);
      expect(() => f.until.bindSchedules(f.schedules, "unregistered")).toThrow("not registered");
      f.authority.close();
      expect(f.until.productExecutionReady).toBe(false);
      expect(isProductUntilReady(f.until, f.schedules)).toBe(false);
    } finally { await f.close(); }
  });
  it("cancels active native work and refuses its unaccepted true result", async () => {
    const f = await fixture(false, undefined, {}, false, false, {
      code: "await tools.audited_read({}); return true;", readResult: "structured-error",
    });
    try {
      f.tick(); await f.waitHook();
      const cancelling = f.cancel(f.task); f.release.resolve(); await cancelling;
      const task = await f.runtime.engine.getTask(f.task, context.BACKGROUND_CONTEXT);
      expect(task?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      expect((await f.schedules.list(f.source.id)).some(item => item.last !== undefined)).toBe(false);
      await expect.poll(() => f.authority.retainedCounts()).toMatchObject({ checks: 0, tasks: 0, observers: 0 });
    } finally { await f.close(); }
  });
  it("runs through the same native open/final-publication handle, never the host-only run callback", async () => {
    const f = await fixture();
    try {
      f.tick(); await f.waitHook();
      expect(f.acquisition).toHaveBeenCalledTimes(1);
      expect(f.workers.length).toBe(1);
      const checkpoint = await f.settled();
      // A false accepted check commits the NEXT real sleeper checkpoint directly
      // in prepare; wait is only the initial transition before the first sleep.
      const nextAt = f.scope().occurrence + 300000;
      expect(checkpoint).toMatchObject({ phase: "prepare", at: nextAt, checks: 1, errors: 0 });
      expect((await f.runtime.engine.getTask(f.task, context.BACKGROUND_CONTEXT))?.state)
        .toMatchObject({ status: "sleeping", until: nextAt });
      expect(f.stats().markers).toBe(0);
      expect(f.stats().inferenceChecks).toBe(0);
      await expect.poll(() => f.authority.retainedCounts()).toMatchObject({ checks: 0, tasks: 0, observers: 0 });
      expect(f.workers[0]!.exited).toBe(true);
      await expect.poll(async () => (await f.runtime.engine.inspect(context.BACKGROUND_CONTEXT)).tasks
        .find(task => task.record.id === f.task)?.state).toMatchObject({ kind: "sleeping", until: nextAt });
    } finally { await f.close(); }
  });
});
