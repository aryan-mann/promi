import type { CoreConnection, LifecycleAction, LifecycleJob, LifecycleStatus, SupervisorStatus, SupervisorDiagnostics, LifecyclePrepareRequest, LifecyclePrepareResult, LifecycleConfirmRequest, LifecycleCancelRequest, LifecycleInterruptRequest } from "@promi/protocol";
import type { launchCore } from "./lifecycle-process.mjs";
import type { SlotDescriptor, openSlots } from "./lifecycle-slots.mjs";

export function canCancelLifecycle(phase: string | undefined): boolean;
export function compatibleRollback(current: Pick<SlotDescriptor, "compatibilityFingerprint"> | null, standby: Pick<SlotDescriptor, "compatibilityFingerprint"> | null): boolean;
export function generationMatches(expected: unknown, actual: unknown): boolean;
export class LifecycleConfirmations {
  constructor(options?: { now?: () => number; nonce?: () => string });
  prepare(action: LifecycleAction, expectedGeneration: string | null, generation: string | null, interruptAfterGrace?: true): LifecyclePrepareResult;
  confirm<T>(input: LifecycleConfirmRequest, generation: string | null, busy: boolean, makeJob: (action: LifecycleAction, interruptAfterGrace?: true) => T): { job: T; duplicate: boolean };
}
export interface LifecycleSupervisor {
  status(): LifecycleStatus;
  inspect(options?: { detailed?: boolean }): SupervisorStatus;
  diagnostics(): SupervisorDiagnostics;
  connection(): CoreConnection | undefined;
  active(): SlotDescriptor | null;
  retained(): SlotDescriptor[];
  /** Explicit terminal rebuild; preserves profile data and all ownership/recovery checks. */
  initialize(options?: { rebuild?: boolean }): Promise<void>;
  prepare(request: LifecyclePrepareRequest, options?: { privateControl?: boolean }): LifecyclePrepareResult;
  confirm(request: LifecycleConfirmRequest, options?: { privateControl?: boolean }): LifecycleStatus;
  cancel(request: LifecycleCancelRequest): LifecycleStatus;
  /** Stop waiting for active work; the normal shutdown then interrupts it. Not offered to the model. */
  interrupt(request: LifecycleInterruptRequest): LifecycleStatus;
  close(): Promise<void>;
}
export function createLifecycleSupervisor(options: {
  root: string;
  profileRoot: string;
  repositoryRoot: string;
  openApplicationSlots?: typeof openSlots;
  spawnApplication?: typeof launchCore;
  drainGraceMs?: number;
  onState?: (state: LifecycleStatus & { supervisorPid: number; applicationPid: number | null; job: LifecycleJob | null }) => void;
}): Promise<LifecycleSupervisor>;
