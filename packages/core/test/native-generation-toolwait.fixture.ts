// UNRUN. Real native ordinary-root fixture, only provider responses are synthetic.
// Imported by the old fixture as TYPE ONLY; no original test behavior changes.
import { expect } from "vitest";
import type { GenerationHooks, TaskId, EntryId } from "@promi/runtime/native";
import type { Models } from "@promi/runtime/models";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

export interface GenerationWaitProbe {
  readonly hooks?: Partial<GenerationHooks>;
  readonly events: { kind: "open" | "current" | "fresh" | "dispose" | "disposed"; id: TaskId; at: number }[];
  readonly owners: { id: TaskId; purpose: string; lifetimeMs: number; models: Models; signal: AbortSignal }[];
}
export async function generationWaitFixture(options: { hooks?: Partial<GenerationHooks>; pauseJudge?: boolean } = {}) {
  const probe: GenerationWaitProbe = { hooks: options.hooks, owners: [], events: [] };
  const f = await fixture({ modelIssued: true, generationWait: probe, pauseJudge: options.pauseJudge });
  async function parent() {
    const caller = f.actual();
    const tool = await f.current.runtime.engine.getTask(caller.id, bg);
    if (!tool?.owner || typeof tool.input !== "object" || tool.input === null || Array.isArray(tool.input) || tool.input.kind !== "model") throw new Error("Real model-issued tool missing");
    const generation = await f.current.runtime.engine.getTask(tool.owner, bg);
    if (!generation || generation.kind !== "pi.generation") throw new Error("Original native generation absent");
    // Lookup only. The genuine returned record supplies all asserted identities.
    const assistantKey = tool.input.assistant;
    const assistant = await f.conversation.commit(tx => {
      const id = assistantKey;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw new Error("Native assistant key missing");
      return tx.entry(id as EntryId);
    }, bg);
    expect(assistant?.byTaskId).toBe(generation.id);
    expect(assistant?.conversationId).toBe(generation.conversationId);
    expect(assistant?.kind).toBe("pi.assistant");
    return { caller, tool, generation, assistant };
  }
  return { ...f, probe, parent };
}
export { bg };
