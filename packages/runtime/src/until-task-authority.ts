import type { Context } from "@earendil-works/chord/context";
import type { Harness, HookApi, Tx, ConversationId } from "@earendil-works/pi-durable";
import type { createSchedules, HostCheckScope, HostCheckRun, UntilCheckBinding } from "./schedules";

/** PRIVATE host contract implemented by Core's concrete NativeUntilTaskAuthority.
 * Not a callback policy, accepted DTO, boolean, public grant or readiness switch.
 * Native Models identity, original lease, persisted bridge/index/ancestry and
 * retained sources are the implementor's mandatory proofs. */
export interface UntilTaskAuthority {
  assertBoundTo(engine: Harness, schedules: ReturnType<typeof createSchedules>, tools: readonly string[]): void;
  open(scope: HostCheckScope, context: Context, signal: AbortSignal): Promise<HostCheckRun>;
  provePolicy(api: Pick<HookApi, "taskId" | "conversationId" | "models">, name: string, context: Context): Promise<UntilTaskProof>;
}
/** SAME parent's adopted protocol, including asynchronous off-line disposal. */
export type UntilTaskCheckRun = HostCheckRun;
export interface UntilTaskProof {
  readonly root: boolean;
  readonly accepted: UntilCheckBinding;
  readonly executionConversationId: ConversationId;
  /** Exact registrations captured by this original check, not candidate names. */
  readonly tools?: readonly string[];
  assertExecutionScope(tx: Tx): Promise<void>;
  assertExecutionScopeCurrent(): void;
  readonly guard: {
    readonly signal: AbortSignal;
    assertCurrent(): void;
    assertFresh(): Promise<void>;
  };
  readonly publicId: string;
}
