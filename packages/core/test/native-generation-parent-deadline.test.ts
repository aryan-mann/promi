// Genuine native generation, independent judge, SQLite and pending permission.
// Only provider responses synthetic. Tests BOTH original 1000ms generation budgets.
import { expect, it } from "vitest";
import { generationWaitFixture, bg } from "./native-generation-toolwait.fixture.js";

it("does not cancel a pending unused tool merely because its accepted generation's original inference deadline passed", async () => {
  const f = await generationWaitFixture();
  const run = await f.startModel();
  const permission = await f.pendingPermission();
  const { generation, caller, assistant } = await f.parent();
  expect(assistant?.byTaskId).toBe(generation.id);
  expect(f.probe.owners.find(o => o.id === generation.id)?.lifetimeMs).toBe(1000);
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  const pendingAt = performance.now();
  await new Promise(resolve => setTimeout(resolve, 1300));
  expect(performance.now() - pendingAt).toBeGreaterThan(1250);
  expect(caller.signal.aborted).toBe(false);
  expect((await f.current.runtime.engine.getTask(generation.id, bg))?.state.status).toBe("waiting");
  await f.current.runtime.decide(f.row.id, permission, "allow");
  expect((await run.result).status).toBe("done");
  await f.conversation.waitForIdle(bg);
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  const entries = await f.conversation.entries({ order: "descending" }, 30, undefined, bg);
  const successor = entries.items.find(e => JSON.stringify(e.model).includes("FRESH_SUCCESSOR_RESPONSE"));
  expect(successor).toBeDefined();
  expect(successor!.byTaskId).not.toBe(generation.id);
}, 15000);
