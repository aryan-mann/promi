import { AsyncLocalStorage } from "node:async_hooks";
import { AppError } from "../transport/errors.js";

export interface LifecycleMaintenanceLease { assertHeld(): void; assertDrained(): void; release(): void }
const maintenanceIssuers = new WeakMap<object, LifecycleGate>();
/** Host-private nominal check: a paused snapshot or arbitrary assertions are not a lease. */
export function assertLifecycleMaintenanceLease(lease: LifecycleMaintenanceLease, gate?: LifecycleGate): void {
  const issuer = maintenanceIssuers.get(lease);
  if (!issuer || (gate && issuer !== gate)) throw new AppError("busy", "Original maintenance lease required.");
  lease.assertHeld();
}

/** Admission and lifetime, not a snapshot of streaming flags. No cancellation or replay. */
export class LifecycleGate {
  // Manual/supervisor state is independent of host-owned maintenance leases.
  private paused = false;
  private closed = false;
  private readonly maintenancePauses = new Set<object>();
  /** Why a maintenance pause is being held past its normal moment, in the user's words. */
  private maintenanceNotice: string | undefined;
  private get isPaused(): boolean { return this.closed || this.paused || this.maintenancePauses.size > 0; }
  private active = 0;
  private readonly scope = new AsyncLocalStorage<{ live: boolean }>();
  private readonly leases = new Map<object, { label: string; startedAt: number }>();
  private readonly listeners = new Set<() => void>();

  snapshot(): { paused: boolean; active: number } {
    return { paused: this.isPaused, active: this.active };
  }

  blockers(now = Date.now()): Array<{ label: string; active: number; oldestMs: number }> {
    const grouped = new Map<string, { active: number; oldestMs: number }>();
    for (const lease of this.leases.values()) {
      const age = Math.max(0, now - lease.startedAt);
      const current = grouped.get(lease.label);
      if (current) {
        current.active++;
        current.oldestMs = Math.max(current.oldestMs, age);
      } else {
        grouped.set(lease.label, { active: 1, oldestMs: age });
      }
    }
    return [...grouped].map(([label, value]) => ({ label, ...value }))
      .sort((left, right) => right.oldestMs - left.oldestMs || left.label.localeCompare(right.label));
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    for (const listener of this.listeners) listener();
  }

  /** Host-only pause ownership, not an admission/work lease. Assertions retain
   * this exact issued token; paused===true or another lease cannot renew it. */
  pauseMaintenance(): { assertHeld(): void; assertDrained(): void; release(): void } {
    this.assertRetained();
    const identity = {};
    const wasPaused = this.isPaused;
    this.maintenancePauses.add(identity);
    const assertHeld = () => {
      this.assertRetained();
      if (!this.maintenancePauses.has(identity)) {
        throw new AppError("busy", "Original maintenance pause has ended.");
      }
    };
    const lease = Object.freeze({
      assertHeld,
      // Only LifecycleGate-owned work is counted here. Native graph, submissions,
      // judge/approval, until and private-source disposal require their separate
      // genuine quiescence proof. This pause token never contributes to active.
      assertDrained: () => {
        assertHeld();
        if (this.active !== 0 || this.leases.size !== 0) {
          throw new AppError("busy", "Lifecycle-owned work is still draining.");
        }
      },
      release: () => {
        const wasPaused = this.isPaused;
        if (!this.maintenancePauses.delete(identity)) return;
        if (wasPaused !== this.isPaused) for (const listener of this.listeners) listener();
      },
    });
    maintenanceIssuers.set(lease, this);
    if (!wasPaused) for (const listener of this.listeners) listener();
    return lease;
  }

  /** Already-admitted work may retain authority through transient maintenance.
   * OPEN is necessary, not sufficient: original source/task/cancellation guards
   * remain mandatory. This assertion never admits new work or proves drain. */
  assertRetained(): void {
    if (this.closed) throw new AppError("busy", "Promi lifecycle is closed.");
  }

  /** Permanent host-owned retirement. Never aborts tasks or erases cleanup/work
   * leases; their real finally/release paths must still complete and be counted. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Schedulers must check this before claiming durable pending work, even inside an old scope. */
  get accepting(): boolean { return !this.isPaused; }

  /** Name a held maintenance pause for anyone it turns away; undefined clears it. */
  setMaintenanceNotice(notice: string | undefined): void {
    this.maintenanceNotice = notice;
    if (notice) for (const listener of this.listeners) listener();
  }

  assertAdmission(): void {
    this.assertRetained();
    if (this.isPaused) {
      // Only plugin publication holds maintenance pauses; the supervisor uses `paused`.
      if (this.paused || this.closed || !this.maintenancePauses.size) throw new AppError("busy", "Promi is draining for maintenance. Try again after it resumes.");
      throw new AppError("busy", this.maintenanceNotice ?? "Promi is applying a plugin change. Try again in a moment.");
    }
  }

  /** A fresh front door never inherits authority from a running model turn. */
  enter(label = "background work"): { run<T>(operation: () => T): T; release(): void } {
    this.assertAdmission();
    return this.lease(label);
  }

  continue(label = "background work"): { run<T>(operation: () => T): T; release(): void } {
    this.assertRetained();
    if (!this.scope.getStore()?.live) this.assertAdmission();
    return this.lease(label);
  }

  private lease(label: string): { run<T>(operation: () => T): T; release(): void } {
    const scope = { live: true };
    const identity = {};
    const safeLabel = label.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 128) || "background work";
    this.active++;
    this.leases.set(identity, { label: safeLabel, startedAt: Date.now() });
    return {
      run: <T>(operation: () => T): T => this.scope.run(scope, operation),
      release: () => {
        if (!scope.live) return;
        scope.live = false;
        this.leases.delete(identity);
        this.active--;
      },
    };
  }

  /** Accepted operations may finish their asynchronous setup after pause. Expired timer contexts
   * carry no authority. Every nested lifetime owns a lease, including detached completions. */
  async run<T>(operation: () => Promise<T>, label = "background work"): Promise<T> {
    this.assertRetained();
    if (!this.scope.getStore()?.live) this.assertAdmission();
    return this.track(operation, label);
  }

  /** Cleanup of already-owned resources is never refused, but still prevents a false zero. */
  async track<T>(operation: () => Promise<T>, label = "background work"): Promise<T> {
    const lease = this.lease(label);
    try { return await lease.run(operation); }
    finally { lease.release(); }
  }

  /** A read may arrive mid-publication. Wait without holding admission or replaying a command.
   * Manual drains and failed publication pauses still reject immediately. */
  async waitForObservation(): Promise<void> {
    const deadline = performance.now() + 3_000;
    while (!this.paused && !this.closed && !this.maintenanceNotice && this.maintenancePauses.size) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); unsubscribe(); resolve(); };
        const unsubscribe = this.subscribe(wake);
        const timer = setTimeout(wake, remaining);
      });
    }
    this.assertAdmission();
  }

  async fresh<T>(operation: () => Promise<T>, label = "background work"): Promise<T> {
    const lease = this.enter(label);
    try { return await lease.run(operation); }
    finally { lease.release(); }
  }
}
