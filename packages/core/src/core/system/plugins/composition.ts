import { pluginStage } from "./operation-diagnostics.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../product-tools/publication-quiescence-proof.js";
import { hasActiveNativeSubmissions } from "../product-tools/publication-quiescence.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { assertOutsideNativeTask } from "@promi/runtime";
import { createNativePlatformPublicationBarrier, FAILED_PUBLICATION_NOTICE, runPublicationAttempts, waitForIdlePublication, PluginPublicationDeferred, type PluginPublicationOptions, type NativePlatformPublicationOptions } from "../product-tools/platform-publication.js";
import { context, type AgentChange, type Extension } from "@promi/runtime/native";
import type { PromiRuntime } from "@promi/runtime";
import type { AppPaths } from "@promi/config";
import type { LifecycleGate } from "../../lifecycle/gate.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import { NativePluginManager, type NativePluginManagerOptions } from "./manager.js";
import type { ProductConfigStore } from "../../config/store.js";
import type { NativePluginSource } from "./contract.js";
import type { NativeSkillCatalog } from "../../prompts/skills.js";
import type { NativePromptTemplateCatalog } from "../../prompts/prompt-templates.js";

const bg = context.BACKGROUND_CONTEXT;
/** A composition version, not a promise that every historical package has a native port.
 * Compiled host capabilities are selected explicitly by bootstrap. Optional packages still
 * require their manifest preference AND exact-source consent; nothing resolves legacy aliases. */
export const NORMAL_NATIVE_CAPABILITIES = Object.freeze({ version: 1, pluginContract: 1,
  resources: "native-data", optionalPlugins: "explicit-manifests", execution: "native-tasks" } as const);

/** One product maintenance owner. Pausing only the foreground conversation is insufficient:
 * detached/background/approval tasks must drain too. Never abort or replay them to get a zero.
 * All root/child/schedule admissions must consult this SAME LifecycleGate. */
export function nativePluginPublicationBarrier(options: {
  lifecycle: LifecycleGate;
  runtime(): PromiRuntime;
  rebind(proof?: NativePublicationQuiescence): Promise<void>;
  refreshResources(proof?: NativePublicationQuiescence): Promise<void>;
  quiescence?: NativePlatformPublicationOptions["quiescence"];
  describeBlocker?: NativePlatformPublicationOptions["describeBlocker"];
}) {
  if (options.quiescence) return createNativePlatformPublicationBarrier({ ...options, quiescence: options.quiescence });
  let tail = Promise.resolve();
  let queuedPublications = 0;
  // Retained only after mutation begins. A successful explicit retry releases
  // THIS owner's failure pause, never the manual/supervisor bit or another lease.
  let failurePause: ReturnType<LifecycleGate["pauseMaintenance"]> | undefined;
  const scope = new AsyncLocalStorage<{ live: boolean }>();
  return (publish: (proof?: NativePublicationQuiescence) => Promise<void>, { onlyIfIdle = false }: PluginPublicationOptions = {}): Promise<void> => {
    assertOutsideNativeTask("Plugin publication");
    // Nested reconciliation uses the same private maintenance lease.
    if (scope.getStore()?.live) return publish();
    const blockers = async () => {
      options.lifecycle.assertRetained();
      const runtime = options.runtime();
      const graph = await runtime.engine.inspect(bg);
      return options.lifecycle.snapshot().active || runtime.activePermissionAttempts || graph.tasks.length || await hasActiveNativeSubmissions(runtime.engine, graph) || graph.scheduling === "closing"
        ? [{ reason: "product-admission-or-owned-background-callbacks" }] : [];
    };
    // The Settings batch may already occupy the plugin manager's serial lane.
    // Never wait behind a broader publication that could require that same lane.
    if (onlyIfIdle && queuedPublications > 0) return Promise.reject(new PluginPublicationDeferred());
    const attempt = async (deadline: number) => {
      if (onlyIfIdle && failurePause) throw new PluginPublicationDeferred();
      if (!failurePause) await waitForIdlePublication(blockers, onlyIfIdle, deadline, options.describeBlocker);
      if (!failurePause && options.lifecycle.snapshot().active) throw new PluginPublicationDeferred();
      const pause = failurePause ?? options.lifecycle.pauseMaintenance();
      try {
        if (failurePause) await waitForIdlePublication(blockers, false, deadline, options.describeBlocker);
        else if ((await blockers()).length) throw new PluginPublicationDeferred();
        pause.assertDrained();
        const lease = { live: true };
        failurePause = pause;
        try {
          await scope.run(lease, async () => {
            await publish();
            pluginStage("resource-refresh");
            await options.refreshResources();
            pluginStage("rebind");
            await options.rebind();
          });
        } catch (error) {
          options.lifecycle.setMaintenanceNotice(FAILED_PUBLICATION_NOTICE);
          throw error;
        } finally { lease.live = false; }
        failurePause = undefined;
        options.lifecycle.setMaintenanceNotice(undefined);
      } finally {
        // A failure after replacement starts retains its recovery lease.
        if (failurePause !== pause) pause.release();
      }
    };
    queuedPublications++;
    const work = tail.then(() => runPublicationAttempts(attempt, onlyIfIdle, () => failurePause !== undefined)).finally(() => { queuedPublications--; });
    tail = work.catch(() => {});
    return work;
  };
}

/** Exact code approval through the existing authenticated interaction surface. This is not
 * Node sandboxing and does not grant page capabilities, tool permissions or credentials.
 * No grants are migrated from legacy settings; grants last only for this process. */
export function nativePluginConsent(options: { interactions: InteractionBroker; sessionId(): string; ready(): boolean }) {
  const approved = new Set<string>();
  const key = (s: NativePluginSource) => JSON.stringify([s.plugin, s.root, s.identity, s.digest]);
  return async (source: NativePluginSource) => {
    const fingerprint = key(source);
    if (approved.has(fingerprint)) return true;
    if (!options.ready()) return false; // boot cannot wait for an HTTP surface that isn't listening
    const outcome = await options.interactions.request({ kind: "confirm", sessionId: options.sessionId(),
      title: "Allow this plugin's code?", message: `${source.plugin} can run local Node code with your account's access. Page access and tool permissions are separate.`,
      details: { label: "Exact source", content: JSON.stringify({ plugin: source.plugin, root: source.root, digest: source.digest }, null, 2), format: "json" },
    });
    if (outcome.status !== "submitted" || outcome.kind !== "confirm" || !outcome.confirmed) return false;
    approved.add(fingerprint); return true;
  };
}

/** Reuse the real registry, secure wrapper and source/private authority. Call after open,
 * install its mandatory authority extension before initialize/resume, and invoke reload only
 * after the service callbacks are bound. This helper never owns a second Harness. */
export function composeNativePlugins(options: {
  paths: AppPaths; config: ProductConfigStore; runtime: PromiRuntime;
  manager: Omit<NativePluginManagerOptions, "registry" | "secure" | "mode">;
}) {
  const barrier = options.manager.withIdleRebind;
  class ComposedPlugins extends NativePluginManager {
    override reloadPlugins(retainUnchanged = false): Promise<void> { return barrier(() => super.reloadPlugins(retainUnchanged)); }
    override close(): Promise<void> { return barrier(() => super.close()); }
  }
  const plugins = new ComposedPlugins(options.paths, options.config, { ...options.manager, publicationRuntime: options.runtime, ...options.runtime.pluginBindings() });
  plugins.bindHarness(options.runtime.engine);
  options.runtime.install(plugins.authorityExtension());
  return plugins;
}

/** Derive tools from the live native registry, retaining the explicit ordinary-chat selection.
 * Mandatory host guards belong in bootstrap's extension list, not optional plugin metadata.
 * Do not clear modelTools: a search/deferred or child allowlist is independent authority. */
export function nativePluginAgentChange(plugins: NativePluginManager, extensions: readonly Extension[],
  select: (tools: NonNullable<Extension["tools"]>[number][]) => { tools: NonNullable<Extension["tools"]>[number][]; modelTools: NonNullable<Extension["tools"]>[number][] }): AgentChange {
  const selected = select(extensions.flatMap(e => [...(e.tools ?? [])]));
  return plugins.agentChange(selected.tools, selected.modelTools);
}

export async function refreshNativePluginResources(plugins: NativePluginManager, skills: NativeSkillCatalog, templates: NativePromptTemplateCatalog,
  proof?: NativePublicationQuiescence, runtime?: PromiRuntime) {
  const check = () => { if (proof) { if (!runtime) throw new Error("Publication runtime missing"); assertNativePublicationQuiescence(proof, runtime); } };
  check(); await skills.refresh({ agentPluginSkillPaths: plugins.agentPluginSkillPaths() }); check();
  await templates.refresh(); check();
}
