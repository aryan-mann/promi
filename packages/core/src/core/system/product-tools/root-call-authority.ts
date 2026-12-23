import { canonical, ConversationDirectory, type PromiRuntime } from "@promi/runtime";
import { AgentDoc, context, type ConversationId, type HostModelOperation,
  type Observation, type Observer, type TaskGraph, type TaskId } from "@promi/runtime/native";
import type { SessionStore } from "../../chats/session-store.js";
import type { ToolPolicyStore } from "../../security/tool-policies.js";
import type { ProductConfigStore } from "../../config/store.js";
import type { TrustedDirectories } from "../../filesystem/trusted-directories.js";
import type { AutomationManager } from "../../../features/automations/manager.js";
import { HistoryImports } from "../../chats/history-intent.js";
import { ProductChat, ready, rowIdentity, hash } from "./state.js";
import { NATIVE_PRODUCT_TOOL_NAMES, type ProductOwnership, type ProductResolution } from "./tools.js";
import type { ProductPrincipal } from "./tool-contracts.js";
import type { NativePrivateAuthority, NativeSourceGuard, RetainedSourceGuard } from "../../vault/private-authority.js";

const bg = context.BACKGROUND_CONTEXT;
const unavailable = () => new Error("Native caller authority is unavailable or changed");
type NativeContext = Parameters<ProductOwnership["resolve"]>[2];
type Request = Parameters<ProductOwnership["resolve"]>[0];
type BasePrincipal = Omit<ProductPrincipal, "source">;
type Pin = { principal: BasePrincipal; guard: RetainedSourceGuard };

/** Root product authority only. Child/plugin-delegated and restricted schedule grants
 * require their own concrete owners; this class never falls back to a parent alias.
 * This is deliberately NOT a complete production ProductOwnership implementation yet.
 * Source identity is NOT user consent to contact destinations or report task acceptance;
 * those publication owners must be installed separately before enabling such operations.
 */
export class NativeRootCallAuthority implements ProductOwnership {
  private readonly opening = new Map<TaskId, Promise<Pin>>();
  private readonly requests = new WeakMap<RetainedSourceGuard, string>();
  constructor(private readonly o: {
    runtime: PromiRuntime; privateAuthority: NativePrivateAuthority; store: SessionStore;
    policies: ToolPolicyStore; config: ProductConfigStore; trustedDirectories: TrustedDirectories;
    automations: AutomationManager;
    enabled(tool: string, principal: ProductPrincipal): boolean;
  }) {}

  async resolve(input: Request, api: Parameters<ProductOwnership["resolve"]>[1], ctx: NativeContext): Promise<ProductResolution> {
    if (input.taskId !== api.taskId || input.conversationId !== api.conversationId ||
        !NATIVE_PRODUCT_TOOL_NAMES.some(name => name === input.tool)) throw unavailable();
    // Reference identity authenticates the ACTUAL task Models against its real native owner.
    this.o.privateAuthority.assertTask(api.taskId, api.models);
    return this.resolveAuthenticated(input, ctx);
  }

  /** PermissionPolicy receives these IDs and this exact Models from the native kernel.
   * Reuse the same proof BEFORE a paid judge; never manufacture a ToolExecutionApi.
   */
  async provePolicy(input: Request, models: HostModelOperation["models"], ctx: NativeContext): Promise<ProductResolution> {
    if (!NATIVE_PRODUCT_TOOL_NAMES.some(name => name === input.tool)) throw unavailable();
    this.o.privateAuthority.assertTask(input.taskId, models);
    return this.resolveAuthenticated(input, ctx);
  }

  private async resolveAuthenticated(input: Request, ctx: NativeContext): Promise<ProductResolution> {
    const pin = await this.ensure(input.taskId, input.conversationId, ctx);
    const registration = this.o.runtime.captureProductRegistration(input.tool);
    const principal: ProductPrincipal = Object.freeze({ ...pin.principal, source: registration.source });
    const assertCurrent = () => {
      pin.guard.assertCurrent(); registration.assertCurrent();
      if (!this.o.enabled(input.tool, principal)) throw unavailable();
    };
    const retained = this.o.privateAuthority.retainSource(input.taskId, "promi.product.registration", () => {
      const disabled = new AbortController();
      const unsubscribe = this.o.config.subscribe(() => {
        try { if (!this.o.enabled(input.tool, principal)) disabled.abort(); } catch { disabled.abort(); }
      });
      return { signal: AbortSignal.any([registration.signal, disabled.signal]), assertCurrent,
        assertFresh: async () => { await pin.guard.assertFresh(); assertCurrent(); },
        dispose() { unsubscribe(); disabled.abort(); },
      };
    });
    const fingerprint = hash({ tool: input.tool, arguments: input.arguments });
    const original = this.requests.get(retained);
    if (original !== undefined && original !== fingerprint) { this.o.privateAuthority.revokeTask(input.taskId); throw unavailable(); }
    this.requests.set(retained, fingerprint);
    retained.assertCurrent();
    return { principal, assertCurrent: retained.assertCurrent };
  }

  /** Genuine kernel policy entry for non-product root tools; no source API is fabricated. */
  async proveRoot(taskId: TaskId, conversationId: ConversationId, models: HostModelOperation["models"], ctx: NativeContext) {
    this.o.privateAuthority.assertTask(taskId, models);
    const pin = await this.ensure(taskId, conversationId, ctx);
    pin.guard.assertCurrent();
    return { principal: pin.principal, assertCurrent: pin.guard.assertCurrent };
  }

  /** Called only from the authenticated native factory's actual first-model-use path.
   * No inference occurs here. Shared private HTTP marker use does NOT invoke this method.
   */
  async assertModelUse(taskId: TaskId): Promise<void> {
    this.o.privateAuthority.assertTask(taskId);
    const task = await this.o.runtime.engine.getTask(taskId, bg);
    if (!task) throw unavailable();
    const pin = await this.ensure(taskId, task.conversationId, bg);
    await pin.guard.assertFresh();
  }

  private ensure(taskId: TaskId, conversationId: ConversationId, ctx: NativeContext): Promise<Pin> {
    const signal = this.o.privateAuthority.assertTask(taskId);
    let promise = this.opening.get(taskId);
    if (!promise) {
      promise = this.capture(taskId, conversationId, signal, ctx).catch(() => {
        // No later resolver may replace an original failed source admission.
        this.o.privateAuthority.revokeTask(taskId); this.opening.delete(taskId); throw unavailable();
      });
      this.opening.set(taskId, promise);
    }
    return promise.then(pin => {
      if (pin.principal.conversationId !== conversationId) throw unavailable();
      pin.guard.assertCurrent(); return pin;
    });
  }

  private async capture(taskId: TaskId, conversationId: ConversationId, ownerSignal: AbortSignal, ctx: NativeContext): Promise<Pin> {
    const engine = this.o.runtime.engine, controller = new AbortController();
    const signal = AbortSignal.any([ownerSignal, controller.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
    const cleanups: (() => void)[] = [];
    const revoke = () => { controller.abort(); };
    const alive = () => { signal.throwIfAborted(); };
    let disposed = false;
    const dispose = () => {
      if (disposed) return; disposed = true; controller.abort();
      for (const cleanup of cleanups.splice(0)) cleanup();
      this.opening.delete(taskId);
    };
    /** Every adoption is inspected, including advances BEFORE attachment resolves.
     * We never rebaseline after a changed-then-restored native document incarnation.
     */
    async function observe<T>(attach: (observer: Observer<T>) => Promise<Observation<T> | undefined>, select: (value: T) => unknown): Promise<T> {
      let initial: string | undefined;
      const early: string[] = [];
      const observation = await attach({
        advance(call) {
          if (call.kind !== "value" || call.retired) { revoke(); return; }
          try {
            const value = canonical(select(call.value));
            if (initial === undefined) { if (early.length >= 32) revoke(); else early.push(value); }
            else if (value !== initial) revoke();
          } catch { revoke(); }
        }, end: revoke,
      });
      if (!observation) throw unavailable();
      cleanups.push(() => observation.detach());
      initial = canonical(select(observation.value));
      if (early.some(value => value !== initial)) revoke();
      alive(); return observation.value;
    }
    try {
      alive();
      const directory = await observe<Readonly<ReturnType<typeof ConversationDirectory.definition.initial>>>(observer => engine.observeDoc(ConversationDirectory, observer, bg), value =>
        value.chats.filter(item => item.id === conversationId).map(item => ({ publicId: item.publicId, id: item.id })));
      const mappings = directory.chats.filter(item => item.id === conversationId);
      if (mappings.length !== 1) throw unavailable();
      const publicId = mappings[0]!.publicId;
      const epoch = this.o.store.productRoleEpoch(publicId);
      const row = this.o.store.get(publicId), membership = this.o.store.projectForChat(publicId);
      if (!row || this.o.store.productRoleEpoch(publicId) !== epoch) throw unavailable();
      const identity = rowIdentity(row);
      this.o.policies.snapshot(); // Validate actual global policy bytes before capturing any new source.
      const policy = `${this.o.policies.revision()}:${this.o.policies.chatOverrides(publicId).revision}:${this.o.policies.authorityRevision(publicId)}`;
      const role: ProductPrincipal["role"] = row.kind === "profile" ? "main" : membership?.role === "coordinator"
        ? "coordinator" : membership?.role === "thread" ? "project-worker" : "chat";
      const sourceState = await observe<Readonly<ReturnType<typeof ProductChat.definition.initial>>>(observer => engine.observeDoc(ProductChat, conversationId, observer, bg), value =>
        ({ phase: value.phase, publicId: value.publicId, rowIdentity: value.rowIdentity, legacy: value.legacy }));
      if (sourceState.phase !== "ready" || sourceState.publicId !== publicId || sourceState.rowIdentity !== identity) throw unavailable();
      await observe<Readonly<ReturnType<typeof HistoryImports.definition.initial>>>(observer => engine.observeDoc(HistoryImports, observer, bg), value => value.items.filter(item => item.publicId === publicId));
      await observe<Readonly<ReturnType<typeof AgentDoc.definition.initial>>>(observer => engine.observeDoc(AgentDoc, conversationId, observer, bg), value => value);
      let rootTaskId: TaskId | undefined;
      const graphIdentity = (graph: TaskGraph) => {
        const path: { id: TaskId; owner: TaskId | null; conversation: ConversationId; kind: string }[] = [];
        let current = taskId;
        const seen = new Set<TaskId>();
        for (let depth = 0; depth < 64; depth++) {
          if (seen.has(current)) throw unavailable(); seen.add(current);
          const node = graph.tasks[String(current)];
          if (!node || node.conversationId !== conversationId || node.abortRequested || node.blocked || node.state.status === "completing" || node.kind === "promi.scheduled-return") throw unavailable();
          path.push({ id: node.id, owner: node.owner ?? null, conversation: node.conversationId, kind: node.kind });
          if (node.owner === undefined) { rootTaskId = node.id; return path; }
          current = node.owner;
        }
        throw unavailable();
      };
      // Throwing observers are forbidden by native APIs: revoke and use a fixed invalid selector.
      const graphSelect = (value: TaskGraph) => { try { return graphIdentity(value); } catch { revoke(); return "invalid"; } };
      await observe(observer => engine.observeTaskGraph(observer, bg), graphSelect);
      if (rootTaskId === undefined) throw unavailable();
      await engine.commit(async tx => {
        const task = await tx.task(taskId), conversation = await tx.conversation(conversationId);
        if (!task || task.conversationId !== conversationId || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing" || !conversation || conversation.owner) throw unavailable();
        await ready(tx, conversationId, publicId, identity);
      }, bg);
      const principal: BasePrincipal = Object.freeze({ taskId, conversationId, rootTaskId, chatId: publicId,
        role, temporary: row.temporary === true, automation: this.o.automations.isRunChat(publicId),
        unattended: false, interactive: !this.o.automations.isRunChat(publicId), ...(membership ? { projectId: membership.project.id } : {}),
      });
      const filesystem = this.o.trustedDirectories.policy(publicId, () => this.o.store.get(publicId)?.trustedDirectories ?? [], row.cwd);
      const access = canonical(filesystem.describe());
      cleanups.push(filesystem.subscribe(() => { try { if (canonical(filesystem.describe()) !== access) revoke(); } catch { revoke(); } }));
      // SQL tombstones and policy revisions are authoritative, including other connections.
      const assertCurrent = () => {
        alive();
        if (this.o.store.productRoleEpoch(publicId) !== epoch ||
            `${this.o.policies.revision()}:${this.o.policies.chatOverrides(publicId).revision}:${this.o.policies.authorityRevision(publicId)}` !== policy ||
            canonical(filesystem.describe()) !== access) { revoke(); throw unavailable(); }
      };
      const guard: NativeSourceGuard = { signal, assertCurrent,
        // Native calls this during guarded commits too: never nest a Harness read.
        // Synchronous adoption observers cover native state, SQL counters cover roles/policy.
        assertFresh: async () => { assertCurrent(); }, dispose,
      };
      assertCurrent();
      const retained = this.o.privateAuthority.retainSource(taskId, "promi.product.root-principal", () => guard);
      return { principal, guard: retained };
    } catch { dispose(); throw unavailable(); }
  }
}
