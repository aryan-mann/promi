import type { HostCheckScope } from "./schedules";

// Private module; not exported from the product runtime entry point.
// Bridge/Core mint ONLY after actual native factory/empty-index proof. The private
// native.ts boundary shares this SAME brand; strings/caller objects are not retries.
const retries = new WeakMap<Error, string>();
const key = (scope: HostCheckScope) => `${scope.taskId}/${scope.conversationId}/${scope.occurrence}/${scope.check}`;
export function preadmissionSelectionChanged(scope: HostCheckScope): never {
  const error = new Error("Until selection changed before admission");
  retries.set(error, key(scope));
  throw error;
}
export function isPreadmissionSelectionChanged(error: unknown, scope: HostCheckScope): boolean {
  if (!(error instanceof Error) || retries.get(error) !== key(scope)) return false;
  retries.delete(error);
  return true;
}

const maintenance = new WeakSet<Error>();
/** Rejection-only marker minted by the host's live held maintenance lease. It
 * grants NO source/Models/wake authority and never retries an admitted ToolTask. */
export function scheduleMaintenancePending(): never {
  const error = new Error("Schedule admission waits for maintenance"); maintenance.add(error); throw error;
}
export function isScheduleMaintenancePending(error: unknown): boolean {
  if (!(error instanceof Error) || !maintenance.has(error)) return false;
  maintenance.delete(error); return true;
}
