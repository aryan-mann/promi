import { randomUUID } from "node:crypto";
import { canonical, type PermissionPolicy, type PromiRuntime } from "@promi/runtime";
import { context, NestedCallDoc, ToolTask, type Conversation, type Extension, type JsonObject, type TaskId, type ToolTaskResult } from "@promi/runtime/native";
import { consumeRuntimeAppApproval, type RuntimeAppTarget, type RuntimeOperation } from "../../apps/access.js";
import type { LifecycleGate } from "../../lifecycle/gate.js";
import type { NativePluginInvocation, NativeContext } from "./contract.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";
import type { NativeHostOperations } from "../product-tools/host-operations.js";
import type { NativePluginManager } from "./manager.js";
import { NativeHostActionFence } from "../product-tools/host-action-fence.js";
const bg = context.BACKGROUND_CONTEXT;
type Root = Awaited<ReturnType<NativeRootCallAuthority["proveRoot"]>>;
type Page = { parent: TaskId; task: TaskId; conversation: Conversation["id"]; callId: string; name: string; arguments: JsonObject; root: Root; check(): void };

export interface NativePluginCaller {
  readonly chatId: string | null;
  readonly rootTaskId?: Root["principal"]["rootTaskId"];
  readonly fromPage: boolean;
  /** A person can answer a prompt in this chat now (not in an unattended run). */
  readonly interactive: boolean;
  assertCurrent(): void;
}

/** Metadata attribution, never a policy allow verdict. Root proofs come ONLY from actual
 * kernel policy Models; page proofs ONLY from the original authenticated service closure.
 * No task-kind hint, conversation-ID alias, model argument or source name mints a caller. */
export function createNativePluginCallers(options: {
  runtime(): PromiRuntime; roots(): NativeRootCallAuthority; privateAuthority: NativePrivateAuthority;
  hostOperations: NativeHostOperations; plugins(): NativePluginManager;
}) {
  // Dedicated host roots. An app never receives a plugin caller, a page grant,
  // or the ability to delegate its approved operation to a second ToolTask.
  const apps = new Map<Root["principal"]["rootTaskId"], {
    task: TaskId; payload: string; input: string; signal: AbortSignal;
    assertCurrent(): void; revalidate(): void;
  }>();
  const unavailable = () => new Error("Original runtime app admission unavailable");
  let sources: Map<RuntimeOperation["name"], Extension> | undefined;
  const roots = new Map<TaskId, Root>();
  const pages = new Map<TaskId, Page>();
  const pageCallers = new Map<TaskId, Page>();
  async function pageAncestor(taskId: TaskId, conversationId: Conversation["id"], ctx: NativeContext) {
    const seen = new Set<TaskId>(); let current: TaskId | undefined = taskId;
    while (current && seen.size < 64 && !seen.has(current)) {
      seen.add(current);
      const task: Awaited<ReturnType<PromiRuntime["engine"]["getTask"]>> = await options.runtime().engine.getTask(current, ctx);
      if (!task || task.conversationId !== conversationId || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing") throw new Error("Page ancestry expired");
      const page = pages.get(current);
      if (page) { page.check(); return page; }
      current = task.owner;
    }
    return undefined;
  }
  return {
    /** Call from the real PermissionPolicy, with its real fifth/sixth arguments, before
     * delegating to the unchanged durableSecurity verdict. Never fabricate ToolExecutionApi.
     * Hidden host actions use hostOperations.provePolicy instead and must NOT call this. */
    async observeRootPolicy(conversation: Parameters<PermissionPolicy>[1], ctx: Parameters<PermissionPolicy>[2],
      taskId: Parameters<PermissionPolicy>[4], models: Parameters<PermissionPolicy>[5], call: Parameters<PermissionPolicy>[0]) {
      const pin = await options.roots().proveRoot(taskId, conversation, models, ctx);
      const parent = pin.principal.rootTaskId, app = apps.get(parent);
      // A stale nested receipt can only deny, never fall back to root attribution.
      if (!app && call.parent?.callId === `runtime-app-${parent}`) throw unavailable();
      if (app) {
        // Compare the effective call AFTER prepareArguments and all rewrite hooks,
        // including the actual secure execution wrapper's final payload.
        const task = await options.runtime().engine.getTask(taskId, ctx);
        if (taskId !== app.task || task?.owner !== parent || task.kind !== ToolTask.definition.name ||
          canonical(task.input) !== app.input || canonical(call) !== app.payload) throw unavailable();
        app.revalidate();
        options.privateAuthority.retainSource(taskId, "promi.runtime-app-result", owner =>
          new NativeHostActionFence([owner, app.signal], () => {
            pin.assertCurrent(); app.assertCurrent();
            if (apps.get(parent) !== app || canonical(call) !== app.payload) throw unavailable();
          }));
        return;
      }
      const existing = roots.get(taskId);
      if (existing) { existing.assertCurrent(); if (existing.principal.chatId !== pin.principal.chatId) throw new Error("Root caller changed"); }
      else {
        roots.set(taskId, pin);
        options.privateAuthority.assertTask(taskId, models).addEventListener("abort", () => roots.delete(taskId), { once: true });
      }
      pin.assertCurrent();
      const page = await pageAncestor(taskId, conversation, ctx);
      if (page) {
        pageCallers.set(taskId, page);
        options.privateAuthority.assertTask(taskId, models).addEventListener("abort", () => pageCallers.delete(taskId), { once: true });
        options.privateAuthority.retainSource(taskId, "promi.page-call-result", ownerSignal => new NativeHostActionFence([ownerSignal], () => {
          pin.assertCurrent(); page.check(); if (pages.get(page.task) !== page) throw new Error("Original page call expired");
        }));
      }
    },
    async resolve(invocation: NativePluginInvocation, ctx: NativeContext): Promise<NativePluginCaller> {
      invocation.assertCurrent(); ctx.abortSignal?.throwIfAborted();
      options.privateAuthority.assertTask(invocation.taskId);
      const page = pageCallers.get(invocation.taskId) ?? pages.get(invocation.taskId), pin = roots.get(invocation.taskId);
      if (!pin) throw new Error("No original root/page caller proof");
      pin.assertCurrent();
      const task = await options.runtime().engine.getTask(invocation.taskId, ctx);
      if (!task || task.conversationId !== invocation.conversationId || task.kind !== ToolTask.definition.name || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing") throw new Error("Plugin caller expired");
      if (page) {
        page.check();
        if (pages.get(page.task) !== page || invocation.conversationId !== page.conversation) throw new Error("Original page call expired");
      }
      if (page?.task === invocation.taskId) {
        if (task.owner !== page.parent || invocation.callId !== page.callId ||
          canonical(task.input) !== canonical({ kind: "nested", parent: page.parent, parentCallId: `page-${page.parent}`, key: "page", progress: false,
            call: { type: "toolCall", id: page.callId, name: page.name, arguments: page.arguments } })) throw new Error("Page caller does not match its original native task");
      }
      const check = () => { invocation.assertCurrent(); pin.assertCurrent(); page?.check(); if (page && pages.get(page.task) !== page) throw new Error("Original page call expired"); options.privateAuthority.assertTask(invocation.taskId); ctx.abortSignal?.throwIfAborted(); };
      check(); return { chatId: pin.principal.chatId, rootTaskId: pin.principal.rootTaskId, fromPage: !!page, interactive: pin.principal.interactive && !pin.principal.unattended, assertCurrent: check };
    },
    /** Called once at native initialization, after built-in registration and before
     * plugin publication. Never rediscover a replacement by a matching tool name. */
    bindRuntimeAppTools() {
      if (sources) return;
      const registry = options.runtime().pluginBindings().registry.snapshot();
      sources = new Map();
      const product = registry.extension("promi.product-tools"), waits = registry.extension("promi.wait-compat");
      if (product) sources.set("this_thread", product);
      if (waits) sources.set("schedule", waits);
    },
    async runtimeAppTarget(conversation: Conversation, publicId: string, identity: string,
      operation: RuntimeOperation, lifecycle: LifecycleGate): Promise<RuntimeAppTarget> {
      const runtime = options.runtime(), extension = sources?.get(operation.name);
      const original = extension?.tools?.find(t => t.name === operation.name);
      const agent = await conversation.agent(bg), selected = agent.extensions.at(-1);
      const effective = agent.callable.find(t => t.name === operation.name);
      if (!extension || !original || !effective || !selected || !agent.extensions.includes(extension)) throw unavailable();
      const guard = runtime.capturePermissionRegistration(selected);
      const tool = runtime.captureCoreRecoveryTool(extension, original, effective);
      const target: RuntimeAppTarget = {
        signal: AbortSignal.any([guard.signal, tool.signal]),
        invoke(approval) {
          consumeRuntimeAppApproval(target, approval);
          const check = () => { approval.assertCurrent(); guard.assertCurrent(); tool.assertCurrent(); };
          return lifecycle.fresh(() => options.hostOperations.run(conversation, publicId, identity, async (r, ctx) => {
            const root = await options.roots().proveRoot(r.taskId, r.conversationId, r.models, ctx);
            const actor = root.principal;
            if (actor.chatId !== publicId || actor.rootTaskId !== r.taskId || actor.automation || actor.unattended || !actor.interactive) throw unavailable();
            const assertCurrent = () => { check(); root.assertCurrent(); };
            options.privateAuthority.retainSource(r.taskId, "promi.runtime-app", owner =>
              new NativeHostActionFence([owner, approval.signal], assertCurrent));
            const call = { type: "toolCall" as const, id: randomUUID(), name: operation.name, arguments: operation.args };
            const parentCallId = `runtime-app-${r.taskId}`;
            const input = { kind: "nested", parent: r.taskId, parentCallId, key: "runtime-app", progress: false, call } as const;
            let task: TaskId<ToolTaskResult> | undefined;
            try {
              await r.commit(async tx => {
                const slot = await tx.doc(NestedCallDoc, r.taskId, input.key, null);
                assertCurrent();
                task = await tx.createTask(ToolTask, input, { ownership: { kind: "task", taskId: r.taskId }, abandonOnRestart: true });
                slot.taskId = task;
                apps.set(r.taskId, { task, input: canonical(input), signal: approval.signal, assertCurrent,
                  revalidate: approval.revalidate, payload: canonical({ ...call, parent: { taskId: r.taskId, callId: parentCallId } }) });
              }, ctx, { beforeCommit: assertCurrent });
              if (!task) throw unavailable();
              await r.waitForTask(task, ctx);
              const slot = await r.snapshot(NestedCallDoc, r.taskId, input.key, ctx);
              assertCurrent();
              if (slot?.taskId !== task || slot.result?.taskId !== task) throw unavailable();
              return slot.result;
            } finally { apps.delete(r.taskId); }
          }, check, approval.signal), "runtime app tool");
        },
      };
      return target;
    },
    /** NativeProductDomain has already checked its session-bound bridge token, source
     * fingerprint, tools.call approval and allowlist. Preserve that exact `check` closure
     * through execution AND native final result publication. Never accept a token in args. */
    pageTool(conversation: Conversation, publicId: string, identity: string, plugin: string, name: string,
      args: JsonObject, check: () => void, signal?: AbortSignal) {
      args = structuredClone(args);
      const manager = options.plugins(), source = manager.activeSource(plugin);
      if (!source) throw new Error("Page source unavailable");
      const assertCurrent = () => { check(); if (manager.activeSource(plugin) !== source) throw new Error("Original page source changed"); signal?.throwIfAborted(); };
      return options.hostOperations.run(conversation, publicId, identity, async (r, ctx) => {
        assertCurrent();
        const root = await options.roots().proveRoot(r.taskId, r.conversationId, r.models, ctx);
        const parentSignal = options.privateAuthority.assertTask(r.taskId, r.models);
        const fence = new NativeHostActionFence([parentSignal, ...(signal ? [signal] : [])], () => { assertCurrent(); root.assertCurrent(); });
        options.privateAuthority.retainSource(r.taskId, "promi.page-call", () => fence);
        let id: TaskId<ToolTaskResult> | undefined;
        const callId = `page-${randomUUID()}`;
        try {
          await r.commit(async tx => {
            const slot = await tx.doc(NestedCallDoc, r.taskId, "page", null);
            assertCurrent(); root.assertCurrent();
            id = await tx.createTask(ToolTask, { kind: "nested", parent: r.taskId, parentCallId: `page-${r.taskId}`, key: "page", progress: false,
              call: { type: "toolCall", id: callId, name, arguments: args } }, { ownership: { kind: "task", taskId: r.taskId }, abandonOnRestart: true });
            slot.taskId = id;
            pages.set(id, { parent: r.taskId, task: id, conversation: r.conversationId, callId, name, arguments: args, root, check: assertCurrent });
          }, ctx);
          if (!id) throw new Error("Page native admission failed");
          await r.waitForTask(id, ctx);
          const slot = await r.snapshot(NestedCallDoc, r.taskId, "page", ctx);
          assertCurrent(); root.assertCurrent();
          if (!slot?.result) throw new Error("Page tool result unavailable; inspect effects before retrying");
          return slot.result;
        } finally { if (id) pages.delete(id); }
      }, assertCurrent, signal);
    },
  };
}
export type NativePluginCallers = ReturnType<typeof createNativePluginCallers>;
