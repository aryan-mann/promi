import { randomUUID } from "node:crypto";
import { configure, defineExtension, defineTask, NestedCallDoc, ToolTask, context,
  type Conversation, type Harness, type JsonObject, type NestedToolExecutionResult,
  type TaskRuntime, type TaskId, type ToolTaskResult, type Extension, type ToolRegistration,
} from "@promi/runtime/native";
import type { NativePluginManager } from "../plugins/manager.js";
import { ready } from "./state.js";
import { canonical, type PermissionPolicy } from "@promi/runtime";
import { AgentDoc, type ConversationId, type TaskGraph } from "@promi/runtime/native";
import type { NativeRootCallAuthority } from "./root-call-authority.js";
import type { NativePrivateAuthority, RetainedSourceGuard } from "../../vault/private-authority.js";
import { NativeHostActionFence } from "./host-action-fence.js";

const bg = context.BACKGROUND_CONTEXT;
type Runtime = TaskRuntime<{ nonce: string }, { phase: "run" }, null, object>;
type RootPin = Awaited<ReturnType<NativeRootCallAuthority["proveRoot"]>>;
type ActionSource = { kind: "plugin"; plugin: string; revision: string } | { kind: "mcp-app" };
type Action = { root: RootPin; outer: TaskId; outerNonce: string; tool: string; arguments: string; source: ActionSource };
type ActionProof = { publicId: string; interactive: boolean; guard: RetainedSourceGuard; appRoot?: RootPin };
type Invocation = { taskId?: TaskId<null>; toolTaskId?: TaskId<ToolTaskResult>; models?: Runtime["models"]; action?: Action; assertCurrent(): void; run(runtime: Runtime, ctx: context.Context): Promise<void> };
/** Genuine owned native task lifetime. Host authority and private results stay in closures.
 * The ToolTask ingress remains DISABLED until its real-native tests are executed by parent.
 * Do not advertise hostActionIngressReady merely because these artifacts exist. */
export function createNativeHostOperations(options: { verifiedToolIngress?: boolean; authority?: {
  privateAuthority: NativePrivateAuthority; roots(): NativeRootCallAuthority; plugins(): NativePluginManager;
} } = {}) {
  let engine: Harness | undefined;
  const pending = new Map<string, Invocation>();
  const proofs = new Map<TaskId, Promise<ActionProof>>();
  const appTools = new Map<TaskId, Invocation>();
  const denied = () => new Error("Original private host admission unavailable; explicitly retry");
  async function provePolicy(call: Parameters<PermissionPolicy>[0], conversationId: ConversationId, ctx: context.Context, taskId: TaskId, models: Parameters<PermissionPolicy>[5]) {
    const authority = options.authority;
    if (!authority) return;
    const plugins = authority.plugins();
    plugins.assertHostPrivateAuthority(authority.privateAuthority);
    // Classification is NOT a grant. A missing genuine closure below always denies.
    if (!plugins.hostToolSource(call.name) && !appTools.has(taskId)) return;
    authority.privateAuthority.assertTask(taskId, models);
    let opening = proofs.get(taskId);
    if (!opening) {
      opening = capture(); proofs.set(taskId, opening);
      void opening.catch(() => authority.privateAuthority.revokeTask(taskId));
    }
    const proof = await opening;
    proof.guard.assertCurrent();
    // Permission phases must name the SAME actual payload, not just the same task ID.
    const current = await engine!.getTask(taskId, ctx);
    if (!current || current.conversationId !== conversationId || current.kind !== ToolTask.definition.name ||
        canonical(current.input) !== canonical({ kind: "nested", parent: current.owner, parentCallId: `host-${current.owner}`, key: "action", progress: false,
          call: { type: "toolCall", id: `host-${current.owner}/action`, name: call.name, arguments: call.arguments } })) {
      authority.privateAuthority.revokeTask(taskId); throw denied();
    }
    proof.guard.assertCurrent(); return proof;

    async function capture() {
      if (!engine) throw denied();
      const harness = engine;
      const ownerSignal = authority!.privateAuthority.assertTask(taskId, models);
      ownerSignal.addEventListener("abort", () => proofs.delete(taskId), { once: true });
      const evidence = await harness.commit(async tx => {
        const tool = await tx.task(taskId);
        if (!tool || tool.kind !== ToolTask.definition.name || tool.conversationId !== conversationId || !tool.owner) throw denied();
        const host = await tx.task(tool.owner), owned = await tx.conversation(conversationId);
        if (!host || host.kind !== task.definition.name || host.conversationId !== conversationId || host.owner || !owned?.owner) throw denied();
        const nonce = typeof host.input === "object" && host.input !== null && !Array.isArray(host.input) ? host.input.nonce : undefined;
        if (typeof nonce !== "string") throw denied();
        const invocation = pending.get(nonce), action = invocation?.action;
        if (!invocation || invocation.taskId !== host.id || invocation.toolTaskId !== taskId || !action || owned.owner.taskId !== action.outer || owned.owner.conversationId !== action.root.principal.conversationId ||
            action.tool !== call.name || action.arguments !== canonical(call.arguments)) throw denied();
        const outer = await tx.task(action.outer);
        if (!outer) throw denied();
        const root = await tx.conversation(outer.conversationId);
        if (outer.kind !== task.definition.name || outer.conversationId !== action.root.principal.conversationId || outer.owner || !root || root.owner ||
            pending.get(action.outerNonce)?.taskId !== outer.id || canonical(outer.input) !== canonical({ nonce: action.outerNonce })) throw denied();
        const slot = await tx.doc(NestedCallDoc, host.id, "action", null);
        if (slot.taskId !== taskId) throw denied();
        return { invocation, action, nonce, host: host.id };
      }, ctx);
      const { invocation, action, nonce } = evidence;
      const check = () => {
        invocation.assertCurrent(); action.root.assertCurrent();
        if (pending.get(nonce) !== invocation || invocation.taskId !== evidence.host || invocation.toolTaskId !== taskId ||
            pending.get(action.outerNonce)?.taskId !== action.outer) throw denied();
        if (action.source.kind === "mcp-app") {
          if (appTools.get(taskId) !== invocation) throw denied();
        } else {
          const current = plugins.hostToolSource(call.name);
          if (current?.plugin !== action.source.plugin || current.revision !== action.source.revision) throw denied();
        }
      };
      const fence = new NativeHostActionFence([ownerSignal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])], check);
      try {
        // Ancestry and original owned conversation incarnation remain live through afterTool
        // and the native final acceptance commit. Never rebaseline after ABA.
        await fence.observe<TaskGraph>(observer => harness.observeTaskGraph(observer, bg), graph => {
          return [taskId, evidence.host, action.outer].map(id => {
            const node = graph.tasks[String(id)];
            if (!node || node.abortRequested || node.blocked || node.state.status === "completing") throw denied();
            if (id === action.outer && !node.conversations.includes(conversationId)) throw denied();
            return { id: node.id, kind: node.kind, conversationId: node.conversationId, owner: node.owner ?? null };
          });
        });
        await fence.observe<Readonly<ReturnType<typeof AgentDoc.definition.initial>>>(observer => harness.observeDoc(AgentDoc, conversationId, observer, bg), value => value);
        await fence.observe<Readonly<ReturnType<typeof NestedCallDoc.definition.initial>>>(observer => harness.observeDoc(NestedCallDoc, evidence.host, "action", observer, bg), value => value.taskId);
        if (action.source.kind === "plugin") {
          const source = await plugins.toolAuthority(call, taskId, ctx);
          if (!source.allowed || source.revision !== action.source.revision) throw denied();
        }
        check();
        const guard = authority!.privateAuthority.retainSource(taskId, "promi.original-host-action", () => fence);
        guard.assertCurrent();
        return { publicId: action.root.principal.chatId, interactive: action.root.principal.interactive && !action.root.principal.automation,
          guard, ...(action.source.kind === "mcp-app" ? { appRoot: action.root } : {}) };
      } catch (error) { fence.dispose(); throw error; }
    }
  }
  const task = defineTask<{ nonce: string }, { phase: "run" }, null>({
    name: "promi.host-operation", version: 1, initial: () => ({ phase: "run" }),
    phases: { run: async (t, r, ctx) => {
      const invocation = pending.get(t.input.nonce);
      if (!invocation || invocation.taskId !== r.taskId) return r.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Private host authority expired; explicitly retry this action" } } }), ctx);
      invocation.assertCurrent(); await invocation.run(r, ctx); invocation.assertCurrent();
      await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
    } },
    abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  async function run<T>(conversation: Conversation, publicId: string, identity: string, operation: (r: Runtime, ctx: context.Context) => Promise<T>,
    assertCurrent: () => void, signal?: AbortSignal): Promise<T> {
    if (!engine) throw new Error("Native host operations are not bound");
    const harness = engine, nonce = randomUUID();
    const result: { current?: { value: T } } = {}; let id: TaskId<null> | undefined;
    const invocation: Invocation = { assertCurrent, run: async (r, ctx) => { result.current = { value: await operation(r, ctx) }; } };
    pending.set(nonce, invocation);
    const abort = () => { if (id) void harness.abortTask(id, bg).catch(() => {}); };
    try {
      signal?.throwIfAborted();
      id = await conversation.commit(async tx => {
        await ready(tx, conversation.id, publicId, identity); assertCurrent();
        invocation.taskId = await tx.createTask(task, { nonce }, { conversationId: conversation.id, ownership: { kind: "conversation" }, abandonOnRestart: true });
        return invocation.taskId;
      }, bg);
      signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
      harness.resume(); const receipt = await harness.waitForTask(id, bg);
      if (receipt.state.outcome.status !== "completed" || !result.current) throw new Error("The host action did not complete; inspect its effects before retrying");
      return result.current.value;
    } finally { signal?.removeEventListener("abort", abort); pending.delete(nonce); }
  }
  async function invokeTool(r: Runtime, ctx: context.Context, name: string, args: JsonObject, check: () => void,
    admission?: Invocation): Promise<NestedToolExecutionResult> {
    let child: TaskId<ToolTaskResult> | undefined;
    try {
      await r.commit(async tx => {
        check(); const slot = await tx.doc(NestedCallDoc, r.taskId, "action", null);
        child = await tx.createTask(ToolTask, { kind: "nested", parent: r.taskId, parentCallId: `host-${r.taskId}`, key: "action", progress: false,
          call: { type: "toolCall", id: `host-${r.taskId}/action`, name, arguments: args },
        }, { ownership: { kind: "task", taskId: r.taskId }, abandonOnRestart: true });
        if (admission) {
          admission.toolTaskId = child;
          if (admission.action?.source.kind === "mcp-app") appTools.set(child, admission);
        }
        slot.taskId = child;
      }, ctx);
      if (!child) throw new Error("Native child task admission failed");
      await r.waitForTask(child, ctx);
      const slot = await r.snapshot(NestedCallDoc, r.taskId, "action", ctx);
      if (!slot?.result) throw new Error("Native tool result unavailable");
      check(); return slot.result;
    } finally { if (child) appTools.delete(child); }
  }
  async function ownedTool(r: Runtime, ctx: context.Context, conversation: Conversation, publicId: string, identity: string,
    extension: Extension, tool: ToolRegistration, args: JsonObject, source: ActionSource, check: () => void) {
    const authority = options.authority;
    if (!authority) throw denied();
    const root = await authority.roots().proveRoot(r.taskId, r.conversationId, r.models, ctx);
    if (source.kind === "mcp-app" && (!root.principal.interactive || root.principal.unattended || root.principal.automation)) throw denied();
    const rootSignal = authority.privateAuthority.assertTask(r.taskId, r.models);
    const actionCheck = () => { check(); root.assertCurrent(); };
    authority.privateAuthority.retainSource(r.taskId, "promi.host-source-admission", () => new NativeHostActionFence([rootSignal], actionCheck));
    const outer = await r.getTask(r.taskId, ctx);
    const outerNonce = outer && typeof outer.input === "object" && outer.input !== null && !Array.isArray(outer.input) ? outer.input.nonce : undefined;
    if (typeof outerNonce !== "string" || pending.get(outerNonce)?.taskId !== r.taskId) throw denied();
    const parentAgent = await r.agent(ctx);
    const guards = ["promi.plugin-authority", "promi.host-operations", "promi.permissions"].map(name => r.registry.extension(name));
    if (guards.some(e => !e)) throw new Error("Mandatory host-action guards are unavailable");
    const nonce = randomUUID();
    let result: NestedToolExecutionResult | undefined, child: TaskId<null> | undefined;
    const invocation: Invocation = { assertCurrent: actionCheck,
      action: { root, outer: r.taskId, outerNonce, tool: tool.name, arguments: canonical(args), source },
      run: async (owned, childContext) => {
        const signal = authority.privateAuthority.assertTask(owned.taskId, owned.models);
        invocation.models = owned.models;
        authority.privateAuthority.retainSource(owned.taskId, "promi.host-root-admission", () => new NativeHostActionFence([signal], actionCheck));
        const release = source.kind === "plugin" ? await authority.plugins().admitHostTask(owned.taskId, source.plugin, tool.name, childContext) : undefined;
        try { result = await invokeTool(owned, childContext, tool.name, args, actionCheck, invocation); }
        finally { release?.(); }
      } };
    pending.set(nonce, invocation);
    try {
      await r.commit(async tx => {
        await ready(tx, conversation.id, publicId, identity); actionCheck();
        const owned = await tx.createConversation({ ownership: { kind: "task", taskId: r.taskId } });
        const extensions = [extension, ...guards].filter((e): e is Extension => e !== undefined);
        await configure(tx, owned.id, { extensions, tools: [tool], modelTools: [], model: null, cwd: parentAgent.cwd });
        actionCheck();
        child = await tx.createTask(task, { nonce }, { conversationId: owned.id, ownership: { kind: "conversation" }, abandonOnRestart: true });
        invocation.taskId = child;
      }, ctx, { beforeCommit: actionCheck });
      if (!child) throw denied();
      const ended = await r.waitForTask(child, ctx);
      if (ended.state.outcome.status !== "completed" || !result) throw new Error("Owned native action failed; inspect its effects before retrying");
      actionCheck();
      return result;
    } finally { pending.delete(nonce); }
  }
  return {
    // A native definition token is metadata, never the pending original closure/grant.
    task,
    extension: defineExtension({ name: "promi.host-operations", tasks: [task] }),
    kind: "promi.host-operation" as const,
    provePolicy,
    /** EnvTarget has no Models/task API. Authenticate the ACTUAL Models captured by
     * the original owned host invocation, not an ID/kind hint. This grants NO I/O. */
    async environmentScope(conversationId: ConversationId) {
      if (!engine || !options.authority) return;
      const authority = options.authority;
      const matches = [...pending.entries()].filter(([, invocation]) => invocation.action && invocation.taskId && invocation.models);
      for (const [nonce, invocation] of matches) {
        const action = invocation.action!;
        const found = await engine.commit(async tx => {
          const host = await tx.task(invocation.taskId!), conversation = await tx.conversation(conversationId);
          if (!host || host.conversationId !== conversationId) return false;
          if (host.kind !== task.definition.name || host.owner || host.abortRequested || host.state.status === "terminal" || host.state.status === "completing" ||
              conversation?.owner?.taskId !== action.outer || conversation.owner.conversationId !== action.root.principal.conversationId || canonical(host.input) !== canonical({ nonce })) throw denied();
          const tool = invocation.toolTaskId && await tx.task(invocation.toolTaskId);
          const slot = await tx.doc(NestedCallDoc, host.id, "action", null);
          if (!tool || tool.owner !== host.id || tool.conversationId !== conversationId || tool.kind !== ToolTask.definition.name || slot.taskId !== tool.id) throw denied();
          return true;
        }, bg);
        if (!found) continue;
        const check = () => {
          authority.privateAuthority.assertTask(invocation.taskId!, invocation.models!);
          invocation.assertCurrent();
          if (pending.get(nonce) !== invocation || !invocation.toolTaskId) throw denied();
        };
        check(); return { assertCurrent: check };
      }
    },
    /** Only policy-captured ORIGINAL host proofs may route first private use or UI.
     * No new proof is minted from a conversation/task ID here. */
    async privateAttendance(taskId: TaskId) {
      const pendingProof = proofs.get(taskId);
      if (!pendingProof) return undefined;
      const proof = await pendingProof; proof.guard.assertCurrent();
      options.authority!.privateAuthority.assertTask(taskId);
      return { sessionId: proof.publicId, interactive: proof.interactive, fromMcpApp: proof.appRoot !== undefined, assertCurrent: proof.guard.assertCurrent };
    },
    get toolIngressReady() { return options.verifiedToolIngress === true && options.authority !== undefined; },
    bind(harness: Harness) { if (engine && engine !== harness) throw new Error("Already bound"); engine = harness; },
    run,
    mcpAppTool(conversation: Conversation, publicId: string, identity: string, extension: Extension, tool: ToolRegistration,
      args: JsonObject, check: () => void, signal: AbortSignal) {
      if (!options.verifiedToolIngress || !options.authority || !extension.tools?.includes(tool)) throw denied();
      const input = structuredClone(args);
      return run(conversation, publicId, identity,
        (r, ctx) => ownedTool(r, ctx, conversation, publicId, identity, extension, tool, input, { kind: "mcp-app" }, check), check, signal);
    },
    /** Public NON-SECRET args only. Private callbacks use run(), never ToolTask payloads.
     * Ordinary page calls keep the parent's normal tool filter. Hidden host actions execute
     * in a TASK-OWNED child conversation with only the exact approved source tool, no model
     * and no model tools. The ordinary chat's tools/modelTools are NEVER widened. */
    tool(conversation: Conversation, publicId: string, identity: string, plugins: NativePluginManager,
      plugin: string, name: string, args: JsonObject, assertCurrent: () => void, signal?: AbortSignal, hostOnly = true) {
      if (!options.verifiedToolIngress) throw new Error("This plugin action can't run in this version of Promi yet. Nothing was done.");
      if (hostOnly && (!options.authority || options.authority.plugins() !== plugins)) throw denied();
      if (hostOnly) plugins.assertHostPrivateAuthority(options.authority!.privateAuthority);
      // Detach caller-owned payload BEFORE any await. Private values must not enter this path.
      args = structuredClone(args);
      const source = plugins.source(plugin); if (!source) throw new Error("Plugin source unavailable");
      const check = () => {
        assertCurrent();
        if (plugins.source(plugin)?.revision !== source.revision || !plugins.isEnabled(plugin) ||
            (hostOnly && (plugins.hostToolSource(name)?.plugin !== plugin || plugins.hostToolSource(name)?.revision !== source.revision))) throw new Error("Plugin source changed; retry from its current page");
      };
      return run(conversation, publicId, identity, async (r, ctx): Promise<NestedToolExecutionResult> => {
        check();
        if (!hostOnly) return invokeTool(r, ctx, name, args, check);
        const extension = plugins.nativeContributions().find(e => e.name === `plugin.${plugin}`);
        const tool = extension?.tools?.find(t => t.name === name);
        if (!extension || !tool || tool.callers?.length !== 1 || tool.callers[0] !== "tools") throw new Error("Host action must name the source's tools-only native tool");
        return ownedTool(r, ctx, conversation, publicId, identity, extension, tool, args,
          { kind: "plugin", plugin, revision: source.revision }, check);
      }, check, signal);
    },
  };
}
export type NativeHostOperations = ReturnType<typeof createNativeHostOperations>;

/** Adapt genuine native program values to the retained SDK-free composer/audio parsers. */
export function nativeHostResult(result: NestedToolExecutionResult) {
  const value = result.structuredOutput;
  return { content: typeof value === "string" ? [{ type: "text" as const, text: value }] : Array.isArray(value) ? value : [],
    structuredContent: value, isError: result.isError };
}
