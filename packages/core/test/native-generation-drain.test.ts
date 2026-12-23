// ALL UNRUN. Actual native afterRun children, close/reopen and Stop, no fake APIs.
import { expect, it } from "vitest";
import { context, defineTask, defineExtension, runEndTask } from "@promi/runtime/native";
import { admissionFixture, bg, gate } from "./native-generation-admission.fixture.js";

it.each([false, true])("accepted answer drains actual afterRun child without inference recovery (legacy=%s)", async legacy => {
  const entered = gate(), release = gate();
  const Drain = defineTask<null, { phase: "wait" }, null>({ name: "test.native-accepted-drain", version: 1, initial: () => ({ phase: "wait" }),
    phases: { wait: async (_t, runtime, ctx) => {
      entered.resolve(); await context.awaitWithContext(release.promise, ctx);
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
    } }, abort: (_t, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  const f = await admissionFixture({ hooks: { afterRun() { return { tasks: [runEndTask(Drain, null)] }; } } });
  f.registry.install(defineExtension({ name: "test.native-drain-child", tasks: [Drain] }));
  try {
    const run = await f.start(); expect((await run.result).status).toBe("done"); await entered.promise;
    const generation = await f.generation();
    expect(generation.state.status).toBe("waiting");
    expect(generation.modelOperation?.accepted?.kind).toBe("answer");
    expect(f.originalOwner().owner.signal.aborted).toBe(true);
    await f.current.close();
    if (legacy) await f.rewriteClosedTask(generation.id, record => ({ ...record, modelOperation: { used: true } }));
    await f.reopen(); f.current.harness.resume(); release.resolve(); await f.current.conversation.waitForIdle(bg);
    expect(f.owners.filter(o => o.input.taskId === generation.id)).toHaveLength(1);
    expect(f.owners.filter(o => o.input.purpose === "generation")).toHaveLength(1);
    const ended = await f.current.harness.getTask(generation.id, bg);
    if (ended?.state.status !== "terminal") throw new Error("Native DATA drain did not settle");
    expect(ended.state.outcome.status).toBe("completed");
  } finally { release.resolve(); }
}, 15000);

it("native Stop aborts and joins accepted afterRun drain children", async () => {
  const entered = gate(), release = gate();
  const Drain = defineTask<null, { phase: "wait" }, null>({ name: "test.native-stopped-drain", version: 1, initial: () => ({ phase: "wait" }),
    phases: { wait: async (_t, runtime, ctx) => {
      entered.resolve(); await context.awaitWithContext(release.promise, ctx);
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
    } }, abort: (_t, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  const f = await admissionFixture({ hooks: { afterRun() { return { tasks: [runEndTask(Drain, null)] }; } } });
  f.registry.install(defineExtension({ name: "test.native-stopped-drain-child", tasks: [Drain] }));
  try {
    const run = await f.start(); await run.result; await entered.promise;
    const generation = await f.generation();
    await f.current.conversation.abort(bg); await f.current.conversation.waitForIdle(bg);
    expect(f.owners.filter(o => o.input.taskId === generation.id)).toHaveLength(1);
    expect(f.owners.every(o => o.owner.signal.aborted)).toBe(true);
    expect(Reflect.get(Reflect.get(f.current.harness, "modelOperations"), "sizes")).toEqual({ slots: 0, accepted: 0, denied: 0, pending: 0, recovered: 0 });
  } finally { release.resolve(); }
}, 15000);
