import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime, createNativeFoundation, createSchedules } from "@promi/runtime";
import { AgentDoc, context, MemoryStorage, type ConversationId, type TaskId } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider } from "@promi/runtime/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { ProductChat, bg as productBg } from "../src/core/system/product-tools/state.js";
import { createNativeProfileDirectories } from "../src/core/prompts/profile.js";
import { NativePromiService } from "../src/core/chats/service.js";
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
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function waitFor<T>(read: () => T | Promise<T>, predicate: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  return read();
}

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-service-reliability-"));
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
  const provider = fauxProvider({ tokensPerSecond: Infinity, models: [
    { id: "thinker", reasoning: true, contextWindow: 200_000 },
    { id: "plain", reasoning: false, contextWindow: 50_000 },
  ] });
  const providerId = provider.provider.id;
  models.setProvider(provider.provider);
  const modelSettings = new NativeModelSettings(models, config, { read: () => ({}), save: () => {} });
  await modelSettings.selectModel(providerId, "thinker");
  config.update({ models: { modelOverrides: { [`${providerId}/plain`]: true } } });
  const privateAuthority = new NativePrivateAuthority(models);
  cleanup.push(
    () => config.close(), () => store.close(), () => toolPolicies.close(), () => interactions.close(),
    () => operations.close(), () => automations.close(), () => skills.close(), () => vault.close(),
    () => models.close(), () => modelSettings.close(), () => privateAuthority.close(),
  );

  let service!: NativePromiService;
  const schedules = createSchedules({ product: {
    capture: (tx, id) => service.scheduleProduct().capture(tx, id),
    resolve: (tx, binding, task, purpose) => service.scheduleProduct().resolve(tx, binding, task, purpose),
    assertAdmission: () => lifecycle.assertAdmission(), assertRetained: () => lifecycle.assertRetained(),
  } });
  const hostOperations = createNativeHostOperations();
  const notifications = createNativeNotifications({
    authorize: id => service.notificationDestination(id),
    authorizeCommit: (tx, id) => service.assertNativeReady(tx, id),
  });
  const foundation = createNativeFoundation({ role: "Service reliability test" });
  cleanup.push(() => foundation.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: models.models,
    extensions: [schedules.extension, notifications.extension, hostOperations.extension, ...foundation.extensions],
    beginModelOperation: privateAuthority.beginModelOperation,
    policy: async () => ({ kind: "allow", revision: "service-reliability" }),
  });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(schedules);
  const plugins = composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind: async run => { await run(); } } });
  let appState!: AppStateService;

  /** One core process's service; a second call over the same storage and database acts as a restart. */
  async function start() {
    const scheduleView = await NativeScheduleView.open(runtime.engine, schedules, id => store.get(id), () => {},
      id => store.projectForChat(id)?.project.archived === true);
    appState = new AppStateService(paths, store, interactions, operations, trustedDirectories, config, scheduleView, plugins);
    service = new NativePromiService({
      paths, store, lifecycle, interactions, trustedDirectories, config, plugins, modelSettings, skills, toolPolicies,
      vault, defaultUserInfo: "", appState, automations, native: runtime, hostOperations, notifications, scheduleView,
      activity: appState, models: models.models,
      pluginAgentChange: () => ({}),
      defaults: { model: { provider: providerId, modelId: "thinker" }, thinkingLevel: "high" },
      mainChatGreeting: false, historySnapshotsDirectory: paths.nativeHistorySnapshotsDir,
      reloadResources: async () => {},
    });
    const current = service, state = appState;
    cleanup.push(() => state.close(), () => current.close());
    await service.initialize();
    return service;
  }
  await start();
  runtime.resume();
  return { paths, store, config, runtime, provider, providerId, lifecycle, notifications, start,
    get service() { return service; }, get appState() { return appState; } };
}
type Fixture = Awaited<ReturnType<typeof createFixture>>;
function activity(f: Fixture) {
  const envelope = f.appState.snapshotSection("activity");
  if (envelope.section !== "activity") throw new Error("Unexpected state section");
  return envelope.state;
}

async function chatWithTurns(f: Fixture, answers: string[]) {
  const lease = await f.service.createSession({});
  cleanup.push(() => lease.release());
  const id = lease.runtime.sessionId;
  for (const answer of answers) {
    f.provider.setResponses([fauxAssistantMessage(answer)]);
    await f.service.submitSessionMessage(id, { text: `Question for ${answer}`, images: [] });
    const conversation = await f.runtime.conversation(id);
    await conversation.waitForIdle(bg);
  }
  return { id, lease, conversation: await f.runtime.conversation(id) };
}

describe("native service reliability", () => {
  it("finishes a deletion interrupted after its tombstone instead of refusing to start", async () => {
    const f = await createFixture();
    const { id, lease, conversation } = await chatWithTurns(f, ["Hello"]);
    await lease.release();
    // A crash between the tombstone commit and product cleanup leaves this state behind.
    await conversation.commit(async tx => { (await tx.doc(ProductChat, conversation.id)).phase = "deleted"; }, productBg);
    await f.service.close();

    const restarted = await f.start();
    expect(f.store.get(id)).toBeDefined();
    expect(restarted.notificationDestination(conversation.id)).toBeUndefined();
    await restarted.completeInterruptedDeletions();
    expect(f.store.get(id)).toBeUndefined();
    // Idempotent: nothing is left to finish.
    await restarted.completeInterruptedDeletions();
  });

  it("holds an admission lease while deleting or rewinding, so a plugin publication cannot rebind mid-change", async () => {
    const f = await createFixture();
    const doomed = await chatWithTurns(f, ["Doomed"]);
    await doomed.lease.release();
    const deleting = f.service.deleteSession(doomed.id);
    expect(f.lifecycle.snapshot().active).toBe(1);
    await deleting;
    expect(f.lifecycle.snapshot().active).toBe(0);
    expect(f.store.get(doomed.id)).toBeUndefined();

    const kept = await chatWithTurns(f, ["First", "Second"]);
    const items = (await f.service.getSessionTrajectory(kept.id)).items;
    const secondQuestion = items.filter(item => item.role === "user").at(-1)!;
    const rewinding = f.service.rewindSession(kept.id, secondQuestion.id);
    expect(f.lifecycle.snapshot().active).toBeGreaterThanOrEqual(1);
    expect(await rewinding).toBe("Question for Second");
    expect(f.lifecycle.snapshot().active).toBe(0);
    // The publication rebind after the branch change targets the current branch only.
    await expect(f.service.rebindNativePluginResources()).resolves.toBeUndefined();
  });

  it("replays with a model lacking the chat's effort by using the nearest effort that model supports", async () => {
    const f = await createFixture();
    const { id } = await chatWithTurns(f, ["Thoughtful answer"]);
    expect((await (await f.runtime.conversation(id)).agent(bg)).thinkingLevel).toBe("high");
    const question = (await f.service.getSessionTrajectory(id)).items.find(item => item.role === "user")!;
    f.provider.setResponses([fauxAssistantMessage("Plain answer")]);
    await f.service.replaySession(id, question.id, { provider: f.providerId, id: "plain" });
    const branch = await f.runtime.conversation(id);
    await branch.waitForIdle(bg);
    expect(await branch.agent(bg)).toMatchObject({ model: { provider: f.providerId, modelId: "plain" }, thinkingLevel: "off" });
    const answers = (await f.service.getSessionTrajectory(id)).items.filter(item => item.role === "assistant");
    expect(answers.at(-1)?.content).toEqual([{ type: "text", text: "Plain answer" }]);
  });

  it("pages history past runs of entries that have no visible message", async () => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["Older answer"]);
    // More hidden entries than one storage page, between two visible turns.
    for (let batch = 0; batch < 3; batch++) {
      await conversation.commit(async tx => { for (let i = 0; i < 100; i++) await tx.appendEntry(conversation.id, { kind: "test.hidden" }); }, bg);
    }
    f.provider.setResponses([fauxAssistantMessage("Newer answer")]);
    await f.service.submitSessionMessage(id, { text: "Question for Newer answer", images: [] });
    await conversation.waitForIdle(bg);

    const newest = await f.service.listSessionHistory(id, undefined, 2);
    expect(newest.items.map(item => item.role)).toEqual(["user", "assistant"]);
    expect(newest.nextBefore).toBe(newest.items[0]!.id);
    const older = await f.service.listSessionHistory(id, newest.nextBefore!, 2);
    expect(older.items.map(item => item.content)).toEqual([
      [{ type: "text", text: "Question for Older answer" }], [{ type: "text", text: "Older answer" }],
    ]);
    expect(older.nextBefore).toBeNull();
  });

  it("only opens the exact compaction marker in the selected chat", async () => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["Earlier"]);
    const other = await chatWithTurns(f, ["Unrelated"]);
    const entryId = await conversation.commit(async tx => {
      const entry = await tx.appendEntry(conversation.id, { kind: "promi.legacy-compaction",
        model: [{ role: "user", content: "Saved summary", timestamp: 1234 }] });
      return entry.id;
    }, bg);
    const marker = `d-${entryId}-0`;
    expect(await f.service.getCompactionSummary(id, marker)).toEqual({ id: marker, summary: "Saved summary", timestamp: 1234 });
    await expect(f.service.getCompactionSummary(other.id, marker)).rejects.toThrow("Compaction not found");
    await expect(f.service.getCompactionSummary(id, `d-${entryId}-1`)).rejects.toThrow("Compaction not found");
    await expect(f.service.getCompactionSummary(id, `d-0${entryId}-0`)).rejects.toThrow("Invalid transcript");
  });

  it("keeps paging through large text and loads saved images separately", async () => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["Oldest answer"]);
    const large = "x".repeat(2_200_000);
    const oversized = "y".repeat(4_300_000);
    const image = Buffer.concat([
      Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
      Buffer.alloc(3_200_000),
    ]);
    await conversation.commit(async tx => {
      await tx.appendEntry(conversation.id, { kind: "test.history", model: [
        { role: "user", timestamp: Date.now(), content: [
          { type: "text", text: large },
          { type: "image", mimeType: "image/png", data: image.toString("base64") },
        ] },
        { role: "user", timestamp: Date.now(), content: oversized },
        { role: "user", timestamp: Date.now(), content: large },
      ] });
    }, bg);

    const newest = await f.service.listSessionHistory(id);
    expect(newest.items).toHaveLength(1);
    expect(newest.items[0]?.content).toEqual([{ type: "text", text: large }]);
    expect(newest.nextBefore).toBe(newest.items[0]?.id);
    const oversizedPage = await f.service.listSessionHistory(id, newest.nextBefore!);
    expect(oversizedPage.items).toHaveLength(1);
    expect(oversizedPage.items[0]?.content).toEqual([{ type: "text", text: oversized }]);
    expect(oversizedPage.nextBefore).toBe(oversizedPage.items[0]?.id);
    const older = await f.service.listSessionHistory(id, oversizedPage.nextBefore!);
    const attached = older.items.at(-1)!;
    expect(attached.content).toEqual([
      { type: "text", text: large },
      { type: "storedImage", index: 1, mimeType: "image/png", byteLength: image.length },
    ]);
    const loaded = await f.service.readTranscriptImage(id, attached.id, 1);
    expect(loaded.contentType).toBe("image/png");
    expect(loaded.bytes.equals(image)).toBe(true);
    await expect(f.service.readTranscriptImage(id, attached.id, 0)).rejects.toThrow("Image not found");
    expect(older.items.map(item => item.role)).toEqual(["user", "assistant", "user"]);
    expect(older.nextBefore).toBeNull();
  });

  it("reconciles only the chat a commit touched", async () => {
    const f = await createFixture();
    const quiet = await chatWithTurns(f, ["Quiet"]);
    const busy = await chatWithTurns(f, ["Busy"]);
    const working = vi.spyOn(f.appState, "setSessionWorking");
    f.provider.setResponses([fauxAssistantMessage("Again")]);
    await f.service.submitSessionMessage(busy.id, { text: "One more", images: [] });
    await busy.conversation.waitForIdle(bg);
    await waitFor(() => working.mock.calls.filter(([id, value]) => id === busy.id && value === false).length, count => count > 0);
    expect(working.mock.calls.some(([id]) => id === busy.id)).toBe(true);
    expect(working.mock.calls.some(([id]) => id === quiet.id)).toBe(false);
  });

  it("publishes context usage and cache-miss notices for an opened chat", async () => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["Measured"]);
    const usage = await waitFor(() => activity(f).contextUsage[id], value => value !== undefined && value.tokens !== null);
    expect(usage).toMatchObject({ contextWindow: 200_000 });
    expect(usage!.tokens).toBeGreaterThan(0);

    // Two committed responses: the first wrote a large prompt cache, the second re-read it uncached.
    const answer = (cacheWrite: number, input: number) => ({ role: "assistant" as const, content: [{ type: "text" as const, text: "cached?" }],
      api: "faux", provider: f.providerId, model: "thinker", stopReason: "stop" as const, timestamp: Date.now(),
      usage: { input, output: 10, cacheRead: 0, cacheWrite, totalTokens: input + 10 + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    await conversation.commit(tx => tx.appendEntry(conversation.id, { kind: "test.answer", model: [answer(12_000, 100)] }), bg);
    await conversation.commit(tx => tx.appendEntry(conversation.id, { kind: "test.answer", model: [answer(0, 12_100)] }), bg);
    const notice = await waitFor(() => activity(f).notices.find(n => n.sessionId === id && n.kind === "cache_miss"), value => value !== undefined);
    expect(notice).toMatchObject({ missedTokens: 12_100 });
    expect(activity(f).contextUsage[id]).toMatchObject({ tokens: 12_110, contextWindow: 200_000 });

    // Changing the chat's model updates the context window without a new response.
    await conversation.commit(async tx => { (await tx.doc(AgentDoc, conversation.id)).model = { provider: f.providerId, modelId: "plain" }; }, bg);
    await waitFor(() => activity(f).contextUsage[id]?.contextWindow, window => window === 50_000);
    expect(activity(f).contextUsage[id]).toMatchObject({ contextWindow: 50_000, tokens: 12_110 });
  });

  it("does not replay a passive report or give it a new wake on journal recovery", async () => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["hello"]);
    const identity = (await f.runtime.engine.snapshot(ProductChat, conversation.id, bg))!.rowIdentity;
    const delivery = { id: "stable-change", identity };
    await f.service.hostNote(id, "Update", "Done", delivery);
    await f.service.hostNote(id, "Update", "Done", { ...delivery, wake: true });
    await expect(f.service.hostNote(id, "Update", "Different", delivery)).rejects.toThrow("another intent");
    const entries = (await conversation.entries({ order: "descending" }, 50, undefined, bg)).items;
    expect(entries.filter(e => e.kind === "promi.notification")).toHaveLength(1);
    expect(entries.some(e => e.kind === "promi.notification-review")).toBe(false);
    expect((await f.runtime.engine.snapshot(NotificationBatch, conversation.id, bg))?.task ?? null).toBeNull();
  });

  it("does not acknowledge later notifications when an already accepted form is retried", async () => {
    const f = await createFixture();
    const form = '<promi:ui version="1" id="reply"><html:input type="text" name="answer" /><promi:submit label="Answer" /></promi:ui>';
    const { id, conversation } = await chatWithTurns(f, [form]);
    const entries = async () => (await conversation.entries({ order: "descending" }, 50, undefined, bg)).items;
    const source = (await entries()).find(e => e.model?.[0]?.role === "assistant")!;
    const answer = { messageId: `d-${source.id}-0`, uiId: "reply", registryRevision: f.service.messageUiRegistry().revision, values: { answer: "ok" } };
    f.provider.setResponses([fauxAssistantMessage("Received")]);
    const original = await f.service.submitMessageUiAnswer(id, answer);
    await conversation.waitForIdle(bg);
    await conversation.commit(tx => f.notifications.schedule(tx, conversation.id, "later", 1, false, Date.now()), bg);
    const batch = () => f.runtime.engine.snapshot(NotificationBatch, conversation.id, bg);
    const pending = await batch();
    expect(pending?.pending).toHaveLength(1);
    await expect(f.service.submitMessageUiAnswer(id, { ...answer, values: { answer: "changed" } })).rejects.toThrow("another intent");
    expect(await f.service.submitMessageUiAnswer(id, answer)).toEqual(original);
    expect((await entries()).filter(e => e.kind === "promi.message-ui-answer")).toHaveLength(1);
    expect(await batch()).toEqual(pending);
  });

  it.each(["message", "interrupt", "none"])("reviews urgent work without inheriting a stale deadline (human response: %s)", async responded => {
    const f = await createFixture();
    const { id, conversation } = await chatWithTurns(f, ["hello"]);
    const batch = () => f.runtime.engine.snapshot(NotificationBatch, conversation.id, bg);
    const notify = (key: string, urgent: boolean) => conversation.commit(
      tx => f.notifications.schedule(tx, conversation.id, key, 1, urgent, Date.now()), bg);
    await notify("first", false);
    const first = (await batch())!.task!;
    const sleeping = await waitFor(() => f.runtime.engine.getTask(first, bg), t => t?.state.status === "sleeping");
    expect(sleeping?.state.status).toBe("sleeping");
    if (responded !== "none") {
      f.provider.setResponses([fauxAssistantMessage("Received")]);
      if (responded === "interrupt") await f.service.interruptSession(id, "Human response");
      else await f.service.submitSessionMessage(id, { text: "Human response", images: [] });
      await conversation.waitForIdle(bg);
      expect(await batch()).toEqual({ pending: [], task: null, due: 0 });
    }
    f.provider.setResponses([fauxAssistantMessage("Reviewed")]);
    await notify("urgent", true);
    expect((await batch())?.task).not.toBe(first);
    const reviews = async () => (await conversation.entries({ order: "descending" }, 50, undefined, bg)).items
      .filter(entry => entry.kind === "promi.notification-review");
    const result = await waitFor(reviews, items => items.length > 0);
    expect(result).toHaveLength(1);
    expect(result[0]?.data).toMatchObject({ ids: responded !== "none" ? ["urgent"] : ["first", "urgent"] });
    await conversation.waitForIdle(bg);
    expect(await batch()).toEqual({ pending: [], task: null, due: 0 });
  });

  it("keeps notifications pending when a review fails, so the next notification reviews them all", async () => {
    const f = await createFixture();
    const { conversation } = await chatWithTurns(f, ["Before"]);
    const model = `${f.providerId}/thinker`;
    f.config.update({ models: { modelOverrides: { [model]: false } } });
    const notify = async (id: string) => {
      let task: TaskId<null> | null = null;
      await f.runtime.engine.commit(async tx => {
        await f.notifications.schedule(tx, conversation.id, id, 1, true, Date.now());
        task = (await tx.doc(NotificationBatch, conversation.id as ConversationId)).task;
      }, bg);
      if (task === null) throw new Error("No review was scheduled");
      return task;
    };
    const failed = await notify("note-1");
    const state = await waitFor(() => f.runtime.engine.getTask(failed, bg), t => t?.state.status === "terminal");
    expect(state?.state).toMatchObject({ status: "terminal", outcome: { status: "failed" } });
    expect(await f.runtime.engine.snapshot(NotificationBatch, conversation.id, bg)).toMatchObject({ task: null, pending: [{ id: "note-1", depth: 1 }] });

    f.config.update({ models: { modelOverrides: { [model]: true } } });
    f.provider.setResponses([fauxAssistantMessage("Reviewed")]);
    const retried = await notify("note-2");
    expect(retried).not.toBe(failed);
    const done = await waitFor(() => f.runtime.engine.getTask(retried, bg), t => t?.state.status === "terminal");
    expect(done?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
    const reviews = (await conversation.entries({ order: "descending" }, 50, undefined, bg)).items.filter(entry => entry.kind === "promi.notification-review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.data).toMatchObject({ ids: ["note-1", "note-2"] });
  });
});
