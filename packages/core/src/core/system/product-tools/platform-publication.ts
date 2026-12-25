import { measurePerformance, performanceMetrics } from "../../lifecycle/performance.js";
import { pluginFailure, pluginStage, publicationBlocker } from "../plugins/operation-diagnostics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { assertOutsideNativeTask, type PromiRuntime } from "@promi/runtime";
import { assertLifecycleMaintenanceLease, type LifecycleGate, type LifecycleMaintenanceLease } from "../../lifecycle/gate.js";
import { inspectNativePublicationQuiescence, type PublicationBlocker } from "./publication-quiescence.js";
import { captureNativePublicationQuiescence, type NativePublicationQuiescence } from "./publication-quiescence-proof.js";

type Sources = Omit<Parameters<typeof captureNativePublicationQuiescence>[0], "runtime" | "lifecycle">;
export interface NativePlatformPublicationOptions {
  lifecycle: LifecycleGate;
  runtime(): PromiRuntime;
  quiescence(): Sources;
  refreshResources(proof?: NativePublicationQuiescence): Promise<void>;
  rebind(proof?: NativePublicationQuiescence): Promise<void>;
  describeBlocker?(blocker: PublicationBlocker): string | undefined;
}
export type PluginPublicationOptions = { readonly onlyIfIdle?: boolean };
export class PluginPublicationDeferred extends Error {}
/** Host-authored guidance safe to show in a chat result, unlike arbitrary plugin errors. */
export class PluginIdleWindowTimeout extends Error {}

type Held = { pause: LifecycleMaintenanceLease; sources: Sources;
  pin: ReturnType<Sources["maintenance"]["hold"]> };

export const PUBLICATION_DRAIN_MS = 30_000;
const PUBLICATION_IDLE_POLL_MS = 50;

export const FAILED_PUBLICATION_NOTICE = "Promi couldn’t finish applying a plugin change. Use Reload resources in Settings to retry.";

/** What a plugin change is waiting on, in plain words. */
function waitingOn(blockers: readonly PublicationBlocker[], describeBlocker?: (blocker: PublicationBlocker) => string | undefined): string {
  const words = new Set<string>();
  for (const blocker of blockers) {
    const described = describeBlocker?.(blocker);
    if (described) { words.add(described); continue; }
    const { reason } = blocker;
    words.add(
      reason === "native-permission-attempts" || reason === "original-judge-or-caller-sources" ? "a permission check"
        : reason === "native-submissions-retained" ? "a message being sent"
        : reason.startsWith("until-") ? "a scheduled check-in"
        : reason === "native-close-in-progress" ? "shutdown"
        : "a chat reply or background task",
    );
  }
  return words.size ? [...words].slice(0, 3).join(" and ") : "background work";
}

/** Wait for a naturally quiet window. Never reserve the gate while chat work drains. */
export async function waitForIdlePublication(
  check: () => Promise<readonly PublicationBlocker[]>,
  onlyIfIdle: boolean,
  deadline: number,
  describeBlocker?: (blocker: PublicationBlocker) => string | undefined,
) {
  pluginStage("idle-window");
  for (;;) {
    const blockers = await check();
    if (!blockers.length) return;
    if (onlyIfIdle) throw new PluginPublicationDeferred();
    // Poll real work, not a sleeping-task name allowlist or an assumed idle clock.
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      pluginFailure("idle-window-expired", [...new Set(blockers.map(({ reason }) => publicationBlocker(reason)))]);
      throw new PluginIdleWindowTimeout(`Promi waited ${PUBLICATION_DRAIN_MS / 1000} seconds for ${waitingOn(blockers, describeBlocker)}. The change was not applied, and no work was interrupted. Let the work finish, or stop the active reply or task if you don’t need it, then try again. Closing a chat tab won’t stop a reply.`);
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(PUBLICATION_IDLE_POLL_MS, remaining)));
  }
}

/** Retry only a lost pre-publication race, never the publication or a failed rebind. */
export async function runPublicationAttempts(attempt: (deadline: number) => Promise<void>, onlyIfIdle: boolean, recovering: () => boolean) {
  const deadline = performance.now() + PUBLICATION_DRAIN_MS;
  for (;;) {
    try { return await attempt(deadline); }
    catch (error) {
      if (!(error instanceof PluginPublicationDeferred) || onlyIfIdle || recovering()) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        pluginFailure("idle-window-expired");
        throw new PluginIdleWindowTimeout("New work kept starting before Promi could apply the change. Nothing was interrupted. Let active replies and tasks finish, then try again before sending more messages.");
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(PUBLICATION_IDLE_POLL_MS, remaining)));
    }
  }
}

/** Production-only branch of the existing publication owner. The legacy empty-graph
 * branch remains unchanged for callers without these actual compiled owners.
 * The SAME issued lease/pin survive failed mutation and explicit recovery. */
export function createNativePlatformPublicationBarrier(options: NativePlatformPublicationOptions) {
  let tail = Promise.resolve();
  let queuedPublications = 0;
  let failure: Held | undefined;
  const scope = new AsyncLocalStorage<{ live: boolean; proof: NativePublicationQuiescence }>();
  return (publish: (proof?: NativePublicationQuiescence) => Promise<void>, { onlyIfIdle = false }: PluginPublicationOptions = {}): Promise<void> => {
    assertOutsideNativeTask("Plugin publication");
    const inherited = scope.getStore();
    if (inherited?.live) {
      inherited.proof.assertCurrent();
      return publish(inherited.proof).then(() => { inherited.proof.assertCurrent(); });
    }
    // The Settings batch may already occupy the plugin manager's serial lane.
    // Never wait behind a broader publication that could require that same lane.
    if (onlyIfIdle && queuedPublications > 0) return Promise.reject(new PluginPublicationDeferred());
    const attempt = async (deadline: number) => {
      const blockers = async (held?: Held) => {
        options.lifecycle.assertRetained();
        held?.pause.assertHeld(); held?.pin.assertCurrent();
        const { maintenance, ...sources } = held?.sources ?? options.quiescence();
        const report = await inspectNativePublicationQuiescence({ ...sources, runtime: options.runtime(),
          ...(held ? { maintenance } : {}), lifecycle: options.lifecycle });
        held?.pause.assertHeld(); held?.pin.assertCurrent();
        // Recheck active leases after the asynchronous graph inspection too.
        if (options.lifecycle.snapshot().active) return [...report.blockers, { reason: "product-admission-or-owned-background-callbacks" }];
        return report.blockers;
      };
      if (onlyIfIdle && failure) throw new PluginPublicationDeferred();
      if (!failure) await measurePerformance("reload.idle", () => waitForIdlePublication(() => blockers(), onlyIfIdle, deadline, options.describeBlocker));
      // A sender can win the race after the advisory inspection. Prefer the sender.
      if (!failure && options.lifecycle.snapshot().active) throw new PluginPublicationDeferred();
      const pausedAt = performance.now();
      const pause = failure?.pause ?? options.lifecycle.pauseMaintenance();
      let held = failure, proof: NativePublicationQuiescence | undefined, published = false;
      try {
        assertLifecycleMaintenanceLease(pause, options.lifecycle);
        const runtime = options.runtime(), sources = options.quiescence();
        if (held && (held.sources.maintenance !== sources.maintenance || held.sources.schedules !== sources.schedules)) {
          throw new Error("Original failed publication schedule owner changed");
        }
        // Synchronous, before draining: a due prepare/deliver now receives ONLY
        // the scheduler's private nominal maintenance retry, never generic busy.
        held ??= { pause, sources, pin: sources.maintenance.hold(pause) };
        held.pin.assertCurrent();
        if (failure) await waitForIdlePublication(() => blockers(held), false, deadline, options.describeBlocker);
        else if ((await blockers(held)).length) throw new PluginPublicationDeferred();
        pause.assertDrained();
        pluginStage("publication-proof");
        proof = await captureNativePublicationQuiescence({ runtime, ...sources });
        proof.assertCurrent();
        const original = proof, lease = { live: true, proof: original };
        published = true; failure = held;
        try {
          await scope.run(lease, async () => {
            original.assertCurrent(); await publish(original); original.assertCurrent();
            const reconcile = async () => {
              pluginStage("resource-refresh");
              original.assertCurrent();
              await measurePerformance("reload.resources", () => options.refreshResources(original)); original.assertCurrent();
              pluginStage("rebind");
              await measurePerformance("reload.rebind", () => options.rebind(original)); original.assertCurrent();
            };
            try { await reconcile(); }
            catch (firstFailure) {
              // Only rebuild host views from the already-published graph. Never replay
              // plugin code or the mutation, or retry against a lost maintenance proof.
              original.assertCurrent();
              try { await reconcile(); }
              catch (retryFailure) {
                pluginFailure("reconcile-failed");
                throw new AggregateError([firstFailure, retryFailure], "Could not reconcile the published resources");
              }
            }
          });
        } catch (error) {
          options.lifecycle.setMaintenanceNotice(FAILED_PUBLICATION_NOTICE);
          throw error;
        } finally { lease.live = false; }
        // No async gap between proof disposal, pin release and the REAL lease release.
        original.assertCurrent(); original.dispose(); proof = undefined;
        failure = undefined; options.lifecycle.setMaintenanceNotice(undefined); held.pin.release(); pause.release();
      } catch (error) {
        proof?.dispose();
        // A previous failed publication keeps BOTH exact owners, even if retry
        // fails before mutation. No new failure lease or expired assertions needed.
        if (!published && failure !== held) { held?.pin.release(); pause.release(); }
        else if (!held) pause.release();
        throw error;
      } finally {
        performanceMetrics.record("reload.paused", performance.now() - pausedAt, failure ? "error" : "ok");
      }
    };
    queuedPublications++;
    const queuedAt = performance.now();
    const work = tail.then(() => {
      performanceMetrics.record("reload.queue", performance.now() - queuedAt);
      return runPublicationAttempts(attempt, onlyIfIdle, () => failure !== undefined);
    }).finally(() => { queuedPublications--; });
    tail = work.catch(() => {});
    return work;
  };
}
