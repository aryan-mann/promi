import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAppPaths } from "@promi/config";
import { createSchedules, type PromiRuntime } from "@promi/runtime";
import { defineExtension, hook, ToolTask } from "@promi/runtime/native";
import { openPromiRuntime } from "@promi/runtime/node";
import { RuntimeAppAccess } from "../src/core/apps/access.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { nativeScheduleProduct, NativeScheduleView } from "../src/core/scheduling/schedule-view.js";
import { createNativeWaitTools } from "../src/core/scheduling/wait-tools.js";
import { durableSecurity } from "../src/core/security/durable-security.js";
import { NativePermissionJudgeOwner } from "../src/core/security/permission-judge-owner.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { createNativePluginCallers } from "../src/core/system/plugins/callers.js";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { NativeRootCallAuthority } from "../src/core/system/product-tools/root-call-authority.js";
import { bg, ProductChat, rowIdentity } from "../src/core/system/product-tools/state.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { AutomationStore } from "../src/features/automations/store.js";

// Exercise real host ownership, nested ToolTask, schedule list, guard and policy
// with isolated SQLite. No renderer, app launch, provider, plugin or fake tool API.
it("binds one approved schedule read to its native call and refuses rewrites and policy denials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "promi-runtime-app-"));
  const cleanup: (() => unknown)[] = [() => rm(dir, { recursive: true, force: true })];
  const forbidden = (): never => { throw new Error("External authority unavailable in this fixture"); };
  try {
    const paths = createAppPaths({ home: dir, env: { PROMI_PROFILE_HOME: dir } });
    const lifecycle = new LifecycleGate();
    const store = SessionStore.load(paths.databaseFile); cleanup.push(() => store.close());
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
    const policies = new ToolPolicyStore(paths.databaseFile); cleanup.push(() => policies.close());
    const automations = new AutomationManager(new AutomationStore(paths.databaseFile), { execute: forbidden }, lifecycle);
    cleanup.push(() => automations.close());
    const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(forbidden));
    const models = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
    cleanup.push(() => models.close());
    const privateAuthority = new NativePrivateAuthority(models, { assertModelUse: forbidden }); cleanup.push(() => privateAuthority.close());
    let runtime!: PromiRuntime, roots!: NativeRootCallAuthority, rewrite = false, executions = 0;
    const hostOperations = createNativeHostOperations();
    const callers = createNativePluginCallers({ privateAuthority, hostOperations, runtime: () => runtime, roots: () => roots, plugins: forbidden });
    const judges = new NativePermissionJudgeOwner({ privateAuthority, runtime: () => runtime, roots: () => roots,
      recoverUnusedApprovals: true, policy: { allowed: () => false, configured: () => false } });
    const schedules = createSchedules({ product: nativeScheduleProduct({ row: id => store.get(id),
      assertAdmission: () => lifecycle.assertAdmission(), assertModel: forbidden }) });
    const phases: string[] = [];
    const policy = durableSecurity({ runtime: () => runtime, store: policies, judges, hosts: () => hostOperations,
      interactive: () => true, cwd: () => paths.workspaceDir, userMessages: forbidden,
      attendance: async (input, ctx) => {
        try {
          await callers.observeRootPolicy(input.conversationId, ctx, input.taskId, input.models, input.call);
          return "interactive";
        } catch { return "invalid"; }
      } });
    const probe = defineExtension({ name: "test.runtime-app", hooks: [hook(ToolTask, {
      beforeTool: () => rewrite ? { arguments: { kind: "cancel", id: "other" } } : undefined,
    })] });
    const opened = await openPromiRuntime({ databaseFile: paths.nativeConversationsFile, lockDirectory: paths.nativeRuntimeLockDir }, {
      models: models.models, beginModelOperation: privateAuthority.beginModelOperation,
      extensions: [hostOperations.extension, schedules.extension, probe, judges.extension],
      policy: async (...args) => { phases.push(args[3]); return policy(...args); },
    });
    cleanup.push(() => opened.close()); runtime = opened.runtime;
    roots = new NativeRootCallAuthority({ runtime, privateAuthority, store, config, policies, automations,
      trustedDirectories: new TrustedDirectories(paths, {}), enabled: forbidden });
    hostOperations.bind(runtime.engine); runtime.bindLifecycle(schedules);
    const view = await NativeScheduleView.open(runtime.engine, schedules, id => store.get(id), forbidden);
    cleanup.push(() => view.close());
    const waits = createNativeWaitTools({ schedules, view, async authorize(api, ctx) {
      const proof = await roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
      executions++;
      return { publicId: proof.principal.chatId, assertCurrent: proof.assertCurrent };
    } });
    runtime.install(waits.extension); runtime.bindLifecycle(judges); callers.bindRuntimeAppTools();
    const row = { id: "scratch", kind: "chat" as const, title: "Scratch", sessionFile: "", createdAt: 1, updatedAt: 1 };
    store.upsert(row);
    const conversation = await runtime.create(row.id, { cwd: paths.workspaceDir, modelTools: [] });
    await conversation.commit(async tx => {
      Object.assign(await tx.doc(ProductChat, conversation.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) });
    }, bg);
    const interactions = new InteractionBroker(); cleanup.push(() => interactions.close());
    const prepared = { html: "", fingerprint: "original", title: "", tools: ["schedule"] };
    const access = new RuntimeAppAccess({ interactions, actor: () => rowIdentity(row), prepare: () => prepared,
      target: (id, call) => callers.runtimeAppTarget(conversation, id, rowIdentity(row), call, lifecycle) });
    const token = access.issue(row.id, { type: "jsx", source: "private app source", tools: ["schedule"] }, prepared)!;
    const invoke = async () => {
      const previous = executions;
      const result = access.call(row.id, token, { name: "schedule", args: { kind: "list" } });
      await expect.poll(() => interactions.snapshot().length).toBe(1);
      expect(executions).toBe(previous);
      interactions.respond({ kind: "confirm", interactionId: interactions.snapshot()[0]!.id, confirmed: true });
      return result;
    };
    expect(await invoke()).toEqual({ ok: true, value: { scheduled: [] } });
    expect(phases).toEqual(["initial", "execution"]); expect(executions).toBe(1);
    rewrite = true;
    expect(await invoke()).toMatchObject({ ok: false }); expect(executions).toBe(1);
    rewrite = false;
    policies.replace({ ...policies.snapshot(), activePolicyIds: ["guard"], policies: [
      { id: "guard", name: "Guard", rules: [{ id: "block", tools: ["schedule"], effect: "deny", when: true }] },
    ] });
    expect(await invoke()).toMatchObject({ ok: false }); expect(executions).toBe(1);
    policies.replace({ ...policies.snapshot(), activePolicyIds: ["guard"], policies: [
      { id: "guard", name: "Guard", rules: [{ id: "ask", tools: ["schedule"], effect: "ask", when: true }] },
    ] });
    const waiting = invoke();
    await expect.poll(async () => (await runtime.pendingPermissions(row.id)).length).toBe(1);
    // The app approval cannot stand in for the native one. Closing its view
    // also revokes the already admitted host and child, not just the reply.
    expect(executions).toBe(1);
    access.close(row.id, token);
    expect(await waiting).toMatchObject({ ok: false }); expect(executions).toBe(1);
    expect(runtime.activePermissionAttempts).toBe(0);
    const tasks = await conversation.commit(tx => tx.scanTasks({ conversationId: conversation.id }, 100), bg);
    expect(tasks.items.every(t => t.state.status === "terminal")).toBe(true);
    expect(JSON.stringify(tasks.items)).not.toContain(token);
    expect(JSON.stringify(tasks.items)).not.toContain("private app source");
    expect((await conversation.agent(bg)).tools).toEqual([]);
  } finally { for (const fn of cleanup.reverse()) await fn(); }
});
