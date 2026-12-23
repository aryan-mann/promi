import { expect, it } from "vitest";
import { isNativeCoreRecoveryTool } from "@promi/runtime";
import type { GenerationWaitProbe } from "./native-generation-toolwait.fixture.js";
import { answer, bg, bridgeFor, dialog, fixture, receipt, settled } from "./native-permission-attempts.fixture.js";

it("classifies only the reviewed raw core subset; names alone are not authority", () => {
  for (const name of ["read", "write", "edit", "ls", "bash", "threads"]) expect(isNativeCoreRecoveryTool(name)).toBe(true);
  for (const name of ["settings", "notify", "this_thread", "classify", "ask_questions", "automations", "subagents", "app", "codemode"]) expect(isNativeCoreRecoveryTool(name)).toBe(false);
});

for (const toolName of ["settings", "notify", "this_thread", "classify"]) {
  it(`refuses cold ${toolName} before a new dialog or dispatch`, async () => {
    // Genuine native generated calls/Models/root/policy/SQLite. The registered test
    // body is harmless: this is an exclusion-boundary component test, NOT Vault,
    // organization/configuration/private-product integration acceptance.
    const generationWait: GenerationWaitProbe = { owners: [], events: [] };
    const f = await fixture({ recoveryV2: true, modelIssued: true, toolName, generationWait });
    const first = bridgeFor(f), run = await f.startModel(); void run.result.catch(() => undefined);
    const initialDialog = await dialog(first.interactions), initial = await receipt(f, await f.pendingPermission());
    const caller = f.actual();
    expect(initial.tool).toBe(toolName);
    expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
    first.close(); await f.reopenAll();
    expect(() => answer(first.interactions, initialDialog.id, true)).toThrow();
    const current = bridgeFor(f); f.current.runtime.resume();
    const ended = await settled(f, caller.id);
    expect(ended.state.outcome.status).toBe("aborted");
    expect(f.policyDecisions.some(decision => decision.phase === "initial" && decision.kind === "deny" && decision.reason?.includes("Recovery refused"))).toBe(true);
    expect(current.interactions.snapshot()).toEqual([]);
    expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
    await expect(f.current.runtime.decide(f.row.id, initial.id, "allow")).rejects.toThrow();
    expect(f.used).not.toContain(caller.id);
  }, 20000);
}
