// Isolated genuine host-action fixture. No live profile, inference, sign-in or installation.
// Real NativeHostOperations + NativePluginManager + NativePrivateAuthority + task Models +
// durableSecurity + ToolPolicyStore/SessionStore + native SQLite. No ()=>allow policy fixture.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createNativeFoundation, type PromiRuntime } from "@promi/runtime";
import { openPromiRuntime } from "@promi/runtime/node";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { context, defineExtension, defineTask, defineTool, hook, NestedCallDoc, schema, ToolTask,
  type JsonObject, type TaskId, type ConversationId } from "@promi/runtime/native";
import { afterEach, expect } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { NativeRootCallAuthority } from "../src/core/system/product-tools/root-call-authority.js";
import { durableSecurity } from "../src/core/security/durable-security.js";
import { durableFilesystem } from "../src/core/filesystem/durable-filesystem.js";
import { BashSupervisor } from "../src/core/bash/supervisor.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";

export const bg = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
export const args = { action: "capture", input: { kind: "none" }, draft: { text: "original", selectionStart: 0, selectionEnd: 0 } };
// Actual native task caller. No assistant transcript or fabricated ToolExecutionApi.
const Caller = defineTask<{ name: string; arguments: JsonObject }, { phase: "start" } | { phase: "done" }, string>({
  name: "test.host-security-caller", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: (t, r, ctx) => r.commit(async tx => {
      const slot = await tx.doc(NestedCallDoc, t.id, "ordinary", null);
      slot.taskId = await tx.createTask(ToolTask, { kind: "nested", parent: t.id, parentCallId: "ordinary", key: "ordinary", progress: false,
        call: { type: "toolCall", id: `ordinary-${t.id}`, name: t.input.name, arguments: t.input.arguments } }, { ownership: { kind: "task", taskId: t.id } });
      return { status: "waiting", checkpoint: { phase: "done" }, on: [slot.taskId], policy: "allSettled" };
    }, ctx),
    done: async (t, r, ctx) => { const slot = await r.snapshot(NestedCallDoc, t.id, "ordinary", ctx);
      await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: JSON.stringify(slot?.result) } }), ctx); },
  }, abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export async function fixture(pause?: "before" | "after", monitorJudge = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "promi-host-security-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const pluginRoot = join(root, "plugins", "capture"), effects = join(root, "effects.jsonl");
  await mkdir(join(pluginRoot, "com.promi"), { recursive: true });
  await writeFile(join(pluginRoot, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "capture", description: "Offline native host-action fixture",
    extensions: { "com.promi": { defaultEnabled: true,
      native: { contract: 1, entry: "./com.promi/entry.mjs", hostTools: ["hidden_capture"] },
      contributions: [{ kind: "composerAction", id: "capture", label: "Capture", input: "none", result: "insert", tool: "hidden_capture" }],
    } },
  }));
  await writeFile(join(pluginRoot, "com.promi/entry.mjs"), `
import {appendFileSync} from 'node:fs';
import {defineExtension,defineTool,schema} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
export default () => defineExtension({name:'plugin.capture',tools:[defineTool({
 name:'hidden_capture',description:'Host-only action',callers:['tools'],replay:'unsafe',
 parameters:schema.obj({action:schema.str(),input:schema.obj({kind:schema.str()}),draft:schema.obj({text:schema.str(),selectionStart:schema.num(),selectionEnd:schema.num()})}),
 async execute(args,api,ctx){
   if (!api.env) throw new Error('Actual host environment route missing');
   let environmentDenials = 0;
   for (const name of ['readTextFile','writeFile','exec','watch','createTempDir','renameFile','remove']) {
     try { await api.env[name]('/unused',ctx); throw new Error('AMBIENT_IO_GRANTED:'+name); }
     catch (error) { if (!String(error).includes('no ambient I/O capability')) throw error; environmentDenials++; }
   }
   api.models.getModelsOfType('chat'); // The ACTUAL task Models; metadata only, no model use.
   appendFileSync(${JSON.stringify(effects)},JSON.stringify({task:api.taskId,conversation:api.conversationId,text:args.draft.text,environmentDenials})+'\\n');
   return {output:[{type:'text',text:'HOST_ACCEPTED:'+args.draft.text}]};
 }
})]});`);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PLUGIN_DIRS: join(root, "plugins") } });
  for (const dir of requiredDirectories(paths)) await mkdir(dir, { recursive: true, mode: 0o700 });
  const store = SessionStore.load(paths.databaseFile); cleanup.push(() => store.close());
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const policies = new ToolPolicyStore(paths.databaseFile); cleanup.push(() => policies.close());
  const trust = new TrustedDirectories(paths, {});
  const supervisor = new BashSupervisor(); cleanup.push(() => supervisor.close());
  const automations = new AutomationManager(new AutomationStore(paths.databaseFile), { async execute() { throw new Error("No automation execution allowed"); } }, new LifecycleGate());
  cleanup.push(() => automations.close());
  let http = 0, judge = 0, messages = 0;
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async () => { http++; throw new Error("No HTTP permitted, including synthetic HTTP"); }));
  const native = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => native.close());
  // Only the model response is synthetic. Exercise real native generation to call
  // model-only codemode; a nested ToolTask must correctly refuse that caller kind.
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  native.setProvider(faux.provider);
  const model = native.models.getModels(faux.provider.id)[0];
  if (!model) throw new Error("Installed offline provider metadata missing");
  const row = { id: randomUUID(), kind: "chat" as const, title: "Host", sessionFile: "", createdAt: 1, updatedAt: 1 };
  store.upsert(row);
  const entered = gate(), release = gate();
  cleanup.push(() => release.resolve());
  let captured: { taskId: TaskId; conversationId: ConversationId } | undefined;
  let altered: (() => Promise<unknown>) | undefined;

  async function boot(withPause: boolean) {
    let roots!: NativeRootCallAuthority, manager!: NativePluginManager, runtime!: PromiRuntime, files!: ReturnType<typeof durableFilesystem>;
    const privateAuthority = new NativePrivateAuthority(native, { assertModelUse: taskId => roots.assertModelUse(taskId) });
    cleanup.push(() => privateAuthority.close());
    const host = createNativeHostOperations({ verifiedToolIngress: true, authority: { privateAuthority, roots: () => roots, plugins: () => manager } });
    const foundation = createNativeFoundation({ role: "Offline fixture; no inference is permitted" }); cleanup.push(() => foundation.close());
    // Actual native awaited hooks, selected as part of the mandatory original host extension.
    // This does not replace the host task, source guard, private owner, or PermissionPolicy.
    const extension = defineExtension({ ...host.extension, hooks: [hook(ToolTask, {
      beforeTool: async (call, api, ctx) => {
        if (call.name !== "hidden_capture") return;
        expect(() => privateAuthority.assertTask(api.taskId, native.models)).toThrow(); // service-root Models are not this task's Models
        captured = { taskId: api.taskId, conversationId: api.conversationId };
        altered = () => host.provePolicy({ ...call, arguments: { ...args, action: "CHANGED" } }, api.conversationId, ctx, api.taskId, api.models);
        if (withPause && pause === "before") { entered.resolve(); await context.awaitWithContext(release.promise, ctx); }
      },
      afterTool: async (call, result, _api, ctx) => {
        if (call.name === "hidden_capture" && withPause && pause === "after") { entered.resolve(); await context.awaitWithContext(release.promise, ctx); }
        return result;
      },
    })] });
    const attack = defineTool({ name: "ordinary_nested", description: "Attempt hidden nested call", parameters: schema.obj({}),
      async execute(_args, api, ctx) { const result = await api.executeTool("hidden_capture", args, ctx);
        return { output: [{ type: "text", text: result.isError ? "NESTED_DENIED" : "UNEXPECTED" }] }; } });
    const policy = durableSecurity({ runtime: () => runtime, store: policies, hosts: () => host,
      interactive: () => true, cwd: () => paths.workspaceDir,
      userMessages: async () => { messages++; return []; },
      judge: monitorJudge ? () => { judge++; throw new Error("Host branch must not acquire a judge"); } : undefined,
      attendance: async (input, ctx) => {
        try { await roots.proveRoot(input.taskId, input.conversationId, input.models, ctx); return "interactive"; }
        catch { return "invalid"; }
      },
    });
    const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, {
      models: native.models, beginModelOperation: privateAuthority.beginModelOperation,
      env: target => files.env(target),
      extensions: [...foundation.extensions, extension, defineExtension({ name: "test.host-attacks", tasks: [Caller], tools: [attack] })], policy,
    });
    cleanup.push(() => opened.close()); runtime = opened.runtime;
    files = durableFilesystem({ runtime: () => runtime, paths, config, supervisor,
      hosts: () => host, cwd: () => paths.workspaceDir,
      policy: id => trust.policy(id, () => store.get(id)?.trustedDirectories ?? [], paths.workspaceDir),
    });
    const { registry, secure } = runtime.pluginBindings();
    let startup = true, closed = false;
    manager = new NativePluginManager(paths, config, { registry, secure, privateAuthority,
      consent: source => source.root === pluginRoot,
      // Genuine startup/closed publication only. This fixture does NOT implement a live
      // reload barrier and refuses active publication rather than pretending waitForIdle suffices.
      withIdleRebind: async publish => { if (!startup && !closed) throw new Error("Active fixture reload is prohibited"); await publish(); },
      hostTaskKinds: [host.kind], hostActionIngressReady: true,
    });
    manager.bindHarness(runtime.engine); host.bind(runtime.engine);
    registry.install(manager.authorityExtension());
    await manager.reloadPlugins(); expect(manager.isEnabled("capture"), manager.problem("capture")).toBe(true); startup = false;
    roots = new NativeRootCallAuthority({ runtime, privateAuthority, store, policies, config, trustedDirectories: trust, automations, enabled: () => true });
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => { await opened.close(); closed = true; await manager.close(); })();
    cleanup.push(close);
    return { privateAuthority, host, manager, roots, runtime, opened, registry, close };
  }
  const b = await boot(true);
  const conversation = await b.runtime.create(row.id, { cwd: paths.workspaceDir, model: { provider: model.provider, modelId: model.id } });
  await conversation.commit(async tx => { Object.assign(await tx.doc(ProductChat, conversation.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) }); await ready(tx, conversation.id, row.id, rowIdentity(row)); }, bg);
  const agent = await conversation.agent(bg);
  await conversation.configure(b.manager.agentChange([...new Map([...agent.callable, ...agent.tools].map(t => [t.name, t])).values()], agent.tools), bg);
  const count = async () => { try { return (await readFile(effects, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line)); } catch (e) { if (e instanceof Error && "code" in e && e.code === "ENOENT") return []; throw e; } };
  const start = (payload: JsonObject = structuredClone(args), signal?: AbortSignal) => b.host.tool(conversation, row.id, rowIdentity(row), b.manager, "capture", "hidden_capture", payload, () => {}, signal, true);
  return { ...b, root, paths, store, policies, config, row, conversation, entered, release, count, start, boot,
    captured: () => { if (!captured) throw new Error("No actual native tool hook"); return captured; },
    alterPayload: () => { if (!altered) throw new Error("No actual native tool hook"); return altered(); },
    counters: () => ({ http, judge, messages }),
    async ordinaryCode(code: string) {
      faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" }), fauxAssistantMessage("Offline attack checked")]);
      const submitted = await b.runtime.submit(row.id, { type: "input", content: "Run the offline hidden-call check", requestId: randomUUID() });
      await submitted.wait(bg); await conversation.waitForIdle(bg);
      const entries = await conversation.entries({ order: "descending" }, 100, undefined, bg);
      const result = entries.items.flatMap(entry => entry.model ?? []).find(message => message.role === "toolResult" && message.toolName === "codemode");
      expect(result).toBeDefined();
      return result;
    },
    async ordinary(name: string, arguments_: JsonObject = {}) {
      const id = await conversation.commit(tx => tx.createTask(Caller, { name, arguments: arguments_ }, { ownership: { kind: "conversation" } }), bg);
      b.runtime.engine.resume(); return b.runtime.engine.waitForTask(id, bg);
    },
  };
}

