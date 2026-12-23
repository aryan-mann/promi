import type { LiveState } from "@earendil-works/pi-durable";

/** Derived from one Pi snapshot, never cached. After-run work still owns the turn;
 * a standalone compaction is stoppable but is not a turn to steer. Drafts and
 * background sleepers do not enter either decision. */
export function conversationExecution(live: Readonly<LiveState> | undefined) {
  const turn = live?.run;
  const compactions = live?.compactions ?? [];
  const phase = live?.generation?.retry ? "retry" : turn ? "turn" : compactions.length ? "compaction" : "idle";
  return {
    phase,
    running: turn !== undefined,
    taskIds: [...(turn ? [turn.taskId] : []), ...compactions.map(item => item.taskId)],
  } as const;
}
