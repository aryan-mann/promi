import { createSchedules, type PromiRuntime } from "@promi/runtime";
import type { ToolExecutionApi } from "@promi/runtime/native";
import { AutomationManager, type AutomationExecution } from "../../features/automations/manager.js";
import { AutomationStore } from "../../features/automations/store.js";
import type { LifecycleGate } from "./gate.js";
import type { NativePromiService } from "../chats/service.js";
import type { NativeRootCallAuthority } from "../system/product-tools/root-call-authority.js";
import type { NativePrivateAuthority } from "../vault/private-authority.js";
import { nativeScheduleProduct, type NativeScheduleHost, type NativeScheduleView } from "../scheduling/schedule-view.js";
import { createNativeWaitTools, type NativeUntilAdmission, type NativeWaitOptions } from "../scheduling/wait-tools.js";
import type { ProductPrincipal } from "../system/product-tools/tool-contracts.js";
import { NativeScheduleMaintenance } from "../scheduling/schedule-maintenance.js";

export const NATIVE_PLATFORM_PRODUCT_TOOLS = Object.freeze([
  "notify", "automations", "plugins", "subscriptions",
]);
/** Intersect with actual plugin enablement; not a replacement permission policy. */
export function nativePlatformProductEnabled(name: string, principal: ProductPrincipal): boolean {
  if (!NATIVE_PLATFORM_PRODUCT_TOOLS.includes(name) || principal.role === "subagent") return false;
  if (name === "subscriptions" && (principal.unattended || principal.temporary || principal.automation)) return false;
  return true;
}
export function createNativePlatformSchedules(host: NativeScheduleHost, until?: NativeUntilAdmission) {
  const maintenance = new NativeScheduleMaintenance();
  const product = nativeScheduleProduct({
    get sourceOwners() { return host.sourceOwners; },
    row: id => host.row(id),
    assertModel: (tx, selected, id) => host.assertModel(tx, selected, id),
    assertRetained() { if (host.assertRetained) host.assertRetained(); else host.assertAdmission(); },
    assertAdmission() { maintenance.assertAdmission(); host.assertAdmission(); },
  });
  const schedules = createSchedules({ product, ...(until ? { checks: { [until.name]: until.evaluator } } : {}) });
  maintenance.bind(schedules);
  return { product, schedules, maintenance };
}
export function installNativePlatformWaits(o: {
  runtime: PromiRuntime; service: NativePromiService; roots: NativeRootCallAuthority;
  privateAuthority: NativePrivateAuthority; lifecycle: LifecycleGate;
  schedules: ReturnType<typeof createSchedules>; view: NativeScheduleView; until?: NativeUntilAdmission;
  approveUntil?: NativeWaitOptions["approveUntil"];
}) {
  const waits = createNativeWaitTools({ schedules: o.schedules, view: o.view, until: o.until, approveUntil: o.approveUntil,
    async authorize(api: ToolExecutionApi, ctx) {
      o.lifecycle.assertRetained();
      const proof = await o.roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
      const source = await o.service.authorizeNativeWait(api, ctx);
      if (source.publicId !== proof.principal.chatId) throw new Error("Wait source changed");
      if (proof.principal.automation || !proof.principal.interactive) throw new Error("Wait requires an interactive root chat");
      // Access task-scoped Models only before opening a retained source. Its actual
      // native getter checks owner readiness and must not re-enter that opening.
      const taskSignal = o.privateAuthority.assertTask(api.taskId, api.models);
      const retained = o.privateAuthority.retainSource(api.taskId, "promi.platform.wait", ownerSignal => {
        const registration = o.runtime.captureHostRegistration(waits.extension.name, waits.extension);
        const signal = AbortSignal.any([registration.signal, taskSignal, ownerSignal]);
        const assertCurrent = () => {
          signal.throwIfAborted(); registration.assertCurrent(); proof.assertCurrent(); source.assertCurrent(); o.lifecycle.assertRetained();
        };
        return { signal, assertCurrent, assertFresh: async () => { assertCurrent(); }, dispose() {} };
      });
      retained.assertCurrent(); return { publicId: source.publicId, assertCurrent: retained.assertCurrent };
    },
  });
  o.runtime.install(waits.extension); return waits;
}
/** Both modes need persisted run identity. Passive hosts never acquire an executor or a timer. */
export function createNativePlatformAutomations(databaseFile: string, lifecycle: LifecycleGate, mode: "active" | "passive") {
  let service: NativePromiService | undefined;
  let started = false, stopped = false;
  const manager = new AutomationManager(new AutomationStore(databaseFile), {
    async execute(execution: AutomationExecution) {
      if (!service || stopped) throw new Error("Native automation executor unavailable");
      await service.executeAutomation(execution);
    },
  }, lifecycle);
  return {
    manager,
    bind(actual: NativePromiService) {
      if (mode === "passive") return;
      if (stopped || (service && service !== actual)) throw new Error("Native automation executor already bound or stopped");
      service = actual;
    },
    start() {
      if (mode === "passive" || started) return;
      if (!service || stopped) throw new Error("Bind initialized native service first");
      manager.start(); started = true;
    },
    stop() { manager.stop(); },
    async close() { manager.stop(); await manager.close(); stopped = true; service = undefined; },
  };
}
