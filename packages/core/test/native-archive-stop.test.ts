import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime, createNativeFoundation, createSchedules } from "@promi/runtime";
import {
  context,
  defineExtension,
  defineTool,
  InboxDoc,
  LiveDoc,
  MemoryStorage,
  schema,
  type ConversationId,
  type TaskId,
} from "@promi/runtime/native";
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
import { createNativeNotifications, NotificationBatch } from "../src/core/system/product-tools/notifications.js";
import { composeNativePlugins } from "../src/core/system/plugins/composition.js";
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

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  return read();
}

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-archive-stop-"));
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
  await modelSettings.selectModel(model.provider, model.modelId);
  const privateAuthority = new NativePrivateAuthority(models);
  cleanup.push(
    () => config.close(), () => store.close(), () => toolPolicies.close(), () => interactions.close(),
    () => operations.close(), () => automations.close(), () => skills.close(), () => vault.close(),
    () => models.close(), () => modelSettings.close(), () => privateAuthority.close(),
  );

  let service!: NativePromiService;
  const schedules = createSchedules({
    product: {
      capture: (tx, id) => service.scheduleProduct().capture(tx, id),
      resolve: (tx, binding, task, purpose) => service.scheduleProduct().resolve(tx, binding, task, purpose),
      assertAdmission: () => lifecycle.assertAdmission(),
      assertRetained: () => lifecycle.assertRetained(),
    },
  });
  const hostOperations = createNativeHostOperations();
  const notifications = createNativeNotifications({
    authorize: id => service.notificationDestination(id),
    authorizeCommit: (tx, id) => service.assertNativeReady(tx, id),
  });
  const foundation = createNativeFoundation({ role: "Archive stop test" });
  cleanup.push(() => foundation.close());

  const enteredHold = latch();
  let holdAborted = false;
  const holdTool = defineExtension({
    name: "test.hold",
    tools: [defineTool({
      name: "hold_until_aborted",
      description: "Wait until aborted",
      parameters: schema.obj({}),
      replay: "safe",
      execute: async (_args, _api, ctx) => {
        enteredHold.resolve();
        await new Promise<void>(resolve => {
          if (ctx.abortSignal?.aborted) { holdAborted = true; resolve(); return; }
          ctx.abortSignal?.addEventListener("abort", () => { holdAborted = true; resolve(); }, { once: true });
        });
        return { output: [{ type: "text", text: "stopped" }] };
      },
    })],
  });

  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: models.models,
    extensions: [schedules.extension, notifications.extension, hostOperations.extension, holdTool, ...foundation.extensions],
    beginModelOperation: privateAuthority.beginModelOperation,
    policy: async () => ({ kind: "allow", revision: "archive-test" }),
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

  const stoppedTemporaryChats: string[] = [];
  const removedTemporaryChats: string[] = [];
  service = new NativePromiService({
    paths, store, lifecycle, interactions, trustedDirectories, config, plugins, modelSettings, skills, toolPolicies,
    vault, defaultUserInfo: "", appState, automations, native: runtime, hostOperations, notifications, scheduleView,
    temporaryTools: {
      async stopChat(chatId) { stoppedTemporaryChats.push(chatId); },
      async removeChat(chatId) { removedTemporaryChats.push(chatId); },
    },
    defaults: { model }, mainChatGreeting: false, historySnapshotsDirectory: paths.nativeHistorySnapshotsDir,
    reloadResources: async () => {},
  });
  cleanup.push(() => service.close());

  const bindings = new NativeProductBindings({
    service, store, interactions, config, modelSettings, automations, appState, home: paths.home,
    ownership: roots, privateAuthority, enabled: () => true, classifierAllowed: () => false,
    supportedTools: ["this_thread", "notify"],
  });
  runtime.install(bindings.extension());
  await service.initialize();
  runtime.resume();

  return {
    root, store, service, runtime, schedules, scheduleView, notifications, interactions, provider,
    enteredHold, wasHoldAborted: () => holdAborted, stoppedTemporaryChats, removedTemporaryChats,
  };
}

it("archiving a chat stops active work, withdraws queued messages, cancels schedules/notifications/prompts, and cascades to sub-threads", async () => {
  const f = await createFixture();
  const parentLease = await f.service.createSession({});
  cleanup.push(() => parentLease.release());
  const parentId = parentLease.runtime.sessionId;
  const parentConv = await f.runtime.conversation(parentId);

  // Create a nested sub-thread under parent.
  const childLease = await f.service.createSession({ parentChatId: parentId });
  cleanup.push(() => childLease.release());
  const childId = childLease.runtime.sessionId;
  f.store.patch(childId, { parentRelation: "subthread" });
  const childConv = await f.runtime.conversation(childId);

  // Start an active turn blocked in hold_until_aborted, queue a follow-up, and open a pending interaction.
  f.provider.setResponses([
    fauxAssistantMessage([fauxToolCall("hold_until_aborted", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage("should never run"),
  ]);
  await f.service.submitSessionMessage(parentId, { text: "start long work", images: [] });
  await f.enteredHold.promise;
  await f.service.submitSessionMessage(parentId, { text: "queued follow-up", images: [] });
  expect((await f.runtime.engine.snapshot(InboxDoc, parentConv.id, bg))?.items).toHaveLength(1);
  const pendingPrompt = f.interactions.request({ kind: "confirm", sessionId: parentId, title: "Pending?", message: "Wait" });

  // Attach scheduled returns and sleeping notification-review tasks to BOTH parent and sub-thread.
  const future = Date.now() + 60_000;
  const parentScheduleId = await f.schedules.schedule(parentConv.id, {
    kind: "once", requestId: "parent-sched", title: "Parent follow-up", reminder: "Check parent", at: future,
  });
  const childScheduleId = await f.schedules.schedule(childConv.id, {
    kind: "once", requestId: "child-sched", title: "Child follow-up", reminder: "Check child", at: future,
  });
  await waitFor(() => f.runtime.engine.getTask(parentScheduleId, bg), t => t?.state.status === "sleeping");
  await waitFor(() => f.runtime.engine.getTask(childScheduleId, bg), t => t?.state.status === "sleeping");

  const scheduleReview = async (convId: ConversationId, noteId: string): Promise<TaskId<null>> => {
    let taskId: TaskId<null> | null = null;
    await f.runtime.engine.commit(async tx => {
      await f.notifications.schedule(tx, convId, noteId, 1, false, Date.now());
      taskId = (await tx.doc(NotificationBatch, convId)).task;
    }, bg);
    await waitFor(() => f.runtime.engine.getTask(taskId!, bg), t => t?.state.status === "sleeping");
    return taskId!;
  };
  const parentReviewId = await scheduleReview(parentConv.id, "note-parent");
  const childReviewId = await scheduleReview(childConv.id, "note-child");
  await f.scheduleView.refresh();
  expect(f.scheduleView.list(parentId).waits).toHaveLength(1);
  expect(f.scheduleView.list(childId).waits).toHaveLength(1);

  // Archive parent -> stops parent + nested sub-thread and cancels all auto-run triggers.
  await f.service.updateChat(parentId, { archived: true });

  expect(f.store.get(parentId)?.archived).toBe(true);
  expect(f.store.get(childId)?.archived).toBe(true);
  expect(f.wasHoldAborted()).toBe(true);
  expect(await pendingPrompt).toEqual({ status: "cancelled" });
  expect((await f.runtime.engine.snapshot(InboxDoc, parentConv.id, bg))?.items).toEqual([]);
  expect((await f.runtime.engine.snapshot(LiveDoc, parentConv.id, bg))?.run).toBeUndefined();
  expect((await f.runtime.engine.getTask(parentScheduleId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.getTask(childScheduleId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.getTask(parentReviewId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.getTask(childReviewId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.snapshot(NotificationBatch, parentConv.id, bg))?.pending).toEqual([]);
  expect((await f.runtime.engine.snapshot(NotificationBatch, childConv.id, bg))?.pending).toEqual([]);
  expect(f.scheduleView.summaries()).toEqual({});
  expect(f.stoppedTemporaryChats).toEqual(expect.arrayContaining([parentId, childId]));
  expect(f.service.notificationDestination(parentConv.id)).toBeUndefined();

  // Another chat notifying an archived chat writes passively without scheduling a wake.
  const senderLease = await f.service.createSession({});
  cleanup.push(() => senderLease.release());
  const senderId = senderLease.runtime.sessionId;
  const senderConv = await f.runtime.conversation(senderId);
  f.provider.setResponses([
    fauxAssistantMessage([fauxToolCall("notify", { to: "chat", chat_id: parentId, title: "FYI", content: "Passive note", urgent: true })], { stopReason: "toolUse" }),
    fauxAssistantMessage("notified"),
  ]);
  await f.service.submitSessionMessage(senderId, { text: "send note to archived", images: [] });
  await senderConv.waitForIdle(bg);
  expect((await f.runtime.engine.snapshot(NotificationBatch, parentConv.id, bg))?.task).toBeNull();
  expect((await f.runtime.engine.snapshot(NotificationBatch, parentConv.id, bg))?.pending).toEqual([]);

  // Unarchiving keeps the chat usable without resurrecting cancelled work.
  await f.service.updateChat(parentId, { archived: false });
  expect(f.store.get(parentId)?.archived).toBe(false);
  expect(f.store.get(childId)?.archived).toBe(false);
  f.provider.setResponses([fauxAssistantMessage("back online")]);
  await f.service.submitSessionMessage(parentId, { text: "hello again", images: [] });
  await parentConv.waitForIdle(bg);
  expect(f.scheduleView.list(parentId).waits).toEqual([]);
}, 15_000);

it("self-archiving via this_thread cancels schedules/notifications and stops without deadlocking", async () => {
  const f = await createFixture();
  const lease = await f.service.createSession({});
  cleanup.push(() => lease.release());
  const chatId = lease.runtime.sessionId;
  const conv = await f.runtime.conversation(chatId);

  const scheduleId = await f.schedules.schedule(conv.id, {
    kind: "once", requestId: "self-sched", title: "Later", reminder: "Ping", at: Date.now() + 60_000,
  });
  await waitFor(() => f.runtime.engine.getTask(scheduleId, bg), t => t?.state.status === "sleeping");
  let reviewId: TaskId<null> | null = null;
  await f.runtime.engine.commit(async tx => {
    await f.notifications.schedule(tx, conv.id, "note-self", 1, false, Date.now());
    reviewId = (await tx.doc(NotificationBatch, conv.id)).task;
  }, bg);
  await waitFor(() => f.runtime.engine.getTask(reviewId!, bg), t => t?.state.status === "sleeping");

  f.provider.setResponses([
    fauxAssistantMessage([fauxToolCall("this_thread", { operation: "update", archived: true })], { stopReason: "toolUse" }),
    fauxAssistantMessage("post-archive reply should be aborted"),
  ]);
  await f.service.submitSessionMessage(chatId, { text: "archive yourself", images: [] });

  await waitFor(async () => f.store.get(chatId)?.archived === true, Boolean);
  await conv.waitForIdle(bg);

  expect(f.store.get(chatId)?.archived).toBe(true);
  expect((await f.runtime.engine.getTask(scheduleId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.getTask(reviewId!, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect(f.scheduleView.summaries()).toEqual({});
}, 15_000);

it("keeps FYIs passive and wakes the coordinator once for a repeated ready handoff", async () => {
  const f = await createFixture();
  const project = await f.service.createProject({ name: "Handoff", instructions: "" });
  const worker = await f.service.createProjectThread(project.id, { name: "worker", title: "Worker", goal: "test", autostart: false });
  const receiver = await f.runtime.conversation(project.coordinatorChatId);
  const sender = await f.runtime.conversation(worker.chatId);
  const send = async (event: "info" | "ready") => {
    f.provider.setResponses([
      fauxAssistantMessage([fauxToolCall("notify", { to: "project", event, title: "Build", content: "Worker evidence" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("Recorded"), fauxAssistantMessage("Reviewed"),
    ]);
    await f.service.submitSessionMessage(worker.chatId, { text: `send ${event}`, images: [] });
    await sender.waitForIdle(bg);
  };
  const entries = async () => (await receiver.entries({ order: "ascending" }, 50, undefined, bg)).items;
  const reviews = async () => (await entries()).filter(e => e.kind === "promi.notification-review");
  await send("info");
  expect((await entries()).filter(e => e.kind === "promi.notification")).toHaveLength(1);
  expect((await f.runtime.engine.snapshot(NotificationBatch, receiver.id, bg))?.task ?? null).toBeNull();
  await send("ready");
  expect(await waitFor(reviews, items => items.length > 0)).toHaveLength(1);
  await receiver.waitForIdle(bg);
  await send("ready");
  expect(await reviews()).toHaveLength(1);
  const items = (await f.service.getSessionTrajectory(project.coordinatorChatId)).items;
  const reports = items.filter(item => item.role === "notification");
  expect(reports.map(item => item.project?.event)).toEqual(["info", "ready"]);
  expect(reports[1]).toMatchObject({ content: "", source: { chatId: worker.chatId }, urgent: false });
  expect((await reviews())[0]?.data).toMatchObject({ ids: [reports[1]?.notificationId] });
}, 15_000);

it("archiving a project stops its coordinator and threads and cancels their schedules/notifications without changing chat.archived", async () => {
  const f = await createFixture();
  const project = await f.service.createProject({ name: "Cleanup Project", instructions: "Test project instructions" });
  const worker = await f.service.createProjectThread(project.id, { name: "worker-1", title: "Worker 1", goal: "test", autostart: false });
  const coordConv = await f.runtime.conversation(project.coordinatorChatId);
  const workerConv = await f.runtime.conversation(worker.chatId);

  const coordSched = await f.schedules.schedule(coordConv.id, {
    kind: "once", requestId: "coord-sched", title: "Coord", reminder: "Coord check", at: Date.now() + 60_000,
  });
  const workerSched = await f.schedules.schedule(workerConv.id, {
    kind: "once", requestId: "worker-sched", title: "Worker", reminder: "Worker check", at: Date.now() + 60_000,
  });
  await waitFor(() => f.runtime.engine.getTask(coordSched, bg), t => t?.state.status === "sleeping");
  await waitFor(() => f.runtime.engine.getTask(workerSched, bg), t => t?.state.status === "sleeping");

  // Worker has an active tool running when the project is archived.
  f.provider.setResponses([fauxAssistantMessage([fauxToolCall("hold_until_aborted", {})], { stopReason: "toolUse" })]);
  await f.service.submitSessionMessage(worker.chatId, { text: "run worker", images: [] });
  await f.enteredHold.promise;

  await f.service.setProjectArchived(project.id, true);

  expect(f.wasHoldAborted()).toBe(true);
  expect(f.store.get(project.coordinatorChatId)?.archived).toBe(false);
  expect(f.store.get(worker.chatId)?.archived).toBe(false);
  expect((await f.runtime.engine.getTask(coordSched, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect((await f.runtime.engine.getTask(workerSched, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
  expect(f.scheduleView.summaries()).toEqual({});
  expect(f.service.notificationDestination(workerConv.id)).toBeUndefined();
  expect(f.service.notificationDestination(coordConv.id)).toBeUndefined();
}, 15_000);
