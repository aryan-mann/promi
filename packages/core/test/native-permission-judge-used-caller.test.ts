// UNRUN. Real native caller first use, not a substituted scope/clock/marker.
import { expect, it } from "vitest";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

it("does not extend or renew an actually used caller scope after an independent judge completed", async () => {
  const f = await fixture({ choice: "allow", useCaller: true, pauseAfter: true });
  const run = await f.start(); await f.after.promise;
  const caller = f.actual();
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: true });
  expect(f.used).toHaveLength(2); expect(f.used[1]).toBe(caller.id);
  const retiredJudge = f.factory.find(o => o.id === f.used[0])!;
  expect(retiredJudge.models).not.toBe(caller.models); expect(retiredJudge.signal.aborted).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(caller.signal.aborted).toBe(true);
  f.finish.resolve();
  expect(JSON.stringify((await run.result).state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().classifications).toBe(2);
  expect(() => f.current.privateAuthority.assertTask(caller.id, caller.models)).toThrow();
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});
