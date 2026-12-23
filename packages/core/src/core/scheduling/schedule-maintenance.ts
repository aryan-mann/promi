import type { createSchedules } from "@promi/runtime";
import { assertLifecycleMaintenanceLease, type LifecycleMaintenanceLease } from "../lifecycle/gate.js";
import { isScheduleMaintenanceRetryOwner, scheduleMaintenancePending } from "@promi/runtime/native";

/** Reject-only schedule admission fence; LifecycleGate remains the ONLY product
 * maintenance/pause/failure owner. This class never pauses/resumes the runtime,
 * releases the gate, disposes private work, or grants a check/wake permission. */
export class NativeScheduleMaintenance {
  private bound?: ReturnType<typeof createSchedules>;
  private readonly held = new Set<{ assertHeld(): void; assertDrained(): void }>();
  /** Called only by createNativePlatformSchedules for the SAME product whose
   * assertAdmission closure invokes this object's assertAdmission. */
  bind(schedules: ReturnType<typeof createSchedules>) {
    if (this.bound || !schedules.productBound || !isScheduleMaintenanceRetryOwner(schedules)) throw new Error("Schedule metadata retry factory is not bound");
    this.bound = schedules;
  }
  assertBoundTo(schedules: ReturnType<typeof createSchedules>) {
    if (this.bound !== schedules || !isScheduleMaintenanceRetryOwner(schedules)) throw new Error("Foreign schedule maintenance owner");
  }
  /** The caller passes its ACTUAL LifecycleGate maintenance lease. No callback
   * may be an empty assertion or inferred from a snapshot().paused boolean. */
  hold(lease: LifecycleMaintenanceLease) {
    assertLifecycleMaintenanceLease(lease);
    const pin = { assertHeld: () => lease.assertHeld(), assertDrained: () => lease.assertDrained() }; this.held.add(pin);
    let live = true;
    return Object.freeze({
      assertCurrent: () => { if (!live || !this.held.has(pin)) throw new Error("Schedule maintenance pin ended"); pin.assertHeld(); },
      release: () => { if (live) { live = false; this.held.delete(pin); } },
    });
  }
  assertHeld() {
    if (!this.held.size) throw new Error("No actual schedule maintenance lease");
    for (const lease of this.held) lease.assertHeld();
  }
  assertDrained() {
    this.assertHeld();
    for (const lease of this.held) lease.assertDrained();
  }
  assertAdmission = () => {
    if (!this.held.size) return;
    this.assertHeld(); scheduleMaintenancePending();
  };
}
