import { PluginPublicationDeferred } from "../src/core/system/product-tools/platform-publication.js";
// UNRUN. Real config + native registry + composition barrier. Isolated publication tests,
// not app HTTP or tool-execution evidence (see native-todo-workflow.e2e.mjs).
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { defineExtension, defineTool, InboxDoc, MemoryStorage, schema, context } from "@promi/runtime/native";
import { ProductConfigStore } from "../src/core/config/store.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { composeNativePlugins, nativePluginPublicationBarrier } from "../src/core/system/plugins/composition.js";
import { createNativePlatformSchedules } from "../src/core/lifecycle/platform-composition.js";
import { PUBLICATION_DRAIN_MS } from "../src/core/system/product-tools/platform-publication.js";
import { createNativeNotifications, NotificationBatch } from "../src/core/system/product-tools/notifications.js";
import { ProductChat } from "../src/core/system/product-tools/state.js";
import { createNativeSupervisorDrain, hasActiveNativeSubmissions, inspectNativePublicationQuiescence } from "../src/core/system/product-tools/publication-quiescence.js";
import { STARTING_PLUGIN_CODE } from "../src/core/system/plugins/manager.js";
import { PluginLifecycle } from "../src/core/system/plugins/lifecycle.js";
import { chatApprovedPluginCode, createNativeApplicationCodeConsent, PluginCodeApprovals, settingsPluginActivation, revokeSettingsPluginApproval } from "../src/core/system/plugins/code-consent.js";
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
it("saves five Settings choices while chats work, then applies them in one rebind without Reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-publication-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins");
  for (const [id, defaultEnabled] of [["notes", false], ["unrelated", true], ...["one", "two", "three", "four"].map(id => [id, false] as const)] as const) {
    const plugin = join(discovery, id);
    mkdirSync(join(plugin, "com.promi"), { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: id, description: "Synthetic plugin", extensions: { "com.promi": { defaultEnabled, native: { contract: 1, entry: "./com.promi/entry.mjs" } } } }));
    writeFileSync(join(plugin, "com.promi/entry.mjs"), `export default () => ({ name: "plugin.${id}" });`);
  }
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const lifecycle = new LifecycleGate(); let rebinds = 0;
  const platform = createNativePlatformSchedules({ row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => lifecycle.assertAdmission() });
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [platform.schedules.extension],
    policy: async () => ({ kind: "deny", revision: "isolated" }) }); cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => { expect(lifecycle.accepting).toBe(false); rebinds++; } });
  const consentLifetime = new AbortController(); cleanup.push(() => consentLifetime.abort());
  const approvals = new PluginCodeApprovals(join(root, "approvals.json"));
  const consent = createNativeApplicationCodeConsent({ approvals, ready: () => true, signal: consentLifetime.signal });
  let busyDeferrals = 0;
  const plugins = composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind: async (work, options) => {
    try { await barrier(work, options); }
    catch (error) { if (error instanceof PluginPublicationDeferred) busyDeferrals++; throw error; }
  }, consent: (source, stage) => source.plugin === "unrelated" || consent(source, stage) } }); cleanup.push(() => plugins.close());
  await plugins.reloadPlugins();
  expect(plugins.isEnabled("unrelated")).toBe(true);
  let markEntered!: () => void, releaseReload!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const resume = new Promise<void>(resolve => { releaseReload = resolve; });
  const outer = barrier(async () => { markEntered(); await resume; await plugins.reloadPlugins(); });
  try {
    await entered;
    await expect(barrier(async () => { throw new Error("must not run"); }, { onlyIfIdle: true })).rejects.toBeInstanceOf(PluginPublicationDeferred);
  } finally { releaseReload(); await outer; }
  const rebindsBefore = rebinds, unrelated = plugins.source("unrelated");
  const accepted = lifecycle.enter("accepted root setup");
  try {
    const saved = await settingsPluginActivation.run("notes", () => plugins.setPreference("notes", "enabled"));
    expect(saved.preference).toBe("enabled"); expect(config.snapshot().value.plugins.overrides.notes).toBe(true);
    for (const id of ["one", "two", "three", "four"]) {
      await settingsPluginActivation.run(id, () => plugins.setPreference(id, "enabled"));
    }
    await vi.waitFor(() => expect(busyDeferrals).toBeGreaterThanOrEqual(1));
    expect(plugins.snapshot().find(p => p.id === "notes")).toMatchObject({ status: "installing", message: "Saved · waiting to apply…" });
    expect(rebinds).toBe(rebindsBefore); expect(lifecycle.accepting).toBe(true);
    expect(plugins.isEnabled("notes")).toBe(false);
    expect(plugins.isEnabled("unrelated")).toBe(true);
    expect(plugins.source("unrelated")).toBe(unrelated);
  } finally { accepted.release(); }
  await plugins.whenApplied();
  expect(rebinds).toBe(rebindsBefore + 1);
  expect(["notes", "one", "two", "three", "four"].every(id => plugins.isEnabled(id))).toBe(true);
  expect(approvals.has(plugins.source("notes")!)).toBe(true);
  const acceptedAgain = lifecycle.enter("another chat is replying");
  try {
    revokeSettingsPluginApproval("notes");
    const saved = await plugins.setPreference("notes", "disabled");
    expect(saved).toMatchObject({ preference: "disabled", enabled: false });
    expect(plugins.isEnabled("unrelated")).toBe(true);
    expect(rebinds).toBe(rebindsBefore + 1); expect(lifecycle.accepting).toBe(true);
  } finally { acceptedAgain.release(); }
  await plugins.whenApplied();
  expect(plugins.isEnabled("notes")).toBe(false);
  expect(plugins.snapshot().find(p => p.id === "notes")?.status).toBe("disabled");
  const acceptedLast = lifecycle.enter("chat continues during a new enable request");
  try {
    await settingsPluginActivation.run("notes", () => plugins.setPreference("notes", "enabled"));
    writeFileSync(join(discovery, "notes/com.promi/entry.mjs"), `export default () => ({ name: "plugin.notes" }); // changed after approval`);
  } finally { acceptedLast.release(); }
  await plugins.whenApplied();
  expect(plugins.isEnabled("notes")).toBe(false);
  expect(plugins.isEnabled("unrelated")).toBe(true);
});

it("repairs a failed host rebind without replaying the plugin change or leaving chats paused", async () => {
  const lifecycle = new LifecycleGate();
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => lifecycle.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [platform.schedules.extension],
    policy: async () => ({ kind: "deny", revision: "projection-repair-test" }),
  });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  let attempts = 0;
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => { expect(lifecycle.accepting).toBe(false); },
    rebind: async () => { if (++attempts === 1) throw new Error("Transient host rebind error"); },
  });
  const change = vi.fn(async () => { expect(lifecycle.accepting).toBe(false); });
  await barrier(change);
  expect(change).toHaveBeenCalledTimes(1);
  expect(attempts).toBe(2);
  expect(lifecycle.accepting).toBe(true);
});

it("preserves the live copy and keeps the upgrade retryable when the production drain times out", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-plugin-selection-"));
  cleanup.push(async () => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(async () => config.close());
  const gate = new LifecycleGate();
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => gate.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [platform.schedules.extension], policy: async () => ({ kind: "deny", revision: "selection-test" }),
  });
  cleanup.push(() => runtime.close());
  const barrier = nativePluginPublicationBarrier({ lifecycle: gate, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => {},
  });
  const plugins = composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind: barrier } });
  cleanup.push(() => plugins.close());
  runtime.bindLifecycle(platform.schedules);
  const lifecycle = new PluginLifecycle(paths, {
    owner: id => plugins.origin(id), problem: id => plugins.problem(id),
    reserveMutation: id => plugins.reserveMutation(id),
    apply: (id, enabled, publishSelection, restoreSelection) => plugins.applyLocalPlugin(id, enabled, publishSelection, restoreSelection),
  });
  const source = join(root, "board");
  mkdirSync(source);
  const write = (version: string) => writeFileSync(join(source, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "board", version, description: version,
  }));
  write("1.0.0");
  lifecycle.prepare(source);
  await lifecycle.activate("board");
  write("2.0.0");
  lifecycle.prepare(source);
  const record = join(paths.managedPluginsDir, "lifecycle.json");
  const before = readFileSync(record, "utf8");
  const active = join(lifecycle.activeRoot, "board");
  const previous = realpathSync(active);
  const admitted = gate.enter("chat still replying");
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    const activation = lifecycle.run({ action: "activate", plugin: "board" });
    const rejected = expect(activation).rejects.toThrow("waited 30 seconds");
    await vi.advanceTimersByTimeAsync(10_000);
    gate.enter("another chat can queue while activation waits").release();
    expect(readFileSync(record, "utf8")).toBe(before);
    expect(lifecycle.inspect()[0]).toMatchObject({ current: { version: "1.0.0" }, pending: { version: "2.0.0" } });
    await vi.advanceTimersByTimeAsync(PUBLICATION_DRAIN_MS - 10_000);
    await rejected;
    expect(readFileSync(record, "utf8")).toBe(before);
    expect(realpathSync(active)).toBe(previous);
    expect(plugins.snapshot()[0]).toMatchObject({ description: "1.0.0", enabled: true });
    expect(gate.snapshot()).toEqual({ paused: false, active: 1 });
  } finally {
    vi.useRealTimers();
    admitted.release();
  }
  await lifecycle.activate("board");
  expect(lifecycle.inspect()[0]).toMatchObject({ current: { version: "2.0.0" }, previous: { version: "1.0.0" } });
  expect(plugins.snapshot()[0]).toMatchObject({ description: "2.0.0", enabled: true });
});

it("isolates a broken first install and restores a previously approved copy after a broken update", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-plugin-contained-failure-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const gate = new LifecycleGate();
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => gate.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [platform.schedules.extension],
    policy: async () => ({ kind: "deny", revision: "contained-failure" }) });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  const consentLifetime = new AbortController();
  cleanup.push(() => consentLifetime.abort());
  const approvalPath = join(root, "approvals.json");
  const approvals = new PluginCodeApprovals(approvalPath);
  const barrier = nativePluginPublicationBarrier({ lifecycle: gate, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => {},
  });
  const plugins = composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind: barrier,
    consent: createNativeApplicationCodeConsent({ approvals, ready: () => true, signal: consentLifetime.signal }),
  } });
  cleanup.push(() => plugins.close());
  const lifecycle = new PluginLifecycle(paths, {
    owner: id => plugins.origin(id), problem: id => plugins.problem(id),
    reserveMutation: id => plugins.reserveMutation(id),
    apply: (id, enabled, publishSelection, restoreSelection) => plugins.applyLocalPlugin(id, enabled, publishSelection, restoreSelection),
  });
  const folder = join(root, "board");
  mkdirSync(join(folder, "com.promi"), { recursive: true });
  const makeCopy = (version: string, good: boolean) => {
    writeFileSync(join(folder, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "board", version, description: version,
      extensions: { "com.promi": { native: { contract: 1, entry: "./com.promi/entry.mjs" } } },
    }));
    writeFileSync(join(folder, "com.promi", "entry.mjs"), good
      ? 'export default () => ({ name: "plugin.board" });'
      : 'throw new Error("fixture: rejected entry"); export default () => ({ name: "plugin.board" });');
    lifecycle.prepare(folder);
    const approved = lifecycle.loadTarget("board", "activate");
    if (!approved) throw new Error("No candidate");
    return chatApprovedPluginCode.run({ plugin: "board", digest: approved.digest, used: false },
      () => lifecycle.run({ action: "activate", plugin: "board" }, approved));
  };
  await expect(makeCopy("0.1.0", false)).rejects.toThrow("left it off");
  expect(lifecycle.inspect()[0]).toMatchObject({ enabled: false, pending: { version: "0.1.0" } });
  expect(gate.accepting).toBe(true);
  await expect(makeCopy("1.0.0", true)).resolves.toMatchObject({ enabled: true });
  const old = plugins.source("board");
  expect(old).toBeDefined();
  await expect(makeCopy("2.0.0", false)).rejects.toThrow("previous copy is still available");
  expect(lifecycle.inspect()[0]).toMatchObject({ enabled: true, current: { version: "1.0.0" }, pending: { version: "2.0.0" } });
  expect(plugins.source("board")).toMatchObject({ digest: old?.digest, root: old?.root });
  expect(plugins.source("board")).not.toBe(old);
  expect(new PluginCodeApprovals(approvalPath).has(old!)).toBe(true);
  const admission = gate.enter("another chat can submit");
  admission.release();
});

it("publishes plugins and drains supervisor while a notification-review task sleeps, and retires orphaned sleepers", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-notif-quiescence-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins");
  const plugin = join(discovery, "notes");
  mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "notes", description: "Synthetic plugin",
    extensions: { "com.promi": { defaultEnabled: false, native: { contract: 1, entry: "./com.promi/entry.mjs" } } },
  }));
  writeFileSync(join(plugin, "com.promi/entry.mjs"), 'export default () => ({ name: "plugin.notes" });');
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const lifecycle = new LifecycleGate();
  let destinationActive = true;
  const notifications = createNativeNotifications({
    authorize: () => {
      if (!lifecycle.accepting) return { paused: true };
      return destinationActive ? { publicId: "chat-1", identity: "id-1", enabled: true } : undefined;
    },
    authorizeCommit: async () => {},
  });
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => lifecycle.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [platform.schedules.extension, notifications.extension],
    policy: async () => ({ kind: "deny", revision: "notif-quiescence" }),
  });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  notifications.bind(runtime.engine);

  // Create a conversation with a non-urgent notification sleeping for the 15-minute debounce.
  const conv = await runtime.create("chat-1", { cwd: paths.workspaceDir });
  await conv.commit(async tx => {
    const state = await tx.doc(ProductChat, conv.id);
    state.phase = "ready"; state.publicId = "chat-1"; state.rowIdentity = "id-1";
    await notifications.schedule(tx, conv.id, "notif-1", 1, false, Date.now());
  }, context.BACKGROUND_CONTEXT);
  const batch = await runtime.engine.snapshot(NotificationBatch, conv.id, context.BACKGROUND_CONTEXT);
  expect(batch?.task).not.toBeNull();
  const reviewTaskId = batch!.task!;
  runtime.resume();
  await vi.waitFor(async () => {
    const task = await runtime.engine.getTask(reviewTaskId, context.BACKGROUND_CONTEXT);
    expect(task?.state.status).toBe("sleeping");
  });

  // Supervisor drain reports 0 active operations while notification-review is parked.
  const drain = createNativeSupervisorDrain({
    lifecycle, runtime, schedules: platform.schedules, notifications, maintenance: platform.maintenance,
  });
  cleanup.push(drain.release);
  const pluginPause = lifecycle.pauseMaintenance();
  try { expect(() => drain.assertPaused()).toThrow("Update drain is not active"); }
  finally { pluginPause.release(); }
  expect((await drain.state(true)).active).toBe(0);
  expect(() => drain.assertPaused()).not.toThrow();
  expect((await drain.state(false)).active).toBe(0);
  expect(() => drain.assertPaused()).toThrow("Update drain is not active");

  // Plugin startup & toggle succeed immediately without waiting on the 15-minute notification sleeper.
  const barrier = nativePluginPublicationBarrier({
    lifecycle, runtime: () => runtime,
    quiescence: () => ({ ...platform, notifications }),
    refreshResources: async () => {}, rebind: async () => {},
  });
  const consentLifetime = new AbortController();
  cleanup.push(() => consentLifetime.abort());
  const approvals = new PluginCodeApprovals(join(root, "approvals.json"));
  const plugins = composeNativePlugins({
    paths, config, runtime,
    manager: {
      withIdleRebind: barrier,
      consent: createNativeApplicationCodeConsent({ approvals, ready: () => true, signal: consentLifetime.signal }),
    },
  });
  cleanup.push(() => plugins.close());
  plugins.discoverForApproval();
  expect(plugins.snapshot().find(p => p.id === "notes")?.message).toBe(STARTING_PLUGIN_CODE);
  plugins.failStartup("Startup retry needed");
  expect(plugins.snapshot().find(p => p.id === "notes")?.message).toBe("Startup retry needed");

  await plugins.reloadPlugins();
  await settingsPluginActivation.run("notes", () => plugins.setPreference("notes", "enabled"));
  await plugins.whenApplied();
  expect(plugins.isEnabled("notes")).toBe(true);

  // Retiring an orphaned destination terminates the notification-review task instead of looping forever.
  destinationActive = false;
  await notifications.retire(conv.id);
  const retired = await runtime.engine.getTask(reviewTaskId, context.BACKGROUND_CONTEXT);
  expect(retired?.state.status).toBe("terminal");

  // Even without explicit retire(), a sleeper whose destination disappears retires itself on wake.
  const conv2 = await runtime.create("chat-2", { cwd: paths.workspaceDir });
  await conv2.commit(async tx => {
    await notifications.schedule(tx, conv2.id, "notif-2", 1, true, Date.now());
  }, context.BACKGROUND_CONTEXT);
  const batch2 = await runtime.engine.snapshot(NotificationBatch, conv2.id, context.BACKGROUND_CONTEXT);
  const orphanTaskId = batch2!.task!;
  runtime.resume();
  await vi.waitFor(async () => {
    const task = await runtime.engine.getTask(orphanTaskId, context.BACKGROUND_CONTEXT);
    expect(task?.state.status).toBe("terminal");
  });
});

it("does not block plugin startup, reload, or drain on dormant queued inbox items left after an aborted run", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-publication-dormant-inbox-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins");
  const plugin = join(discovery, "notes");
  mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "notes", description: "Synthetic plugin",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/entry.mjs" } } },
  }));
  writeFileSync(join(plugin, "com.promi/entry.mjs"), `export default () => ({ name: "plugin.notes" });`);

  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const lifecycle = new LifecycleGate();
  const bg = context.BACKGROUND_CONTEXT;
  const bounded = context.withAbortSignal(AbortSignal.timeout(4_000), bg);
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: Infinity });
  models.setProvider(faux.provider);
  let enterTool!: () => void, releaseTool!: () => void;
  const entered = new Promise<void>(resolve => { enterTool = resolve; });
  const released = new Promise<void>(resolve => { releaseTool = resolve; });
  const hold = defineTool({
    name: "hold_quiescence_fixture", description: "Hold a reply", parameters: schema.obj({}),
    async execute() { enterTool(); await released; return { output: [{ type: "text", text: "Released" }] }; },
  });
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => lifecycle.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models, policy: async () => ({ kind: "allow", revision: "fixture" }),
    extensions: [platform.schedules.extension, defineExtension({ name: "test.hold", tools: [hold] })],
  });
  cleanup.push(async () => { releaseTool(); await runtime.close(); });
  runtime.bindLifecycle(platform.schedules);

  const conv = await runtime.create("chat-1", { cwd: paths.workspaceDir, model: { provider: "faux", modelId: "faux-1" } });
  runtime.resume();
  faux.setResponses([fauxAssistantMessage(fauxToolCall(hold.name, {}), { stopReason: "toolUse" })]);
  const running = await conv.submit({ type: "input", content: "Start turn" }, bounded);
  await Promise.race([entered, running.wait(bounded).then(() => { throw new Error("Turn ended early"); })]);

  // Queue both a follow-up user draft and a passive host write (model-visible note) while busy.
  const queuedInput = await conv.submit({ type: "input", content: "Queued draft", whenBusy: "followUp" }, bounded);
  const queuedWrite = await conv.submit({
    type: "write",
    requestId: "promi:host-note:interrupted",
    entry: { kind: "promi.notification", data: { title: "Interrupted by an update" }, model: [{ role: "user", content: "Interrupted by an update", timestamp: Date.now() }] },
  }, bounded);
  expect((await queuedInput.status(bounded)).status).toBe("queued");
  expect((await queuedWrite.status(bounded)).status).toBe("queued");

  // While the run is active, quiescence MUST still report native-submissions-retained.
  const whileRunning = await runtime.engine.inspect(bg);
  expect(await hasActiveNativeSubmissions(runtime.engine, whileRunning)).toBe(true);
  const busyReport = await inspectNativePublicationQuiescence({ runtime, schedules: platform.schedules });
  expect(busyReport.blockers.some(b => b.reason === "native-submissions-retained")).toBe(true);

  // Abort the active generation without withdrawing queued items (reproducing an interrupted update).
  const genTask = whileRunning.tasks.find(t => t.record.kind === "pi.generation")!.record;
  releaseTool();
  await runtime.engine.abortTask(genTask.id, bounded);
  expect(await running.wait(bounded)).toMatchObject({ status: "unanswered", reason: "aborted" });
  await conv.waitForIdle(bounded);

  // Both queued submissions remain persisted in pi.inbox on the now-idle conversation.
  const afterAbort = await runtime.engine.inspect(bg);
  expect(afterAbort.tasks).toHaveLength(0);
  expect(afterAbort.submissions.map(s => s.status)).toEqual(["queued", "queued"]);
  expect((await runtime.engine.snapshot(InboxDoc, conv.id, bg))?.items).toHaveLength(2);
  expect(await hasActiveNativeSubmissions(runtime.engine, afterAbort)).toBe(false);

  // Supervisor drain reports 0 active operations.
  const drain = createNativeSupervisorDrain({ lifecycle, runtime, schedules: platform.schedules, maintenance: platform.maintenance });
  cleanup.push(drain.release);
  expect((await drain.state(true)).active).toBe(0);
  expect((await drain.state(false)).active).toBe(0);

  let rebinds = 0;
  // Startup plugin loading, reload, and Settings toggles succeed immediately without blocking on dormant inbox items.
  const barrier = nativePluginPublicationBarrier({
    lifecycle, runtime: () => runtime,
    quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => { rebinds++; },
  });
  const consentLifetime = new AbortController();
  cleanup.push(() => consentLifetime.abort());
  const approvals = new PluginCodeApprovals(join(root, "approvals.json"));
  const plugins = composeNativePlugins({
    paths, config, runtime,
    manager: {
      withIdleRebind: barrier,
      consent: createNativeApplicationCodeConsent({ approvals, ready: () => true, signal: consentLifetime.signal }),
    },
  });
  cleanup.push(() => plugins.close());
  await plugins.reloadPlugins();
  await settingsPluginActivation.run("notes", () => plugins.setPreference("notes", "enabled"));
  await plugins.whenApplied();
  expect(plugins.isEnabled("notes")).toBe(true);
  expect(rebinds).toBeGreaterThanOrEqual(2);
});
