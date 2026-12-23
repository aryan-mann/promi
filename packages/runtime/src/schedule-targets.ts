import { defineDoc, type ConversationId, type TaskId, type Tx, type Harness } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { UntilCheckBinding } from "./schedules";

/** Private host handoff minted by the SAME actual schedules factory, never VM data. */
export type ScheduleCheckLeaseRequest = {
  engine: Harness;
  accepted: UntilCheckBinding;
  read(tx: Tx): Promise<UntilCheckBinding>;
};
/** Phase-scoped metadata proof, NOT Models/private-I/O/registry/tool authority.
 * Parent retains through its guarded check-result writer and disposes afterwards.
 * Leaving check phase invalidates the proof; delivery needs separate accepted data. */
export interface ScheduleCheckLease {
  readonly signal: AbortSignal;
  readonly accepted: UntilCheckBinding;
  assertCurrent(): void;
  /** Actual supplied transaction only; also installs its final synchronous guard. */
  assertTx(tx: Tx): Promise<void>;
  dispose(): void;
}

/** Host-issued at creation, never a Schedule argument or a publicIdentity alias grant. */
export type ScheduleBinding = { publicId: string; identity: string; source: ConversationId };

// Nominal host handoff: callers cannot substitute an accepted DTO/read callback,
// swap the product instance, or reuse a failed acquisition request. Issuance is
// module-internal to runtime composition (not re-exported by the package index).
const leaseRequests = new WeakMap<ScheduleCheckLeaseRequest, ScheduleProduct>();
export function issueScheduleCheckLeaseRequest(product: ScheduleProduct, engine: Harness,
  accepted: UntilCheckBinding, read: ScheduleCheckLeaseRequest["read"]): ScheduleCheckLeaseRequest {
  if (accepted.scope.binding) Object.freeze(accepted.scope.binding);
  Object.freeze(accepted.scope); Object.freeze(accepted);
  const request = Object.freeze({ engine, accepted, read });
  leaseRequests.set(request, product);
  return request;
}
/** Core may validate/consume, never mint, the actual runtime factory handoff. */
export function assertScheduleCheckLeaseRequest(product: ScheduleProduct, request: ScheduleCheckLeaseRequest): void {
  if (leaseRequests.get(request) !== product) throw new Error("Actual schedule check lease handoff is unavailable");
  leaseRequests.delete(request);
}

export interface ScheduleProduct {
  /** Optional ONLY for admission-only legacy compositions. Missing prerequisites
   * must deny acquisition, never mint a ready/no-op lease or enable execution. */
  acquireCheckLease?(request: ScheduleCheckLeaseRequest, context: Context): Promise<ScheduleCheckLease>;
  /** Synchronous final writer-admission guard. No Harness reads/auth/model acquisition. */
  assertAdmission(): void;
  /** Already admitted work: absence retains the legacy strict admission check. */
  assertRetained?(): void;
  /** Read actual selected Directory + product row/readiness. Refuse delegated/archived sources. */
  capture(tx: Tx, source: ConversationId): Promise<ScheduleBinding>;
  /** Same native commit as admission/check setup. Validate the immutable receipt, actual
   * background root task, source ownership, current Directory and product readiness.
   * Does NOT grant the source conversation ordinary tools/model/product authority. */
  resolve(tx: Tx, binding: ScheduleBinding, task: TaskId, purpose: "check" | "deliver" | "settle"): Promise<ConversationId>;
}
/** Immutable per-source audit pin survives removal from the hot discovery index. */
export const ScheduleRootIdentity = defineDoc<{ binding: ScheduleBinding | null }>({
  kind: "promi.schedule-root-identity", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ binding: null }), checkpointWhen: () => true,
});
/** Discovery index only; receipt + native task + host readiness remain authoritative.
 * Session scope means independent forks never copy ownership. No timer or pending work here. */
export const ScheduleRoots = defineDoc<{ items: ScheduleBinding[] }>({
  kind: "promi.schedule-roots", version: 1, scope: "session",
  initial: () => ({ items: [] }), checkpointWhen: () => true,
});
