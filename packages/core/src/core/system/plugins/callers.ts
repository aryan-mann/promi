import { randomUUID } from "node:crypto";
import { canonical, type PermissionPolicy, type PromiRuntime } from "@promi/runtime";
import { context, NestedCallDoc, ToolTask, type Conversation, type JsonObject, type TaskId, type ToolTaskResult } from "@promi/runtime/native";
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
      taskId: Parameters<PermissionPolicy>[4], models: Parameters<PermissionPolicy>[5]) {
      const pin = await options.roots().proveRoot(taskId, conversation, models, ctx);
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
      check(); return { chatId: pin.principal.chatId, fromPage: !!page, interactive: pin.principal.interactive && !pin.principal.unattended, assertCurrent: check };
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
