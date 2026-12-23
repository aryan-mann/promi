import type { Context } from "@earendil-works/chord/context";
import type { TaskRuntime } from "@earendil-works/pi-durable";
import { isScheduleMaintenancePending } from "./until-admission-retry";

const owners = new WeakSet<object>();
/** Private factory-only registration: call on the exact createSchedules result
 * AFTER its prepare/deliver handlers are compiled with the wrapper below. Not
 * exported from native.ts or the public runtime entry point. */
export function registerScheduleMaintenanceRetryOwner(owner: object): void { owners.add(owner); }
export function isScheduleMaintenanceRetryOwner(owner: object): boolean { return owners.has(owner); }
/** Wrap only the compiled metadata prepare/deliver phase bodies, NOT check/tool
 * execution or a paid/side-effectful phase. The original checkpoint is retained
 * byte-for-byte; counters/results/acceptance IDs and pending submissions are not
 * charged, cleared, replayed, resubmitted or synthesized. */
export async function retryScheduleMaintenance<S>(
  runtime: Pick<TaskRuntime<unknown, S, unknown, object>, "now" | "signal" | "sleepUntil">,
  checkpoint: S, ctx: Context, run: () => Promise<void>,
): Promise<void> {
  try { await run(); }
  catch (error) {
    if (!isScheduleMaintenancePending(error)) throw error;
    runtime.signal.throwIfAborted(); ctx.abortSignal?.throwIfAborted();
    await runtime.sleepUntil(runtime.now() + 1000, checkpoint, ctx);
  }
}
