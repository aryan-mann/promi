import type { PromiRuntime } from "@promi/runtime";
import { context, type TaskGraph } from "@promi/runtime/native";
import { inspectNativePublicationQuiescence } from "./publication-quiescence.js";

const proofs = new WeakMap<object, PromiRuntime>();
function denied(): never { throw new Error("Native publication is not quiescent under the original maintenance lease"); }
export type NativePublicationQuiescence = Awaited<ReturnType<typeof captureNativePublicationQuiescence>>;
/** Shared by plugin publication AND judge-binding refresh. No caller-supplied
 * empty graph/boolean/phase-name allowlist can stand in for this original proof. */
export function assertNativePublicationQuiescence(proof: NativePublicationQuiescence, runtime: PromiRuntime): void {
  if (proofs.get(proof) !== runtime) denied(); proof.assertCurrent();
}
export async function captureNativePublicationQuiescence(o: Parameters<typeof inspectNativePublicationQuiescence>[0] & {
  maintenance: NonNullable<Parameters<typeof inspectNativePublicationQuiescence>[0]["maintenance"]>;
}) {
  o.maintenance.assertBoundTo(o.schedules); o.maintenance.assertDrained();
  const registration = o.runtime.captureHostRegistration(o.schedules.extension.name, o.schedules.extension);
  const notificationsRegistration = o.notifications ? o.runtime.captureHostRegistration(o.notifications.extension.name, o.notifications.extension) : undefined;
  let live = true, changed = false, adopting = true;
  let allowed: ReadonlySet<number> = new Set();
  const checkGraph = (graph: TaskGraph) => {
    for (const node of Object.values(graph.tasks)) {
      // A known parked root may perform ONLY its compiled metadata retry while
      // maintenance is held. No new root, child, check/settle phase, approval,
      // blocked definition, source-capture or native tool callback is exempted.
      if (!allowed.has(node.id) || node.owner !== undefined ||
          !node.background || node.abortRequested || node.blocked ||
          !("phase" in node.state) ||
          !["pending", "running", "sleeping"].includes(node.state.status)) denied();
      const parkedSchedule = node.kind === "promi.scheduled-return" && ["prepare", "deliver"].includes(node.state.phase);
      const parkedReview = o.notifications !== undefined && node.kind === "promi.notification-review" && node.state.phase === "review";
      if (!parkedSchedule && !parkedReview) denied();
    }
  };
  const observation = await o.runtime.engine.observeTaskGraph({
    advance(call) {
      if (call.kind !== "value") { live = false; return; }
      if (adopting) { changed = true; return; }
      try { checkGraph(call.value); } catch { live = false; }
    }, end() { live = false; },
  }, context.BACKGROUND_CONTEXT);
  if (!observation) denied();
  try {
    const report = await inspectNativePublicationQuiescence(o);
    if (report.kind === "work-must-drain" || report.kind === "scheduler-maintenance-fence-required" || changed || !live) denied();
    allowed = new Set(report.parked.map(task => task.task));
    checkGraph(observation.value); adopting = false;
    const assertCurrent = () => {
      if (!live) denied();
      registration.assertCurrent(); notificationsRegistration?.assertCurrent(); o.maintenance.assertBoundTo(o.schedules); o.maintenance.assertDrained();
      if (o.runtime.activePermissionAttempts || (o.judges && (o.judges.active.callers || o.judges.active.judges)) ||
          (o.until && Object.values(o.until.retainedCounts()).some(count => count !== 0))) denied();
    };
    assertCurrent();
    const proof = Object.freeze({ assertCurrent,
      parked: report.parked,
      dispose() { if (live) live = false; observation.detach(); },
    });
    proofs.set(proof, o.runtime); return proof;
  } catch (error) { live = false; observation.detach(); throw error; }
}
