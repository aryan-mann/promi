// Genuine pending model-issued approval with unrelated native DATA appends.
// Only native chat/classifier provider outputs are synthetic; no fake assistant.
import { expect, it } from "vitest";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

it("keeps original model-call proof independent of later transcript distance", async () => {
  const f = await fixture({ modelIssued: true });
  const run = await f.startModel();
  const permission = await f.pendingPermission();
  const caller = f.actual();
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  // These are actual unrelated, non-model native entries. The original assistant
  // and generation round remain unchanged, and no new action is authorized.
  await f.conversation.commit(async tx => {
    for (let n = 0; n < 6401; n++) await tx.appendEntry(f.conversation.id, { kind: "test.passive-padding", data: { n } });
  }, bg);
  expect(caller.signal.aborted).toBe(false);
  await f.current.runtime.decide(f.row.id, permission, "allow");
  await run.result;
  await f.conversation.waitForIdle(bg);
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  const entries = await f.conversation.entries({ order: "descending" }, 20, undefined, bg);
  expect(JSON.stringify(entries.items)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.used).not.toContain(caller.id);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
}, 30000);
