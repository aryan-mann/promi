import type { PromiRuntime } from "@promi/runtime";
import { context, defineDoc, defineExtension, defineTask, type EntryId, type TaskId, type TaskRuntime } from "@promi/runtime/native";
import type { NativeContext } from "../system/plugins/contract.js";

// Persisted v1 workers can outlive the plugin. Finish them through the scheduler so
// their owning runs can settle and the original conversation history stays intact.
const NativeMemoryActivity = defineDoc<{ taskId: TaskId | null; phase: string; requests: number; updatedAt: number }>({
  kind: "promi.conversation-memory.activity", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ taskId: null, phase: "idle", requests: 0, updatedAt: 0 }), checkpointWhen: () => true });
type Checkpoint =
  | { phase: "prepare" }
  | { phase: "observe"; through?: EntryId | null; fragmentOffset?: number }
  | { phase: "reflect"; offset?: number }
  | { phase: "fold"; passes?: number }
  | { phase: "drop"; offset?: number; processed?: number };
type WorkInput = { revision: string; tail: EntryId; boundary: EntryId | null };

async function retire(_task: unknown, runtime: TaskRuntime<WorkInput, Checkpoint, null, object>, ctx: NativeContext) {
  await runtime.commit(async tx => {
    const activity = await tx.doc(NativeMemoryActivity, runtime.conversationId);
    activity.phase = "aborted";
    activity.taskId = null;
    return { status: "terminal", outcome: { status: "aborted" } };
  }, ctx);
}

const worker = defineTask<WorkInput, Checkpoint, null>({
  name: "promi.conversation-memory.work", version: 1,
  initial: () => ({ phase: "prepare" }),
  phases: { prepare: retire, observe: retire, reflect: retire, fold: retire, drop: retire },
  abort: retire,
});

export async function restoreNativeMemoryRestartDefinition(runtime: PromiRuntime) {
  const inspection = await runtime.engine.inspect(context.BACKGROUND_CONTEXT);
  if (inspection.tasks.some(({ record }) => record.kind === worker.definition.name && record.version === worker.definition.version)) {
    runtime.install(defineExtension({ name: "promi.conversation-memory.restart-definition", tasks: [worker] }));
  }
}
