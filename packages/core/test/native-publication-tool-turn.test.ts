import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime, createNativeFoundation, createSchedules } from "@promi/runtime";
import { context, defineExtension, defineTool, hook, MemoryStorage, schema, ToolTask, type JsonObject } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { afterEach, expect, it, vi } from "vitest";
import { AppStateService } from "../src/core/state/app-state.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { InterruptibleOperationBroker } from "../src/core/state/interruptible-operations.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { NativeModelSettings } from "../src/core/models/settings.js";
import { createNativeNotifications } from "../src/core/system/product-tools/notifications.js";
import { createNativePlatformLifecycle, supervisorClient } from "../src/core/lifecycle/platform-lifecycle.js";
import { composeNativePlugins, nativePluginPublicationBarrier } from "../src/core/system/plugins/composition.js";
import { NativeProductBindings } from "../src/core/system/product-tools/bindings.js";
import { rowIdentity } from "../src/core/system/product-tools/state.js";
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

function writePlugin(source: string, name: string, version: string) {
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name, version, description: "Publication test plugin",
  }));
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// Real product tools and permissions inside a native model turn. The scratch
// harness has no app listener or renderer. A loopback fixture records the
// supervisor requests without building or replacing an application.
it("settles each plugin operation, a settings update and reload during a held apply", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-publication-tools-"));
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
  const models = new NativeModels(new NativeModelAuth(config, new PrivateCredentialSlots(config)));
  models.clearProviders();
  const provider = fauxProvider({ tokensPerSecond: Infinity });
  const model = { provider: provider.provider.id, modelId: provider.getModel().id };
  models.setProvider(provider.provider);
  const modelSettings = new NativeModelSettings(models, config, { read: () => ({}), save: () => {} });
  const privateAuthority = new NativePrivateAuthority(models);
  cleanup.push(() => config.close(), () => store.close(), () => toolPolicies.close(), () => interactions.close(),
    () => operations.close(), () => automations.close(), () => skills.close(), () => vault.close(),
    () => models.close(), () => modelSettings.close(), () => privateAuthority.close());

  const schedules = createSchedules();
  const foundation = createNativeFoundation({ role: "Publication tool test" });
  cleanup.push(() => foundation.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: models.models, extensions: [schedules.extension, ...foundation.extensions],
    beginModelOperation: privateAuthority.beginModelOperation,
    policy: async () => ({ kind: "allow", revision: "workspace-tool-test" }),
  });
  cleanup.push(() => runtime.close());
  const roots = new NativeRootCallAuthority({
    runtime, privateAuthority, store,
    policies: toolPolicies, config, trustedDirectories, automations, enabled: () => true,
  });
  let service: NativePromiService;
  const hostOperations = createNativeHostOperations();
  const notifications = createNativeNotifications({
    authorize: id => service.notificationDestination(id),
    authorizeCommit: (tx, id) => service.assertNativeReady(tx, id),
  });
  runtime.bindLifecycle(schedules);
  const scheduleView = await NativeScheduleView.open(runtime.engine, schedules, id => store.get(id), () => {});
  const publication = nativePluginPublicationBarrier({
    runtime: () => runtime, lifecycle, refreshResources: async () => {}, rebind: async () => {},
  });
  let held: { entered: ReturnType<typeof latch>; release: ReturnType<typeof latch> } | undefined;
  const plugins = composeNativePlugins({ paths, config, runtime, manager: {
    withIdleRebind: async publish => {
      if (held) {
        const gate = held; held = undefined;
        gate.entered.resolve(); await gate.release.promise;
      }
      await publication(publish);
    },
  } });
  const appState = new AppStateService(paths, store, interactions, operations, trustedDirectories, config, scheduleView, plugins);
  cleanup.push(() => appState.close());
  service = new NativePromiService({
    paths, store, lifecycle, interactions, trustedDirectories, config, plugins, modelSettings, skills, toolPolicies,
    vault, defaultUserInfo: "", appState, automations, native: runtime, hostOperations, notifications, scheduleView,
    defaults: { model }, mainChatGreeting: false, historySnapshotsDirectory: paths.nativeHistorySnapshotsDir,
    reloadResources: () => plugins.reloadPlugins(),
    withResourcePublication: async operation => {
      let count = 0;
      await publication(async proof => { count = await operation(proof); });
      return count;
    },
  });
  cleanup.push(() => service.close());
  const bindings = new NativeProductBindings({ service, store, interactions, config, modelSettings, automations, appState,
    home: paths.home, ownership: roots, privateAuthority, enabled: () => true, classifierAllowed: () => false,
    supportedTools: ["plugins", "settings", "notify"],
  });
  let generation = "build-a";
  const calls: string[] = [];
  const control = createServer((request, response) => {
    void (async () => {
      calls.push(`${request.method} ${request.url}`);
      const status = { supported: true, generation, rollbackAvailable: false, job: null };
      let value: object = request.url === "/status?boundedDrain=1" ? { ...status, boundedDrainAvailable: true } : status;
      if (request.url === "/prepare") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        expect(input).toEqual({ action: "rebuild", expectedGeneration: "build-a", interruptAfterGrace: true });
        value = { ...input, confirmation: "fixture-confirmation" };
      } else if (request.url === "/confirm") {
        request.resume();
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    })().catch(() => { response.statusCode = 500; response.end(); });
  });
  await new Promise<void>(resolve => control.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => { control.close(() => resolve()); control.closeAllConnections(); }));
  const address = control.address();
  if (!address || typeof address === "string") throw new Error("Missing test control address");
  const app = createNativePlatformLifecycle({
    interactions, supervisor: supervisorClient({ url: `http://127.0.0.1:${address.port}`, key: "fixture-key" }),
    trackRebuild: () => { throw new Error("No job in this confirmation fixture"); },
    queueReload: (id) => service.queueReload(id),
    authorize: async (api, ctx) => {
      const proof = await roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
      return { publicId: proof.principal.chatId, interactive: true, automation: false, assertCurrent: proof.assertCurrent };
    },
  });
  runtime.install(notifications.extension);
  runtime.install(bindings.extension());
  runtime.install(app);
  const guard = defineTool({
    name: "check_publication_guard", description: "Check the host publication guard", parameters: schema.obj({}),
    async execute() {
      await expect(service.runPluginLifecycle({ action: "activate", plugin: "board" })).rejects.toThrow("inside a native task");
      await expect(service.reloadExtensions()).rejects.toThrow("inside a native task");
      expect(() => plugins.whenApplied()).toThrow("inside a native task");
      return { output: [{ type: "text", text: "guarded" }] };
    },
  });
  const nested = defineTool({
    name: "nested_guard", description: "Call the test through a nested native ToolTask", parameters: schema.obj({}),
    async execute(_args, api, ctx) {
      const result = await api.executeTool(guard.name, {}, ctx);
      return { output: [{ type: "text", text: JSON.stringify(result.structuredOutput ?? result.diagnostics) }], isError: result.isError };
    },
  });
  let hookGuarded = false;
  runtime.install(defineExtension({ name: "test.publication-guard", tools: [guard, nested], hooks: [hook(ToolTask, {
    beforeTool(call) {
      if (call.name === guard.name) {
        expect(() => publication(async () => {})).toThrow("inside a native task");
        hookGuarded = true;
      }
    },
  })] }));
  await service.initialize();
  runtime.resume();

  const source = join(paths.workspaceDir, "board-source");
  for (const version of ["1.0.0", "2.0.0", "3.0.0"]) {
    writePlugin(source, "board", version);
    await service.runPluginLifecycle({ action: "prepare", source });
    if (version !== "3.0.0") await service.runPluginLifecycle({ action: "activate", plugin: "board" });
  }
  const blocker = join(paths.workspaceDir, "blocker-source");
  writePlugin(blocker, "blocker", "1.0.0");
  await service.runPluginLifecycle({ action: "prepare", source: blocker });
  const chatId = store.profile()!.id;
  const chat = await runtime.conversation(chatId);
  let answerApplication: ((interactionId: string) => void) | undefined;
  let answerPersonal: ((interactionId: string, text: string) => void) | undefined;
  const unsubscribe = interactions.subscribe(() => queueMicrotask(() => {
    for (const request of interactions.snapshot()) {
      if (request.kind !== "confirm") continue;
      if (request.title === "Confirm Promi application operation" && answerApplication) answerApplication(request.id);
      else if (request.title === "Update what Promi knows about you?" && answerPersonal) answerPersonal(request.id, request.details?.content ?? "");
      else interactions.respond({ kind: "confirm", interactionId: request.id, confirmed: true });
    }
  }));
  cleanup.push(unsubscribe);
  let callNumber = 0;
  async function assertToolReturns(name: string, args: JsonObject, expected: string) {
    const id = `publication-tool-${++callNumber}`;
    const discovery = name === "call_tools"
      ? [fauxAssistantMessage(fauxToolCall("read_tools", { tools: [{ name: "app" }] }, { id: `${id}-read` }), { stopReason: "toolUse" })] : [];
    provider.setResponses([
      ...discovery,
      fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Done."),
    ]);
    await runtime.submit(chatId, { type: "input", requestId: id, content: `Try ${name}` });
    await chat.waitForIdle(context.withAbortSignal(AbortSignal.timeout(1_500), bg));
    const trajectory = await service.getSessionTrajectory(chatId);
    const result = trajectory.items.findLast(item => item.role === "tool" && item.toolCallId === id);
    expect(result, id).toBeDefined();
    expect(JSON.stringify(result), id).toContain(expected);
  }
  async function verifyApplicationApproval(approve: boolean, changeGeneration: boolean, expected: string) {
    calls.length = 0;
    generation = "build-a";
    const open = latch();
    let interactionId = "";
    answerApplication = id => { interactionId = id; open.resolve(); };
    const tool = assertToolReturns("call_tools", { tool: { name: "app" }, parameters: { kind: "rebuild" } }, expected);
    try {
      await Promise.race([open.promise, tool]);
      expect(interactionId).not.toBe("");
      // Even if a person leaves the dialog open, no expiring host confirmation exists yet.
      expect(calls).toEqual(["GET /status", "GET /status?boundedDrain=1"]);
      if (changeGeneration) generation = "build-b";
    } finally {
      answerApplication = undefined;
      if (interactionId) interactions.respond({ kind: "confirm", interactionId, confirmed: approve });
      await tool;
    }
  }
  await verifyApplicationApproval(false, false, "cancelled");
  expect(calls).toEqual(["GET /status", "GET /status?boundedDrain=1"]);
  await verifyApplicationApproval(true, true, "The running build changed");
  expect(calls).toEqual(["GET /status", "GET /status?boundedDrain=1", "GET /status"]);
  await verifyApplicationApproval(true, false, "Accepted, not completed");
  expect(calls).toEqual(["GET /status", "GET /status?boundedDrain=1", "GET /status", "POST /prepare", "POST /confirm"]);

  for (const approve of [false, true]) {
    const text = "Synthetic standing preference: use metric units.";
    let approvalSeen = false;
    answerPersonal = (id, shown) => {
      approvalSeen = true;
      expect(shown).toContain(text);
      expect(config.personalization()).toBe("");
      interactions.respond({ kind: "confirm", interactionId: id, confirmed: approve });
    };
    try {
      await assertToolReturns("settings", { kind: "update", key: "core.personalization", operation: "replace", input: { content: text } }, approve ? text : "The user declined the settings change.");
      expect(approvalSeen).toBe(true);
      expect(config.personalization()).toBe(approve ? text : "");
    } finally { answerPersonal = undefined; }
  }

  const personalKey = "core.personalization";
  const humanEdit = "Human edit while approval is open.";
  answerPersonal = (id) => {
    config.setPersonalization(humanEdit);
    interactions.respond({ kind: "confirm", interactionId: id, confirmed: true });
  };
  try {
    await assertToolReturns("settings", { kind: "update", key: personalKey, operation: "replace", input: { content: "Stale proposal" } }, "Your notes changed elsewhere");
    expect(config.personalization()).toBe(humanEdit);
  } finally { answerPersonal = undefined; }

  const settingsChange = { kind: "update", key: "plugin.board", operation: "disable", input: {} };
  const settingsGate = { entered: latch(), release: latch() };
  held = settingsGate;
  const notes = async () => (await chat.entries({ order: "descending" }, 100, undefined, bg))
    .items.filter(entry => entry.kind === "promi.notification");
  try {
    await assertToolReturns("settings", settingsChange, "Approved and pending");
    await settingsGate.entered.promise;
    expect(JSON.stringify(await notes())).toContain("Applying Board");
    expect(JSON.stringify(await notes())).not.toContain("Board is off");
  } finally { settingsGate.release.resolve(); }
  await vi.waitFor(async () => expect(JSON.stringify(await notes())).toContain("Board is off"), { timeout: 1_500 });
  await service.updatePlugin("board", { preference: "enabled" }, { waitForApply: true });

  const gate = { entered: latch(), release: latch() };
  held = gate;
  const apply = service.runPluginLifecycle({ action: "activate", plugin: "blocker" });
  try {
    await gate.entered.promise;
    const calls: { name: string; args: JsonObject; expected: string }[] = [
      { name: "plugins", args: { kind: "inspect" }, expected: "still pending" },
      { name: "plugins", args: { kind: "scaffold", name: "scaffolded" }, expected: "scaffolded" },
      { name: "plugins", args: { kind: "prepare", source }, expected: "Plugin publication is already in progress" },
      { name: "plugins", args: { kind: "activate", plugin: "board" }, expected: "Approved and pending" },
      { name: "plugins", args: { kind: "inspect" }, expected: "Queued · waiting to apply" },
      { name: "settings", args: settingsChange, expected: "Approved and pending" },
      { name: "nested_guard", args: {}, expected: "guarded" },
      { name: "call_tools", args: { tool: { name: "app" }, parameters: { kind: "reload" } }, expected: "Reload is pending" },
    ];
    for (const call of calls) await assertToolReturns(call.name, call.args, call.expected);
    expect(hookGuarded).toBe(true);
  } finally {
    gate.release.resolve();
    await apply;
  }
  await vi.waitFor(() => expect(store.chatChangeReceipts()).toEqual([]), { timeout: 1_500 });
  const activated = store.pluginDiagnostics.recent({ plugin: "board" }).find(e => e.operation === "activate" && e.outcome === "succeeded");
  expect(activated?.copy).toMatch(/^[a-f0-9]{16}$/u);
  expect(service.pluginLoadTarget("board", "activate")).toBeUndefined();
  expect(store.pluginDiagnostics.recent({ attempt: activated?.attempt })).toEqual(expect.arrayContaining([
    expect.objectContaining({ outcome: "queued" }), expect.objectContaining({ outcome: "reported" }),
  ]));
  await assertToolReturns("plugins", { kind: "diagnostics", plugin: "board", attempt: activated?.attempt ?? "" }, "succeeded");
  const identity = rowIdentity(store.get(chatId)!);
  const lostAck = "c8e07eae-562a-4d6e-9be6-221e34ac6210";
  store.beginChatChange(lostAck, chatId, identity, "Fixture update");
  store.finishChatChange(lostAck, "Fixture update applied", "Already delivered before the interruption.");
  await service.hostNote(chatId, "Fixture update applied", "Already delivered before the interruption.", { id: lostAck, identity });
  const interruptedAttempt = "d1dae3cf-b16e-4f8a-949b-b50585b31167";
  store.beginChatChange(interruptedAttempt, chatId, identity, "Unconfirmed change");
  store.pluginDiagnostics.append({ attempt: interruptedAttempt, at: 1, operation: "activate", plugin: "board", stage: "plugin-load", outcome: "entered" });
  // Drive the startup recovery against both interruption points. It must not
  // replay the operation or append a second copy of an already delivered note.
  await service.initialize();
  expect((await notes()).filter(note => JSON.stringify(note).includes("Fixture update applied"))).toHaveLength(1);
  expect(JSON.stringify(await notes())).toContain("Unconfirmed change was interrupted");
  expect(store.pluginDiagnostics.recent({ attempt: interruptedAttempt })[0]).toMatchObject({ outcome: "interrupted", stage: "plugin-load" });
  expect(store.pluginDiagnostics.recent({ plugin: "blocker" })).toEqual(expect.arrayContaining([
    expect.objectContaining({ operation: "activate", stage: "rebind", outcome: "succeeded" }),
  ]));
  expect(store.chatChangeReceipts()).toEqual([]);

  const target = await service.createSession({ name: "Notification recipient" });
  cleanup.push(() => target.release());
  const targetId = target.runtime.sessionId;
  const humanSummary = "Fixture review finished.";
  const agentPayload = "Synthetic recipient-only instructions";
  await assertToolReturns("notify", { to: "chat", chat_id: targetId, title: "Review ready", summary: humanSummary, content: agentPayload }, "inserted");
  const trajectory = await service.getSessionTrajectory(targetId);
  expect(trajectory.items).toContainEqual(expect.objectContaining({ role: "notification", title: "Review ready", summary: humanSummary, content: "" }));
  expect(JSON.stringify(trajectory)).not.toContain(agentPayload);
  expect(await service.searchChats(humanSummary, [targetId], { withinThread: true })).toHaveLength(1);
  expect(await service.searchChats(agentPayload, [targetId], { withinThread: true })).toEqual([]);
  expect(await service.searchChats(agentPayload, [targetId], { withinThread: true, agentContext: true })).toHaveLength(1);
}, 15_000);
