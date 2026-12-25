import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime, createNativeFoundation, createSchedules } from "@promi/runtime";
import { context, MemoryStorage } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { afterEach, expect, it } from "vitest";
import { AppStateService } from "../src/core/state/app-state.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { InterruptibleOperationBroker } from "../src/core/state/interruptible-operations.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { NativeModelSettings } from "../src/core/models/settings.js";
import { createNativeNotifications } from "../src/core/system/product-tools/notifications.js";
import { composeNativePlugins } from "../src/core/system/plugins/composition.js";
import { NativeProductApprovalPlans } from "../src/core/system/product-tools/approval-plans.js";
import type { ProductCall } from "../src/core/system/product-tools/tool-contracts.js";
import { NativeProductBindings } from "../src/core/system/product-tools/bindings.js";
import { createNativeProfileDirectories } from "../src/core/prompts/profile.js";
import { NativePromiService } from "../src/core/chats/service.js";
import { NativeRootCallAuthority } from "../src/core/system/product-tools/root-call-authority.js";
import { NativeScheduleView } from "../src/core/scheduling/schedule-view.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { CredentialVault } from "../src/core/vault/store.js";

const bg = context.BACKGROUND_CONTEXT;
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

// In-process native tool turn: scratch SQLite roles, original task proof, broker and
// real chat creation/handoff. Scripted model, permissive tool policy, no listener or launcher.
async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-approval-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  createNativeProfileDirectories(paths, requiredDirectories(paths));

  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const store = NativePromiService.prepareStore(paths);
  const toolPolicies = new ToolPolicyStore(paths.databaseFile);
  const trustedDirectories = new TrustedDirectories(paths, {});
  const lifecycle = new LifecycleGate();
  const interactions = new InteractionBroker();
  const operations = new InterruptibleOperationBroker();
  const automations = new AutomationManager(new AutomationStore(paths.databaseFile), { execute: async () => {} }, lifecycle);
  const skills = new NativeSkillCatalog(paths.skillsDir);
  const vault = new CredentialVault({ path: paths.vaultFile });
  const models = new NativeModels(new NativeModelAuth(config, new PrivateCredentialSlots(config)), {
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  models.clearProviders();
  const provider = fauxProvider({ tokensPerSecond: Infinity });
  const model = { provider: provider.provider.id, modelId: provider.getModel().id };
  models.setProvider(provider.provider);
  const modelSettings = new NativeModelSettings(models, config, { read: () => ({}), save: () => {} });
  await modelSettings.selectModel(model.provider, model.modelId);
  const privateAuthority = new NativePrivateAuthority(models);
  cleanup.push(
    () => config.close(), () => store.close(), () => toolPolicies.close(), () => interactions.close(),
    () => operations.close(), () => automations.close(), () => skills.close(), () => vault.close(),
    () => models.close(), () => modelSettings.close(), () => privateAuthority.close(),
  );

  let service!: NativePromiService;
  const schedules = createSchedules();
  const hostOperations = createNativeHostOperations();
  const notifications = createNativeNotifications({
    authorize: id => service.notificationDestination(id),
    authorizeCommit: (tx, id) => service.assertNativeReady(tx, id),
  });
  const foundation = createNativeFoundation({ role: "Approval execution test" });
  cleanup.push(() => foundation.close());

  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: models.models,
    extensions: [schedules.extension, notifications.extension, hostOperations.extension, ...foundation.extensions],
    beginModelOperation: privateAuthority.beginModelOperation,
    policy: async () => ({ kind: "allow", revision: "approval-test" }),
  });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(schedules);

  const roots = new NativeRootCallAuthority({
    runtime, privateAuthority, store, policies: toolPolicies, config, trustedDirectories, automations, enabled: () => true,
  });
  const scheduleView = await NativeScheduleView.open(
    runtime.engine, schedules, id => store.get(id), () => {},
    id => store.projectForChat(id)?.project.archived === true,
  );
  cleanup.push(() => scheduleView.close());
  const plugins = composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind: async run => { await run(); } } });
  const appState = new AppStateService(paths, store, interactions, operations, trustedDirectories, config, scheduleView, plugins);
  cleanup.push(() => appState.close());

  service = new NativePromiService({
    paths, store, lifecycle, interactions, trustedDirectories, config, plugins, modelSettings, skills, toolPolicies,
    vault, defaultUserInfo: "", appState, automations, native: runtime, hostOperations, notifications, scheduleView,
    defaults: { model }, mainChatGreeting: false, historySnapshotsDirectory: paths.nativeHistorySnapshotsDir,
    reloadResources: async () => {},
  });
  cleanup.push(() => service.close());

  const bindings = new NativeProductBindings({
    service, store, interactions, config, modelSettings, automations, appState, home: paths.home,
    ownership: roots, privateAuthority, enabled: () => true, classifierAllowed: () => false,
    supportedTools: ["notify", "settings"],
  });
  runtime.install(bindings.extension());
  await service.initialize();
  runtime.resume();

  const lease = await service.createSession({});
  cleanup.push(() => lease.release());
  const source = lease.runtime.sessionId;
  const idle = async (id: string) => (await runtime.conversation(id)).waitForIdle(context.withAbortSignal(AbortSignal.timeout(3000), bg));
  return { service, runtime, store, provider, interactions, config, source, idle };
}

function nextConfirmation(broker: InteractionBroker) {
  return new Promise<string>(resolve => {
    const off = broker.subscribe(() => {
      const request = broker.snapshot().find(item => item.kind === "confirm");
      if (request) { off(); resolve(request.id); }
    });
  });
}

it("rejects a restored role during chat approval; only a fresh approval starts one handoff", async () => {
  const { service, runtime, store, provider, interactions, source, idle } = await createFixture();
  const project = await service.createProject({ name: "Test", instructions: "" });
  const original = store.list().map(row => row.id);
  const created = () => store.list().filter(row => !original.includes(row.id));
  async function request(id: string) {
    provider.setResponses([
      fauxAssistantMessage(fauxToolCall("notify", { to: "new", title: "Review", content: "Review this draft", autostart: true }, { id }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Done."), fauxAssistantMessage("Done."),
    ]);
    const pending = nextConfirmation(interactions);
    await runtime.submit(source, { type: "input", requestId: id, content: "Request a review" });
    return pending;
  }

  const stale = await request("stale");
  store.moveThread(source, { projectId: project.id, name: "review", goal: "Review", directory: project.directory });
  expect(store.projectForChat(source)?.role).toBe("thread");
  store.moveThread(source, null);
  expect(store.projectForChat(source)).toBeUndefined();
  interactions.respond({ kind: "confirm", interactionId: stale, confirmed: true });
  await idle(source);
  expect(created()).toEqual([]);
  expect(provider.state.callCount).toBeLessThanOrEqual(2); // caller and at most its follow-up

  const fresh = await request("fresh");
  expect(fresh).not.toBe(stale);
  expect(created()).toEqual([]);
  interactions.respond({ kind: "confirm", interactionId: fresh, confirmed: true });
  expect(() => interactions.respond({ kind: "confirm", interactionId: fresh, confirmed: true })).toThrow();
  await idle(source);
  expect(created()).toHaveLength(1);
  const target = created()[0]!.id;
  await idle(target);
  const { items } = await service.getSessionTrajectory(target);
  expect(items.filter(item => item.role === "notification" && item.notificationKind === "handoff")).toHaveLength(1);
  expect(items.filter(item => item.role === "assistant")).toHaveLength(1);
}, 10000);

it("cancels an ordinary creation but lets Main prime a chat without prompting or starting it", async () => {
  const { service, runtime, store, provider, interactions, source, idle } = await createFixture();
  const original = store.list().map(row => row.id);
  const created = () => store.list().filter(row => !original.includes(row.id));
  const prompts: string[] = [];
  cleanup.push(interactions.subscribe(() => {
    const request = interactions.snapshot().find(item => item.kind === "confirm");
    if (request) {
      prompts.push(request.sessionId);
      interactions.respond({ kind: "cancel", interactionId: request.id });
    }
  }));
  async function prime(source: string) {
    provider.setResponses([
      fauxAssistantMessage(fauxToolCall("notify", { to: "new", title: "Passive", content: "Review", autostart: false }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Done."),
    ]);
    await runtime.submit(source, { type: "input", requestId: "prime-" + source, content: "Prepare a review" });
    await idle(source);
  }
  await prime(source);
  expect(created()).toEqual([]);
  const cancelled = await service.getSessionTrajectory(source);
  expect(JSON.stringify(cancelled.items.filter(item => item.role === "tool"))).toContain("The user declined starting the thread.");
  await prime(store.profile()!.id);
  expect(prompts).toEqual([source]);
  expect(created()).toHaveLength(1);
  expect(created()[0]).toMatchObject({ visibility: "background", visibilitySetBy: "model" });
  const { items } = await service.getSessionTrajectory(created()[0]!.id);
  expect(items.filter(item => item.role === "notification" && item.notificationKind === "handoff")).toHaveLength(1);
  expect(items.some(item => item.role === "assistant")).toBe(false);
  expect(provider.state.callCount).toBe(4);
}, 10000);

it("confirms even a no-op setting and cannot overwrite a newer revision after approval", async () => {
  const { service, runtime, provider, interactions, config, source, idle } = await createFixture();
  const set = (value: string) => config.commitConfigMutation(config.prepareConfigMutation("core.timezone", "set", { value }));
  set("UTC");
  provider.setResponses([
    fauxAssistantMessage(fauxToolCall("settings", { kind: "update", key: "core.timezone", operation: "set", input: { value: "UTC" } }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Done."),
  ]);
  const question = nextConfirmation(interactions);
  await runtime.submit(source, { type: "input", requestId: "timezone", content: "Keep UTC" });
  const interactionId = await question;
  set("Europe/London");
  interactions.respond({ kind: "confirm", interactionId, confirmed: true });
  await idle(source);
  expect(config.snapshot().value.timezone).toBe("Europe/London");
  const { items } = await service.getSessionTrajectory(source);
  expect(JSON.stringify(items.filter(item => item.role === "tool"))).toContain("changed");
}, 10000);

// Isolate failure points not externally observable in a native turn.
function boundary() {
  const broker = new InteractionBroker();
  cleanup.push(() => broker.close());
  const stop = new AbortController();
  const call: ProductCall = {
    callId: "original", signal: stop.signal,
    principal: { chatId: "owner", conversationId: 1, taskId: 2, rootTaskId: 2, role: "chat", temporary: false,
      automation: false, unattended: false, interactive: true, source: { id: "test", fingerprint: "revision" } },
    assertCurrent() { stop.signal.throwIfAborted(); },
    async revalidate() { this.assertCurrent(); },
  };
  return { broker, call, stop, approvals: new NativeProductApprovalPlans(broker), confirmation: Object.freeze({ title: "Apply?", message: "Once" }) };
}

it("claims the exact caller's plan before waiting and never replays an uncertain effect", async () => {
  const { broker, call, approvals, confirmation } = boundary();
  let effects = 0;
  const plan = approvals.prepare(call, confirmation, async () => {
    expect(() => approvals.consume(call, confirmation)).toThrow("No host approval");
    effects++;
    throw new Error("Acknowledgement lost");
  });
  await expect(plan.execute({ ...call }, null)).rejects.toThrow("owned");
  const question = nextConfirmation(broker);
  const pending = plan.execute(call, null);
  const interactionId = await question;
  await expect(plan.execute(call, null)).rejects.toThrow("owned");
  expect(broker.snapshot()).toHaveLength(1);
  broker.respond({ kind: "confirm", interactionId, confirmed: true });
  await expect(pending).rejects.toThrow("Acknowledgement lost");
  await expect(plan.execute(call, null)).rejects.toThrow("owned");
  expect(effects).toBe(1);
});

it.each(["revision", "abort"])("discards consent on a last-moment %s failure", async failure => {
  const { broker, call, stop, approvals, confirmation } = boundary();
  let entered = false;
  const plan = approvals.prepare(call, confirmation, async () => { entered = true; }, () => {
    if (failure === "abort") stop.abort(new Error("Aborted"));
    else throw new Error("Revision changed");
  });
  const question = nextConfirmation(broker);
  const pending = plan.execute(call, null);
  broker.respond({ kind: "confirm", interactionId: await question, confirmed: true });
  await expect(pending).rejects.toThrow(failure === "abort" ? "Aborted" : "Revision changed");
  if (failure === "revision") expect(() => approvals.consume(call, confirmation)).toThrow("No host approval");
  expect(entered).toBe(false);
});

it("never issues an approval guard for an exempt plan or reopens it", async () => {
  const { broker, call, approvals } = boundary();
  const plan = approvals.prepare(call, null, async assertApproval => {
    expect(assertApproval).toBeUndefined();
    return "exempt";
  });
  await expect(plan.execute(call, null)).resolves.toBe("exempt");
  await expect(plan.execute(call, null)).rejects.toThrow("owned");
  expect(broker.snapshot()).toEqual([]);
});
