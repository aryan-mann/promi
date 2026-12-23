import { PLUGIN_HOST_SERVICES } from "@promi/runtime/plugins";
import type { NativePluginManager, NativePluginService } from "./manager.js";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";
import type { NativeModelSettings } from "../../models/settings.js";
import { NativeHostActionFence } from "../product-tools/host-action-fence.js";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** `promi.models.authorize`: may this plugin tool use a model the person chose for it?
 * Never constructs Models or touches a credential. NativeModels alone admits private use and
 * its durable marker before the SDK HTTP operation; this only confirms the model is turned on
 * and keeps that true for the rest of the call. */
export function createPluginModelAuthority(options: {
  plugins(): NativePluginManager; privateAuthority: NativePrivateAuthority;
  modelSettings: Pick<NativeModelSettings, "isAllowed" | "subscribe">;
}) {
  const active = new Set<NativeHostActionFence>();
  // Status/credential refresh also publishes presentation. Re-check the actual allow
  // predicate, not an invented all-events authority epoch. A false event disposes
  // permanently, so disable->enable cannot resurrect an old owner.
  const unsubscribe = options.modelSettings.subscribe(() => { for (const fence of [...active]) { try { fence.assertCurrent(); } catch { fence.dispose(); } } });
  const sourceCurrent = (plugin: string, source: unknown) => options.plugins().source(plugin) === source && options.plugins().isEnabled(plugin);
  const authorize: NativePluginService = async (inv, value, ctx) => {
    inv.assertCurrent(); ctx.abortSignal?.throwIfAborted();
    const plugin = inv.source.plugin;
    if (!sourceCurrent(plugin, inv.source)) throw new Error("Original plugin source unavailable");
    // host.call already verified its original active ToolExecutionApi. assertTask requires
    // that task's genuine private owner; no denied-child->root fallback.
    options.privateAuthority.assertTask(inv.taskId);
    const request = record(value), provider = request.provider, modelId = request.modelId;
    if (typeof provider !== "string" || typeof modelId !== "string" || !options.modelSettings.isAllowed(provider, modelId)) throw new Error("Model is not enabled");
    const retained = options.privateAuthority.retainSource(inv.taskId, `promi.models.policy:${plugin}:${provider}/${modelId}`, signal => {
      const fence = new NativeHostActionFence([signal], () => {
        // The authenticated owner evaluates retained SOURCE guards from its own
        // assertCurrent/final writer. Re-entering assertTask here recursively validates this
        // same guard and poisons a genuine owner before any I/O.
        inv.assertCurrent();
        if (!options.modelSettings.isAllowed(provider, modelId) || !sourceCurrent(plugin, inv.source)) throw new Error("Original model policy changed");
      }); active.add(fence); fence.signal.addEventListener("abort", () => active.delete(fence), { once: true }); return fence;
    }); retained.assertCurrent(); return { allowed: true };
  };
  return { services: { [PLUGIN_HOST_SERVICES.modelAuthorize]: authorize }, dispose() { unsubscribe(); for (const fence of active) fence.dispose(); active.clear(); } };
}
