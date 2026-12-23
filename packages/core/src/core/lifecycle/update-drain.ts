import { createHash } from "node:crypto";
import type { PromiRuntime } from "@promi/runtime";
import { context, defineExtension, GenerationTask, hook } from "@promi/runtime/native";

const bg = context.BACKGROUND_CONTEXT;
const guidance = "Promi is about to update. Finish this reply without starting more tool work. Briefly explain what finished and what is still outstanding, then stop.";

export function createUpdateDrain() {
  let warning = false;
  return {
    extension: defineExtension({ name: "promi.update-drain", hooks: [hook(GenerationTask, {
      beforeRequest({ messages }) {
        if (!warning) return;
        // Request-only; never submit a user input or wake an idle chat.
        return { messages: [...messages, { role: "system", content: guidance, timestamp: 0 }] };
      },
    })] }),
    warn() { warning = true; },
    clear() { warning = false; },
    async interrupt(runtime: PromiRuntime, jobId: string, notify: (id: string, noticeId: string) => Promise<void>) {
      const { tasks } = await runtime.engine.inspect(bg);
      const generations = tasks.filter(({ record }) => record.kind === GenerationTask.definition.name &&
        record.state.status !== "terminal" && record.state.status !== "completing" && !record.abortRequested);
      // The SDK commits the abort mark before joining the in-flight invocation.
      // Bound the join, then verify that each affected run cannot resume.
      await Promise.all(generations.map(async ({ record }) => {
        const wait = { ...bg, abortSignal: AbortSignal.timeout(1_000) };
        try {
          await runtime.engine.abortTask(record.id, wait);
          await runtime.engine.waitForTask(record.id, wait);
        } catch (error) { if (!wait.abortSignal.aborted) throw error; }
        const state = await runtime.engine.getTask(record.id, bg);
        if (state && state.state.status !== "terminal" && !state.abortRequested) throw new Error("Active reply was not marked interrupted");
        if (!state?.abortRequested && state?.state.outcome?.status !== "aborted") return;
        const owner = await runtime.publicIdentity(record.conversationId);
        if (owner) return owner.publicId;
      })).then(async ids => {
        await Promise.all([...new Set(ids)].filter(id => id !== undefined).map(id =>
          notify(id, createHash("sha256").update(`${jobId}:${id}`).digest("hex"))));
      });
    },
  };
}
