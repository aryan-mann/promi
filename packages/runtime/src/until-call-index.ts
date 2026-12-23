import { defineDocFamily, NestedCallDoc, type Tx, type TaskId, type ToolTaskResult } from "@earendil-works/pi-durable";
import type { HostCheckScope, UntilCheckBinding } from "./schedules";

// Shared internal token: bridge admission and the actual scheduler retry transaction
// must agree on the SAME persisted identity, including completed native children.
// Not re-exported as a public authority or tool API.
export const UntilCalls = defineDocFamily<{
  fingerprint?: string;
  task?: TaskId<ToolTaskResult>;
  accepted?: UntilCheckBinding;
}, null>({ family: true, kind: "promi.until-call", version: 1, scope: "task", initial: () => ({}), checkpointWhen: () => true });

export const occurrenceKey = (scope: HostCheckScope) => `until-${scope.occurrence}-${scope.check}`;

/** Transaction-local only. Even a partial index or a result without its task
 * is evidence of possible admission, never permission to run a fresh check. */
export async function untilCallTx(tx: Tx, scope: HostCheckScope) {
  const key = occurrenceKey(scope);
  const identity = await tx.doc(UntilCalls, scope.taskId, key, null);
  const nested = await tx.doc(NestedCallDoc, scope.taskId, key, null);
  const admitted = identity.task !== undefined || identity.fingerprint !== undefined || identity.accepted !== undefined ||
    nested.taskId !== undefined || nested.result !== undefined;
  return { key, identity, nested, admitted };
}
