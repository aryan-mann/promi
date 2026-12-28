import { pluginActionCard } from "@promi/runtime/plugins";
import { defineExtension, hook, ToolTask, type Extension, type Harness, type TaskId, type ToolHookCall, type ToolExecutionApi } from "@promi/runtime/plugins";
import type { NativePrivateAuthority, RetainedSourceGuard } from "../../../vault/private-authority.js";
import type { NativeContext, NativePluginSource } from "../contract.js";
import { PluginManagerState } from "./state.js";
import type { Loaded } from "./types.js";

/** Source and task authority: which loaded source may run a tool, and the proofs that pin it. */
export abstract class PluginManagerAuthority extends PluginManagerState {
  actionCard(source: NativePluginSource, name: string) {
    const loaded = this.current(source.plugin)?.native;
    if (!loaded?.host || loaded.source !== source) return undefined;
    this.assertLoaded(loaded);
    return pluginActionCard(loaded.host, name);
  }
  /** SOURCE ONLY: exact original loaded/config/setup/registry incarnation. This cannot
   * call a service, authenticate a task, execute a tool or recover a used operation. */
  captureSource(source: NativePluginSource): import("../../../vault/private-publication-proof.js").PrivateSourceProof {
    const loaded = this.loaded.get(source.plugin);
    if (!loaded || loaded.source !== source || !loaded.installed || !loaded.registration
      || this.pendingMutations || this.mutationReserved || this.publicationSources.size >= 64) {
      throw new Error("Original plugin source unavailable");
    }
    this.assertLoaded(loaded);
    return this.makePublicationSource(source, loaded.lease.signal, loaded.registration);
  }
  /** Separate environment: actual source owner, immutable source metadata, original
   * source/registry observations only. No task Models, settings or invocation callbacks.
   * A queued or deferred publication does not revoke it; retiring this exact source does. */
  protected makePublicationSource(source: NativePluginSource, lifetime: AbortSignal,
    registration: NonNullable<Loaded["registration"]>): import("../../../vault/private-publication-proof.js").PrivateSourceProof {
    const controller = new AbortController();
    const dispose = () => {
      this.publicationSources.delete(controller);
      lifetime.removeEventListener("abort", dispose);
      registration.signal.removeEventListener("abort", dispose);
      controller.abort();
    };
    const assertCurrent = () => {
      try {
        controller.signal.throwIfAborted(); lifetime.throwIfAborted();
        const current = this.loaded.get(source.plugin);
        if (!current || current.source !== source) throw new Error();
        registration.assertCurrent(); this.assertLoaded(current);
      } catch { dispose(); throw new Error("Original plugin source revoked"); }
    };
    this.publicationSources.add(controller);
    lifetime.addEventListener("abort", dispose, { once: true });
    registration.signal.addEventListener("abort", dispose, { once: true });
    assertCurrent();
    return Object.freeze({ signal: controller.signal, assertCurrent, dispose, assertFresh: async () => {
      try {
        assertCurrent();
        // Refresh the SAME immutable code source, not current source reload/rebaseline.
        const current = this.loaded.get(source.plugin);
        if (!current || current.source !== source || this.inventory(source.root, current.piPackage).digest !== source.digest) {
          if (current?.source === source) current.lease.abort();
          throw new Error();
        }
        assertCurrent();
      } catch { dispose(); throw new Error("Original plugin source revoked"); }
    } });
  }
  protected retainLoaded(loaded: Loaded, taskId: TaskId, ctx: NativeContext, models?: ToolExecutionApi["models"]): RetainedSourceGuard | undefined {
    const owner = this.options.privateAuthority;
    try {
      this.assertLoaded(loaded); ctx.abortSignal?.throwIfAborted();
      if (!owner) return undefined; // Explicit standalone registry boundary, NOT production private admission.
      owner.assertTask(taskId, models);
      return owner.retainSource(taskId, `native-plugin:${loaded.source.plugin}`, signal => {
        const controller = new AbortController();
        const combined = AbortSignal.any([signal, loaded.lease.signal, controller.signal,
          ...(loaded.registration ? [loaded.registration.signal] : []), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
        const assertCurrent = () => { combined.throwIfAborted(); this.assertLoaded(loaded); };
        assertCurrent();
        return { signal: combined, assertCurrent, assertFresh: async () => { assertCurrent(); }, dispose: () => controller.abort() };
      });
    } catch { owner?.revokeTask(taskId); throw new Error("Plugin source/task authority denied"); }
  }
  /** Classification only, including revoked loaded registrations. Never an allow verdict. */
  private toolOwner(name: string): Loaded | undefined {
    return [...this.loaded.values()].find(l => l.extension.tools?.some(tool => tool.name === name));
  }
  ownsNativeTool(name: string): boolean { return this.toolOwner(name) !== undefined; }
  /** Install as a mandatory host extension, including for conversations with explicit selections. */
  authorityExtension(): Extension {
    return defineExtension({ name: "promi.plugin-authority", hooks: [hook(ToolTask, {
      beforeTool: async (call, api, ctx) => {
        if (this.ownsNativeTool(call.name) && !(await this.toolAuthority(call, api.taskId, ctx, api.conversationId)).allowed) return { block: "Plugin source/task authority denied" };
        return undefined;
      },
    })] });
  }
  /** Require the SAME actual Harness composite; standalone registry tests cannot mint host ingress. */
  assertHostPrivateAuthority(owner: NativePrivateAuthority): void {
    if (this.options.privateAuthority !== owner) throw new Error("Host/plugin private authority mismatch");
  }
  /** Classification only. The private original host closure AND toolAuthority are still required. */
  hostToolSource(name: string): NativePluginSource | undefined {
    const loaded = [...this.loaded.values()].find(l => l.hostTools.has(name));
    if (!loaded) return;
    this.assertLoaded(loaded); return loaded.source;
  }
  /** Must compose with the parent's PermissionPolicy in ALL three phases, using its fifth taskId. */
  async toolAuthority(call: Pick<ToolHookCall, "name">, taskId: TaskId, ctx: NativeContext, conversation?: ToolExecutionApi["conversationId"]): Promise<{ allowed: boolean; revision: string }> {
    const loaded = this.toolOwner(call.name);
    const turn = conversation === undefined ? undefined : this.turns.get(conversation);
    if (!loaded || (turn && turn.revisions.get(loaded.source.plugin) !== loaded.source.revision)) {
      return { allowed: false, revision: "native-source-unavailable" };
    }
    try { this.retainLoaded(loaded, taskId, ctx); }
    catch { return { allowed: false, revision: "native-source-unavailable" }; }
    const revision = loaded.source.revision;
    if (!loaded.hostTools.has(call.name)) return { allowed: true, revision };
    if (!this.harness) return { allowed: false, revision };
    // Actual durable ownership, not call.parent, tool-name hiding, model-provided IDs or prompt text.
    const seen = new Set<TaskId>(); let current: TaskId | undefined = taskId;
    while (current && seen.size < 64 && !seen.has(current)) {
      seen.add(current); const task: Awaited<ReturnType<Harness["getTask"]>> = await this.harness.getTask(current, ctx);
      if (!task || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing") break;
      const grant = this.hostGrants.get(current);
      if (grant && grant.revision === revision && grant.tool === call.name && grant.conversation === task.conversationId && this.options.hostTaskKinds?.includes(task.kind as `promi.${string}`)) {
        try { this.retainLoaded(loaded, taskId, ctx); return { allowed: true, revision }; }
        catch { return { allowed: false, revision }; }
      }
      current = task.owner;
    }
    return { allowed: false, revision };
  }
  /** Host-only ingress may grant ONE source/tool to an existing protected native task. Not a tool. */
  async admitHostTask(taskId: TaskId, plugin: string, tool: string, ctx: NativeContext): Promise<() => void> {
    const loaded = this.loaded.get(plugin), task = await this.harness?.getTask(taskId, ctx);
    if (!loaded || !loaded.hostTools.has(tool) || !task || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing" || !this.options.hostTaskKinds?.includes(task.kind as `promi.${string}`)) throw new Error("Host action task lacks source-owned authority");
    // Keep the actual source incarnation pinned through the host task's own final commit,
    // not merely the child ToolTask execution. This does not mint a private owner.
    this.retainLoaded(loaded, taskId, ctx);
    if (this.hostGrants.has(taskId)) throw new Error("Host action task already admitted");
    const grant = { revision: loaded.source.revision, tool, conversation: task.conversationId };
    this.hostGrants.set(taskId, grant);
    return () => { if (this.hostGrants.get(taskId) === grant) this.hostGrants.delete(taskId); };
  }
}
