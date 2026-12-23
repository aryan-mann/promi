// UNRUN. Real native tasks/storage/timers; isolated metadata retry protocol, not
// product maintenance-lease/HTTP acceptance. No clock or interval substitution.
import { describe, expect, it } from "vitest";
import { PromiRuntime } from "../src/index";
import { context, defineExtension, defineTask, MemoryStorage } from "../src/native";
import { createModels } from "../src/models";
import { retryScheduleMaintenance } from "../src/schedule-maintenance-retry";
import { scheduleMaintenancePending } from "../src/until-admission-retry";
const bg = context.BACKGROUND_CONTEXT;
const done = { status: "terminal", outcome: { status: "completed", result: null } } as const;
const aborted = { status: "terminal", outcome: { status: "aborted" } } as const;
type State = { phase: "metadata"; checks: number; errors: number; acceptance: string };

describe("nominal schedule maintenance retry (UNRUN)", () => {
  it.each([false, true])("only branded maintenance retries, retaining original checkpoint; ordinary busy=%s", async ordinaryBusy => {
    let held = true, calls = 0;
    const Task = defineTask<null, State, null>({ name: "test.compiled-metadata-retry", version: 1,
      initial: () => ({ phase: "metadata", checks: 2, errors: 0, acceptance: "same-native-occurrence" }),
      phases: { metadata: (t, r, ctx) => retryScheduleMaintenance(r, t.state.checkpoint, ctx, async () => {
        calls++;
        if (held) {
          if (ordinaryBusy) throw new Error("busy");
          scheduleMaintenancePending();
        }
        await r.commit(() => done, ctx);
      }) }, abort: (_t, r, ctx) => r.commit(() => aborted, ctx),
    });
    const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(),
      extensions: [defineExtension({ name: "test.metadata-retry", tasks: [Task] })],
      policy: () => ({ kind: "deny", revision: "unit-no-tools" }),
    });
    try {
      const c = await runtime.create("metadata-unit");
      const id = await runtime.engine.commit(tx => tx.createTask(Task, null, {
        conversationId: c.id, ownership: { kind: "conversation" }, background: true,
      }), bg);
      runtime.resume();
      if (ordinaryBusy) {
        const ended = await runtime.engine.waitForTask(id, bg);
        expect(ended.state.outcome.status).not.toBe("completed"); expect(calls).toBe(1);
      } else {
        await expect.poll(async () => (await runtime.engine.getTask(id, bg))?.state.status).toBe("sleeping");
        expect((await runtime.engine.getTask(id, bg))?.state.checkpoint).toEqual({ phase: "metadata", checks: 2, errors: 0, acceptance: "same-native-occurrence" });
        held = false;
        const ended = await runtime.engine.waitForTask(id, bg);
        expect(ended.state.outcome.status).toBe("completed"); expect(calls).toBe(2);
      }
    } finally { await runtime.close(); }
  });
});
