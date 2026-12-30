import { DesignComments } from "../../features/review/design-comments.js";
import { PluginIdleWindowTimeout, PluginPublicationDeferred, type PluginPublicationOptions } from "../system/product-tools/platform-publication.js";
import { randomBytes, randomUUID } from "node:crypto";
import { importUserInfoFile } from "../prompts/user-info-file.js";
import { createNativeElectron, parseNativeElectronCallback, type NativeElectronCallback } from "../../features/desktop/electron.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { createAppPaths, requiredDirectories, type AppPaths } from "@promi/config";
export { createAppPaths };
import { createSchedules, canonical, startBackgroundPublication, type PromiRuntime } from "@promi/runtime";
import { openPromiRuntime } from "@promi/runtime/node";
import { context, resolveUntilOwner, type AgentChange, type Extension, type TaskId, type ToolExecutionApi } from "@promi/runtime/native";
import { builtinProviders, type Provider } from "@promi/runtime/models";
import { AppStateService } from "../state/app-state.js";
import { BashSupervisor } from "../bash/supervisor.js";
import { STANDARD_ROOT_MODEL_TOOLS, toolGroup } from "../system/product-tools/tool-groups.js";
import { createChatServer } from "../transport/chat-server.js";
import { DurableConsentBridge } from "../security/durable-consent.js";
import { durableFilesystem } from "../filesystem/durable-filesystem.js";
import { durableSecurity } from "../security/durable-security.js";
import { InteractionBroker } from "../state/interaction-broker.js";
import { InterruptibleOperationBroker } from "../state/interruptible-operations.js";
import { LifecycleGate } from "./gate.js";
import { publishLifecycleGate } from "./host.js";
import { createNativeHostOperations } from "../system/product-tools/host-operations.js";
import { loadNativeConfiguredProviders } from "../models/config.js";
import { NativeFileModelPreferences } from "../models/preferences.js";
import { NativeModelSettings } from "../models/settings.js";
import { createPrivateCredentialResolver, openNativeModelStorage } from "../models/storage.js";
import { createNativeNotifications } from "../system/product-tools/notifications.js";
import { NativePermissionJudgeOwner } from "../security/permission-judge-owner.js";
import { NativeCoreRecoverySource } from "./recovery-source.js";
import { NativePluginManager } from "../system/plugins/manager.js";
import { NativeProductBindings } from "../system/product-tools/bindings.js";
import { NATIVE_PRODUCT_TOOL_NAMES } from "../system/product-tools/tools.js";
import { ensureStartOfChatSkill } from "../prompts/start-of-chat.js";
import { ensureDesignSkill } from "../prompts/design.js";
import { ensureDevelopmentProjectSkill } from "../prompts/development-project.js";
import { ensureCliPartnersSkill } from "../prompts/cli-partners.js";
import { ensureBackgroundProcessesSkill } from "../prompts/background-processes.js";
import { ensureTaskWorkspace } from "../prompts/task-workspace.js";
import { createNativeProductEvents } from "../system/product-tools/events.js";
import { Subscriptions } from "../subscriptions/manager.js";
import { NativePromiService } from "../chats/service.js";
import { NativeApplicationService } from "./application-service.js";
import { PluginlessNativeService } from "./pluginless-service.js";
import { createNativePrompts } from "../prompts/prompts.js";
import { NativeRootCallAuthority } from "../system/product-tools/root-call-authority.js";
import { claimNativeProfile, createNativeProfileDirectories } from "../prompts/profile.js";
export { claimNativeProfile } from "../prompts/profile.js";
import { NativeScheduleView } from "../scheduling/schedule-view.js";
import { NativeSkillCatalog } from "../prompts/skills.js";
import { NativePromptTemplateCatalog, bundledPromptTemplatesRoot } from "../prompts/prompt-templates.js";
import { ProductConfigStore } from "../config/store.js";
import { ToolPolicyStore } from "../security/tool-policies.js";
import { ChatUploads } from "../chats/uploads.js";
import { rowIdentity } from "../system/product-tools/state.js";
import { TrustedDirectories } from "../filesystem/trusted-directories.js";
import { NativeModelAuth } from "../models/auth.js";
import { NativeModels } from "../models/models.js";
import { NativePrivateAuthority } from "../vault/private-authority.js";
import { NativePluginPrivateCredentials } from "../vault/plugin-private.js";
import { PrivateCredentialSlots } from "../vault/private-slots.js";
import { NativeVault } from "../vault/vault.js";
import { PromiWebSocketListener } from "../transport/websocket-listener.js";
import { nativeApplicationCatalogue, NATIVE_HOST_INGRESS_ACCEPTED } from "../system/plugins/catalogue.js";
import { composeNativePlugins, nativePluginPublicationBarrier, refreshNativePluginResources, NORMAL_NATIVE_CAPABILITIES } from "../system/plugins/composition.js";
import { createNativePluginCallers } from "../system/plugins/callers.js";
import { computerService } from "../system/plugins/computer-service.js";
import { nativePluginServices } from "../system/plugins/services.js";
import { createNativePluginResources } from "../system/plugins/resources.js";
import { createNativeApplicationCommands } from "../system/plugins/application-commands.js";
import { resolveResourceUrl } from "../chats/resource-urls.js";
import { NativeHostActionFence } from "../system/product-tools/host-action-fence.js";
import { createNativeConnectionTools, CONNECTION_TOOLS_EXTENSION } from "../system/mcp/connections-tools.js";
import { NativeMcpCallAuthority } from "../system/mcp/call-authority.js";
import { createNativeVoice } from "../../features/voice-mode/voice.js";
import { createPluginCredentialFetch, createPluginCredentialServices } from "../vault/plugin-credential-service.js";
import type { LocalSpeechPhysicalOptions } from "../../features/voice-mode/local-speech/index.js";
import { TemporaryToolsRegistry } from "../system/temporary-tools/registry.js";
import { createNativeTemporaryTools } from "../system/temporary-tools/tools.js";
import { installNativeSubagents } from "../system/subagents/installation.js";
import { SUBAGENTS_TOOL, type NativeSubagents } from "../system/subagents/subagents.js";
import { createNativePlatformAutomations, createNativePlatformSchedules, installNativePlatformWaits, NATIVE_PLATFORM_PRODUCT_TOOLS, nativePlatformProductEnabled } from "./platform-composition.js";
import { createRebuildReports } from "./rebuild-reports.js";
import { createNativePlatformLifecycle, supervisorClient } from "./platform-lifecycle.js";
import { approveUntilCheck } from "../scheduling/until-approval.js";
import { createNativeSecurityJudge } from "../security/judge-binding.js";
import { effectiveJudgeSettings } from "@promi/protocol";
import { createNativePlatformUntil } from "../scheduling/until-platform.js";
import { createNativeUntilReadSources } from "../scheduling/until-read-sources.js";
import { createUpdateDrain } from "./update-drain.js";
import { createNativeCompactionModel } from "../chats/compaction-model.js";
import { createNativeSupervisorDrain } from "../system/product-tools/publication-quiescence.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../system/product-tools/publication-quiescence-proof.js";
import { createNativeApplicationConnections } from "../system/mcp/application-connections.js";
import type { NativePluginInvocation, NativePluginService } from "../system/plugins/contract.js";
import type { ProductPrincipal } from "../system/product-tools/tool-contracts.js";
import { restoreNativeMemoryRestartDefinition } from "../chats/memory-recovery.js";
import { createNativeApplicationCodeConsent, PluginCodeApprovals } from "../system/plugins/code-consent.js";
import { bindNativePluginProviders } from "../system/plugins/providers.js";
import { bindNativePluginRuntimeResources } from "../system/plugins/runtime-resources.js";
import { createPluginModelAuthority } from "../system/plugins/model-authority.js";
import { applyModelLimitedToolSelection, modelAvailableTools } from "../system/plugins/tool-model-filters.js";
import { todoBoardMetadataService } from "../../features/todo-board/host.js";

const bg = context.BACKGROUND_CONTEXT;
// Root chats can search with bash. Directory listing is available through codemode and until checks.
const ALWAYS_VISIBLE_MODEL_TOOLS: ReadonlySet<string> = new Set([...STANDARD_ROOT_MODEL_TOOLS, "promi_ui"]);
const baseProducts = ["ask_questions", "promi_ui", "threads", "this_thread", "present", "settings", "classify"];
const disabled = () => { throw new Error("Unavailable in restricted native fixture; no action was performed"); };
/** How long startup keeps waiting for work left from the previous run to drain before plugins load. */
const STARTUP_PLUGIN_PATIENCE_MS = 15 * 60_000;
export interface NativeApplicationOptions {
  paths?: AppPaths;
  /** Private trusted launcher input only, consumed before tool/plugin environments open. */
  electronCallback?: NativeElectronCallback;
  /** Trusted host only: physical PCM inference dependency, not a speech service owner. */
  speechPhysical?: LocalSpeechPhysicalOptions;
  /** Sole synthetic boundary: a real native model Provider. Never a replacement issuer/runtime. */
  scriptedProviders?: readonly Provider[];
  startPaused?: boolean;
  lifecycleKey?: string;
  /** Private launcher input, never an HTTP/plugin/model field. */
  supervisorControl?: { url: string; key: string };
}
export function openNativeApplication(options: NativeApplicationOptions = {}) { return openApplication(options, false); }
/** Explicit capability restriction of exactly the same foundation. NEVER a fallback. */
export function openPluginlessNativeApplication(options: NativeApplicationOptions = {}) { return openApplication(options, true); }

async function openApplication(options: NativeApplicationOptions, restricted: boolean) {
  const paths = options.paths ?? createAppPaths();
  const electronCallback = options.electronCallback && parseNativeElectronCallback(options.electronCallback.url, options.electronCallback.token);
  const lock = claimNativeProfile(paths);
  const cleanup: Array<() => void | Promise<void>> = [() => lock.release()];
  const lifecycle = new LifecycleGate();
  const shutdown = new AbortController();
  let rebuildReports: ReturnType<typeof createRebuildReports> | undefined;
  let shuttingDown = false;
  let stopIngress: (() => Promise<void>) | undefined, stopRuntime: (() => Promise<void>) | undefined;
  let subscriptions: Subscriptions | undefined;
  let stopSchedulers: (() => void) | undefined;
  const closeAll = async () => {
    shuttingDown = true; lifecycle.close(); shutdown.abort();
    let failure: unknown;
    try { stopSchedulers?.(); } catch (error) { failure ??= error; }
    // Start closing ingress but do not wait on an HTTP request whose real native task
    // needs Harness closure to release. Harness close preserves durable pending work.
    const ingress = stopIngress?.().catch(error => { failure ??= error; });
    try { await subscriptions?.close(); } catch (error) { failure ??= error; }
    try { await stopRuntime?.(); } catch (error) { failure ??= error; }
    try { await ingress; } catch (error) { failure ??= error; }
    for (const close of cleanup.splice(0).reverse()) { try { await close(); } catch (error) { failure ??= error; } }
    if (failure) throw failure;
  };
  try {
    createNativeProfileDirectories(paths, requiredDirectories(paths)); chmodSync(paths.root, 0o700);
    lifecycle.setPaused(options.startPaused ?? false); publishLifecycleGate(lifecycle);
    // Match the existing isolated AppPaths convention before any package-owned
    // project approval/OAuth resolver is used. Never borrow ~/.pi from ambient defaults.
    if (!restricted) {
      const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = paths.agentDir;
      cleanup.push(() => { if (process.env.PI_CODING_AGENT_DIR === paths.agentDir) { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; } });
    }
    const config = new ProductConfigStore(paths); cleanup.push(() => config.close());
    if (!config.unreadable() && importUserInfoFile(paths.userInfoFile, config)) config.reload();
    const store = NativePromiService.prepareStore(paths); cleanup.push(() => store.close());
    if (store.list().some(row => row.sessionFile)) throw new Error("Legacy conversations require explicit migration; native will not resume them.");
    const policies = new ToolPolicyStore(paths.databaseFile); cleanup.push(() => policies.close());
    const interactions = new InteractionBroker(); cleanup.push(() => interactions.close());
    const operations = new InterruptibleOperationBroker(); cleanup.push(() => operations.close());
    const uploads = new ChatUploads(paths); cleanup.push(() => uploads.close());
    const trustedDirectories = new TrustedDirectories(paths, process.env, uploads);
    const supervisor = new BashSupervisor(); cleanup.push(() => supervisor.close());
    let appState: AppStateService | undefined;
    let voice: ReturnType<typeof createNativeVoice> | undefined;
    const vault = new NativeVault({ path: paths.vaultFile, onUnlock: () => connections?.vaultUnlocked(),
      onChange: () => { appState?.invalidateSettings(); void voice?.migrateKey(); } }); cleanup.push(() => vault.close());
    const slots = new PrivateCredentialSlots(config); slots.attach(vault);
    let modelHost: NativeModels | undefined;
    const resolver = createPrivateCredentialResolver();
    const modelStorage = openNativeModelStorage({ paths, lock, nativeModelsCacheFile: paths.nativeModelsCacheFile, resolver,
      onExternalChange: id => modelHost?.credentialChanged(id) }); cleanup.push(() => modelStorage.close());
    const auth = new NativeModelAuth(config, slots, { checkLegacySources: () => modelStorage.checkExternalChanges() });
    const models = new NativeModels(auth, { credentials: modelStorage.credentials, modelsStore: modelStorage.modelsStore });
    modelHost = models; cleanup.push(() => models.close());
    const modelSettings = new NativeModelSettings(models, config, new NativeFileModelPreferences(paths.settingsFile)); cleanup.push(() => modelSettings.close());
    for (const provider of loadNativeConfiguredProviders({ storage: modelStorage, bases: builtinProviders(), resolver })) modelSettings.setProvider(provider);
    if (options.scriptedProviders) { models.clearProviders(); for (const provider of options.scriptedProviders) modelSettings.setProvider(provider); }
    await modelSettings.refreshMetadata(); config.setModelAvailability((provider, id) => modelSettings.isAllowed(provider, id));

    let runtime!: PromiRuntime, roots!: NativeRootCallAuthority, judges!: NativePermissionJudgeOwner, service!: NativePromiService;
    let plugins!: NativePluginManager, children: NativeSubagents | undefined;
    let privateCredentials: NativePluginPrivateCredentials | undefined;
    let temporary: TemporaryToolsRegistry | undefined;
    let untilOwner: ReturnType<typeof createNativePlatformUntil> | undefined;
    let nativeCommands: ReturnType<typeof createNativeApplicationCommands> | undefined;
    let connections: ReturnType<typeof createNativeApplicationConnections> | undefined;
    let httpReady = false, judgeBound = false, connectionsStarted = false, reloadingResources = false;
    // Startup scheduling waits for plugins so resumed chats never run on a partial tool set.
    let pluginsLoaded = false, pluginStartupSettled = restricted;
    const privateAuthority = new NativePrivateAuthority(models, { assertModelUse: async (task, selection) => {
      if (await judges.assertModelUse(task)) return;
      const scheduled = await resolveUntilOwner(runtime.engine, task, bg);
      if (scheduled.kind === "invalid") { privateAuthority.revokeTask(task); throw new Error("Unknown scheduled model owner"); }
      if (scheduled.kind === "until") {
        if (!untilOwner) { privateAuthority.revokeTask(task); throw new Error("Restricted until model use denied"); }
        untilOwner.authority().denyModelUse(task);
      }
      // This is a retained original policy proof, not a task-kind or chat-ID shortcut.
      if (await hostOperations.privateAttendance(task)) return;
      if (children) await children.assertModelUse(task, selection); else await roots.assertModelUse(task);
    } }); cleanup.push(() => privateAuthority.close());
    const hostOperations = createNativeHostOperations(restricted ? {} : { verifiedToolIngress: NATIVE_HOST_INGRESS_ACCEPTED,
      authority: { privateAuthority, roots: () => roots, plugins: () => plugins } });
    const callers = createNativePluginCallers({ runtime: () => runtime, roots: () => roots, privateAuthority, hostOperations, plugins: () => plugins });
    // Promi-owned skills and the shared task template are refreshed from the bundled copies on every start.
    ensureStartOfChatSkill(paths); ensureBackgroundProcessesSkill(paths); ensureCliPartnersSkill(paths); ensureTaskWorkspace(paths);
    const developmentSkill = ensureDevelopmentProjectSkill(paths);
    const designSkill = ensureDesignSkill(paths);
    // Skills and MCP servers plugins bring at runtime: copied under the profile, removed when they unload.
    const pluginResources = restricted ? undefined : bindNativePluginRuntimeResources({ paths, plugins: () => plugins,
      onSkillsChanged: () => { void skills.refresh().catch(() => {}); },
      // Connections start on the first Reload; plugins loading at startup don't start them early.
      // When inside a full reloadResources, afterResourcePublication handles the single connections reload.
      onMcpServersChanged: () => { if (connections && httpReady && connectionsStarted && !reloadingResources) startBackgroundPublication(() => connections!.reload(), () => {}, () => {}); },
      onDiagnostic: message => appState?.addDiagnostic({ level: "warning", source: "plugin", message }) });
    if (pluginResources) cleanup.push(() => pluginResources.close());
    const skills = new NativeSkillCatalog(paths.skillsDir, { sharedSkillsDir: paths.sharedSkillsDir, sharedSkillsBoundary: paths.sharedAgentsDir,
      ownedSkills: [paths.startOfChatSkillFile, paths.backgroundProcessesSkillFile, paths.cliPartnersSkillFile, paths.taskWorkspaceSkillFile, ...(developmentSkill ? [developmentSkill] : [])]
        .map(filePath => ({ filePath, core: true }))
        .concat(designSkill ? [{ filePath: designSkill, core: false }] : []),
      agentPluginSkillPaths: () => plugins?.agentPluginSkillPaths() ?? [] }); cleanup.push(() => skills.close());
    const templates = new NativePromptTemplateCatalog({ profileRoots: [{ path: paths.promptsDir }],
      sharedRoots: [{ path: paths.sharedPromptsDir, boundary: paths.sharedAgentsDir }], bundledRoots: [{ path: bundledPromptTemplatesRoot() }] }); cleanup.push(() => templates.close());
    const automationOwner = createNativePlatformAutomations(paths.databaseFile, lifecycle, restricted ? "passive" : "active");
    const automations = automationOwner.manager;
    stopSchedulers = automationOwner.stop;
    cleanup.push(automationOwner.close);
    const childAuthority = restricted ? {} : { children: () => {
      if (!children) throw new Error("Native children not bound");
      return children;
    } };
    const resourceSelection = (reservedCommands: ReadonlySet<string>) => ({
      allowedSkillFiles: new Set(skills.readableFilePaths()),
      allowedTemplateFiles: new Set(templates.snapshot().filter(t => t.enabled).map(t => t.filePath)),
      reservedCommands,
    });
    const judgePolicy = modelSettings.judgePolicy;
    const userMessages = async (id: string) => {
      const trajectory = await service.getSessionTrajectory(id);
      return trajectory.items.filter(i => i.role === "user").map(i => i.content.filter(c => c.type === "text").map(c => c.text).join("\n"));
    };
    const cwd = (id: string) => { const row = store.get(id); if (!row) throw new Error("Unknown filesystem principal"); return row.cwd ?? paths.workspaceDir; };
    const filesystem = durableFilesystem({ runtime: () => runtime, paths, cwd, config, supervisor, hosts: () => hostOperations, until: () => untilOwner,
      pluginDocumentation: id => plugins.documentationRoot(id),
      resource: (_chatId, url) => resolveResourceUrl(url, { skills: () => skills.promptSkills(), templates: () => templates.snapshot(),
        selection: () => resourceSelection(new Set()) }),
      ...childAuthority,
      policy: id => trustedDirectories.policy(id, () => store.get(id)?.trustedDirectories ?? [], cwd(id)) });
    judges = new NativePermissionJudgeOwner({ runtime: () => runtime, roots: () => roots, privateAuthority, recoverUnusedApprovals: true,
      coreExecutionCwd: cwd, coreRecoverySource: new NativeCoreRecoverySource(filesystem.extension),
      policy: judgePolicy });
    const prompts = createNativePrompts({ read: async (input, ctx) => {
      await plugins.preparePluginTurn(input, ctx);
      const identity = await runtime.publicIdentity(input.conversationId);
      if (!identity || identity.child) throw new Error("No root prompt authority");
      const row = store.get(identity.publicId); if (!row || row.sessionFile) throw new Error("No native product identity");
      const policy = trustedDirectories.policy(row.id, () => store.get(row.id)?.trustedDirectories ?? [], cwd(row.id)), writes = new Set(policy.writeRoots());
      const membership = store.projectForChat(row.id);
      const project = membership ? { projectId: membership.project.id, projectName: membership.project.name, directory: membership.project.directory,
        coordinatorChatId: membership.project.coordinatorChatId, role: membership.role,
        ...(membership.thread ? { threadName: membership.thread.name, threadDirectory: row.cwd ?? paths.workspaceDir } : {}) } : undefined;
      const parent = row.parentChatId && row.parentRelation ? { chatId: row.id, parentChatId: row.parentChatId, relation: row.parentRelation } : undefined;
      // Prompt bytes must not depend on the order a policy happened to list its roots.
      const roots = [...new Set(policy.readRoots())].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
        .map(path => ({ path, access: writes.has(path) ? "read-write" as const : "read" as const }));
      return { principal: { kind: "chat", chatId: row.id, main: row.kind === "profile", temporary: !!row.temporary, automation: automations.isRunChat(row.id),
        ...(project ? { project } : {}), ...(parent ? { parent } : {}) },
        environment: electronCallback ? "electron" : "web", skills: skills.promptSkills(), resources: [], userInformation: service.getUserInfo().content,
        reviewDatabaseFile: paths.reviewsDatabaseFile,
        sandbox: config.snapshot().value.sandbox.enabled ? "protected" : "unprotected",
        roots, authenticationEntry: "Settings → Models" };
    } }, { unavailableTool: name => name === "desktop" && !electronCallback
      ? "Desktop actions (notifications, Finder, opening files and links, the clipboard) only work in the Promi desktop app, and this Promi is running without it, in a browser or on another machine. Tell the user, and offer what you can do here instead."
      : name === "url_context" ? "url_context isn't available in this chat: it needs the Web search plugin turned on and a Google Gemini or Ollama Cloud chat model. Use web_search with urls instead, or fetch the page with bash." : undefined,
      toolGroup: name => toolGroup(name,
        tool => runtime?.pluginBindings().registry.snapshot().tools().find(entry => entry.tool.name === tool)?.extension.name,
        id => service?.pluginStates().find(plugin => plugin.id === id)?.name) });
    cleanup.push(() => prompts.close());
    const notifications = createNativeNotifications({ authorize: id => service.notificationDestination(id), authorizeCommit: (tx, id) => service.assertNativeReady(tx, id) });
    const interactionProofs = new Map<TaskId, Awaited<ReturnType<NativeRootCallAuthority["proveRoot"]>>>();
    let ordinaryPolicy!: ReturnType<typeof durableSecurity>;
    const createPolicy = () => durableSecurity({ runtime: () => runtime, store: policies, judges, cwd, hosts: () => hostOperations,
      ...(untilOwner ? { until: untilOwner.authority() } : {}),
      ...childAuthority,
      interactive: id => !!store.get(id) && !automations.isRunChat(id), userMessages,
      attendance: async (input, ctx) => {
        try {
          const proof = await roots.proveRoot(input.taskId, input.conversationId, input.models, ctx);
          if (!restricted) await callers.observeRootPolicy(input.conversationId, ctx, input.taskId, input.models, input.call);
          interactionProofs.set(input.taskId, proof);
          privateAuthority.assertTask(input.taskId, input.models).addEventListener("abort", () => interactionProofs.delete(input.taskId), { once: true });
          return proof.principal.interactive ? "interactive" : "unattended";
        } catch { return "invalid"; }
      } });
    const sourceOwners = { store, policies, config, trustedDirectories, databaseFile: paths.databaseFile };
    if (!restricted) {
      const readSources = createNativeUntilReadSources({ filesystem: filesystem.extension });
      untilOwner = createNativePlatformUntil({ paths, sourceOwners, privateAuthority, readSources, supervisor, assertAdmission: () => lifecycle.assertAdmission() });
      cleanup.push(() => untilOwner?.close()); }
    const platformSchedules = restricted ? undefined : createNativePlatformSchedules({ sourceOwners,
      row: id => store.get(id), assertAdmission: () => lifecycle.assertAdmission(), assertRetained: () => lifecycle.assertRetained(),
      assertModel: (tx, selected, id) => service.assertNativeScheduleModel(tx, selected, id) }, untilOwner?.admission);
    const schedules = platformSchedules?.schedules ?? createSchedules({ product: { capture: (tx, id) => service.scheduleProduct().capture(tx, id),
      resolve: (tx, binding, task, purpose) => service.scheduleProduct().resolve(tx, binding, task, purpose), assertAdmission: disabled } });
    const updateDrain = createUpdateDrain();
    const compactionModel = createNativeCompactionModel({ settings: () => config.compactionModel(), allowed: (provider, id) => modelSettings.isAllowed(provider, id),
      warn: message => appState?.addDiagnostic({ level: "warning", source: "compaction", message }) });
    const opened = await openPromiRuntime({ databaseFile: paths.nativeConversationsFile, lockDirectory: paths.nativeRuntimeLockDir }, {
      models: models.models, beginModelOperation: input => privateAuthority.beginModelOperation(input),
      extensions: [...prompts.extensions, filesystem.extension, createNativeProductEvents(), updateDrain.extension, compactionModel, judges.extension, notifications.extension, hostOperations.extension, schedules.extension, ...(untilOwner ? [untilOwner.machine.extension, untilOwner.adapters] : [])],
      settings: () => (runtime ? { extensions: rootExtensions() } : {}),
      env: filesystem.env, policy: async (...args) => {
        // ADDITIONAL source denial in initial, post-approval and final policy phases.
        if (plugins?.ownsNativeTool(args[0].name)) { const source = await plugins.toolAuthority(args[0], args[4], args[2], args[1]); if (!source.allowed) return { kind: "deny", revision: source.revision }; }
        return ordinaryPolicy(...args);
      },
    });
    runtime = opened.runtime; stopRuntime = () => opened.close();
    if (!restricted) await restoreNativeMemoryRestartDefinition(runtime);
    // Terminal shutdown is intentionally NOT a live publication. A future deferred task is
    // allowed to remain persisted. Close native first, await its real closed promise, then
    // retire plugin registrations/resources WITHOUT idle inspection or a rebind.
    cleanup.push(async () => {
      connections?.retireForShutdown();
      await opened.close();
      await connections?.disposeAfterRuntime();
      if (plugins) await plugins.disposeAfterRuntime(runtime.engine);
      children?.close(); await temporary?.close(); voice?.close();
      privateCredentials?.close();
    });
    runtime.bindLifecycle(schedules);
    untilOwner?.bind(runtime, schedules);
    ordinaryPolicy = createPolicy();
    const supported = new Set([...baseProducts, ...(!restricted ? NATIVE_PLATFORM_PRODUCT_TOOLS : [])]);
    const enabled = (name: string, principal: ProductPrincipal) => supported.has(name) &&
      (!NATIVE_PLATFORM_PRODUCT_TOOLS.includes(name) || (!restricted && nativePlatformProductEnabled(name, principal)));
    roots = new NativeRootCallAuthority({ runtime, privateAuthority, store, config, policies, trustedDirectories, automations, enabled });
    if (!restricted) nativeCommands = createNativeApplicationCommands({ plugins: () => plugins, service: () => service, store, interactions });
    const resources = createNativePluginResources({ catalogues: { skills, templates }, commands: id => {
      const owned = service.nativeHostCommands(id);
      return [...owned, ...(nativeCommands?.commands() ?? [])];
    }, selection: id => service.nativeResourceSelection(id) });
    const rootExtensions = () => runtime.pluginBindings().registry.snapshot().installed().filter(e =>
      !e.name.startsWith("promi.child-") && !e.name.startsWith("promi.mcp-app.") &&
      !plugins?.isDormantRegistration(e));
    const rootExcludedTools = (selected: AgentChange["model"]) => {
      const extensions = rootExtensions();
      const allTools = extensions.flatMap(e => [...(e.tools ?? [])]);
      const model = selected ? models.models.getModel(selected.provider, selected.modelId) : undefined;
      const filters = plugins.toolModelFilters();
      const hidden = new Set(plugins.hostToolNames());
      const allowedNames = new Set(modelAvailableTools(allTools, model, filters).map(t => t.name));
      const removedTools = allTools.filter(tool => hidden.has(tool.name) || !allowedNames.has(tool.name));
      return { allTools, hidden, allowedNames, removedTools };
    };
    const rootChange = (selected: AgentChange["model"]): AgentChange => {
      const { allTools, hidden, allowedNames, removedTools } = rootExcludedTools(selected);
      const direct = new Set(plugins.toolExposure().direct);
      const modelTools = allTools.filter(tool => !hidden.has(tool.name) && allowedNames.has(tool.name) && (direct.has(tool.name) || ALWAYS_VISIBLE_MODEL_TOOLS.has(tool.name)));
      // Leave AgentDoc.extensions unset so root chats resolve live extensions from
      // settings.extensions without rewriting every conversation on plugin/MCP changes.
      return { extensions: null, tools: removedTools.length ? { remove: removedTools } : null, modelTools };
    };
    // Rebinding preserves learned modelTools. Derive the exclusion filter just once
    // per model within this publication, never across registry or authority changes.
    const rebindSelection = () => {
      const extensions = rootExtensions(), filters = plugins.toolModelFilters();
      const allTools = extensions.flatMap(extension => [...(extension.tools ?? [])]);
      const hidden = new Set(plugins.hostToolNames());
      const changes = new Map<string, AgentChange>();
      return (selected: AgentChange["model"]): AgentChange => {
        const key = selected ? JSON.stringify([selected.provider, selected.modelId]) : "";
        const cached = changes.get(key);
        if (cached) return cached;
        const model = selected ? models.models.getModel(selected.provider, selected.modelId) : undefined;
        const allowedNames = new Set(modelAvailableTools(allTools, model, filters).map(t => t.name));
        const removedTools = allTools.filter(tool => hidden.has(tool.name) || !allowedNames.has(tool.name));
        const change: AgentChange = { extensions: null, tools: removedTools.length ? { remove: removedTools } : null };
        changes.set(key, change);
        return change;
      };
    };
    const refreshBindings = async (quiescence?: NativePublicationQuiescence) => {
      if (quiescence) assertNativePublicationQuiescence(quiescence, runtime);
      const guard = runtime.pluginBindings().registry.snapshot().extension("promi.permissions");
      if (!guard) throw new Error("Mandatory native permissions guard missing");
      if (!judgeBound) { runtime.bindLifecycle(judges); judgeBound = true; } else await judges.refreshDrainedBinding(runtime.engine, guard, quiescence);
      if (quiescence) assertNativePublicationQuiescence(quiescence, runtime);
      runtime.bindLifecycle(schedules);
      if (untilOwner) runtime.bindLifecycle(untilOwner.machine);
    };
    const publication = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime,
      ...(platformSchedules ? { quiescence: () => ({ schedules, maintenance: platformSchedules.maintenance, notifications,
        ...(untilOwner ? { until: untilOwner.authority() } : {}), judges }) } : {}),
      describeBlocker: blocker => {
        if (blocker.conversationId === undefined || !service) return undefined;
        const publicId = service.publicIdForConversation(blocker.conversationId);
        if (!publicId) return undefined;
        const run = automations.runChatProvenance(publicId);
        if (run) return `an automation run ("${run.automation.name}")`;
        const row = store.get(publicId);
        return row ? `chat "${row.title}"` : undefined;
      },
      refreshResources: proof => refreshNativePluginResources(plugins, skills, templates, proof, runtime),
      rebind: async quiescence => {
        const check = () => { if (quiescence) assertNativePublicationQuiescence(quiescence, runtime); };
        check();
        await refreshBindings(quiescence); check();
        if (service) await service.rebindNativePluginResources(quiescence);
        check(); failedResourcePublication = false;
      } });
    let failedResourcePublication = false;
    const publicationCalls = new AsyncLocalStorage<{ live: boolean }>();
    const withIdleRebind = (publish: (proof?: NativePublicationQuiescence) => Promise<void>, publicationOptions?: PluginPublicationOptions): Promise<void> => {
      if (publicationCalls.getStore()?.live) return publication(publish);
      let entered = false;
      return publication(async quiescence => {
        // Classification of an actually failed owned publication, NOT an idle/drain proof.
        // Recovery still checks the real graph and enters the SAME maintained barrier.
        entered = true; const lease = { live: true };
        try { await publicationCalls.run(lease, async () => {
          if (quiescence) assertNativePublicationQuiescence(quiescence, runtime);
          await publish(quiescence);
          if (quiescence) assertNativePublicationQuiescence(quiescence, runtime);
        }); } finally { lease.live = false; }
      }, publicationOptions).catch(error => {
        if (entered) {
          failedResourcePublication = true;
          // Plugin errors can contain URLs or credentials. Keep public diagnostics and logs bounded.
          appState?.addDiagnostic({ level: "error", source: "resources", message: "Promi couldn’t finish applying a plugin change. Use Reload resources in Settings to retry." });
          console.error("[promi] plugin publication failed; safe recovery is required");
        }
        throw error;
      });
    };
    const modelAuthority = restricted ? undefined : createPluginModelAuthority({ plugins: () => plugins, privateAuthority, modelSettings });
    if (modelAuthority) cleanup.push(() => modelAuthority.dispose());
    function captureActionChat(chatId: string) {
      const row = store.get(chatId);
      if (!row || automations.isRunChat(chatId)) throw new Error("Action cards require an interactive chat");
      const identity = rowIdentity(row), epoch = store.productRoleEpoch(chatId);
      return () => {
        lifecycle.assertAdmission();
        const current = store.get(chatId);
        if (!current || rowIdentity(current) !== identity || store.productRoleEpoch(chatId) !== epoch) throw new Error("Original action chat changed");
      };
    }
    async function reportAction(chatId: string, id: string, title: string, message: string) {
      const row = store.get(chatId);
      if (row) await service.hostNote(chatId, title, message, { id, identity: rowIdentity(row) });
    }
    let credentialFetch: ReturnType<typeof createPluginCredentialFetch> | undefined;
    const services: Record<string, NativePluginService> = { ...nativePluginServices({ plugins: () => plugins, artifactsDir: paths.artifactsDir, callers, interactions, captureActionChat, reportAction,
      linkSurface: binding => {
        lifecycle.assertAdmission();
        const linked = store.linkSurface(binding);
        appState?.refresh("chats");
        return linked.id;
      },
    }), ...modelAuthority?.services,
      "promi.computers.v1": computerService({ callers, runtime, cache: paths.cacheDir, broker: () => service.agentComputerBroker(),
        present: (id, p) => appState?.presentItem(id, { kind: "computer", config: { plugin: p.plugin, provider: p.id } }) }),
      "todo-board.metadata": todoBoardMetadataService({ paths, source: () => plugins.source("todo-board"), resolveCaller: callers.resolve }) };
    plugins = restricted ? new NativePluginManager(paths, config, { mode: "disabled", ...runtime.pluginBindings(), withIdleRebind: async () => disabled(), privateAuthority })
      : composeNativePlugins({ paths, config, runtime, manager: { withIdleRebind, privateAuthority, services,
        withSettingsAdmission: async work => {
          const lease = lifecycle.enter("plugin settings");
          try { return await lease.run(work); } finally { lease.release(); }
        },
        credentialFetch: (inv, input, init, ctx) => { if (!credentialFetch) throw new Error("Keyed requests are unavailable"); return credentialFetch(inv, input, init, ctx); },
        extraSkillPaths: () => pluginResources?.skillPaths() ?? [],
        builtIns: nativeApplicationCatalogue(), hostTaskKinds: [hostOperations.kind], hostActionIngressReady: hostOperations.toolIngressReady,
        protectedToolNames: ["desktop", "temporary_tools", "app", "find", "grep", ...NATIVE_PRODUCT_TOOL_NAMES, SUBAGENTS_TOOL,
          ...rootExtensions().flatMap(extension => extension.tools?.map(tool => tool.name) ?? [])], consent: createNativeApplicationCodeConsent({ approvals: new PluginCodeApprovals(join(paths.root, "plugin-code-approvals.json")), ready: () => httpReady, signal: shutdown.signal }),
        onDiagnostic: message => appState?.addDiagnostic({ level: "warning", source: "plugin", message }) } });
    if (restricted) plugins.bindHarness(runtime.engine);
    if (!restricted) {
      const credentials = privateCredentials = new NativePluginPrivateCredentials({ plugins, vault });
      credentials.bindTaskSignal(inv => { inv.assertCurrent(); return privateAuthority.assertTask(inv.taskId); });
      const credentialServices = createPluginCredentialServices({ credentials });
      credentialFetch = createPluginCredentialFetch({ plugins: () => plugins, authority: privateAuthority, credentials });
      voice = createNativeVoice({ config, slots, vault, paths, ...(options.speechPhysical ? { speechPhysical: options.speechPhysical } : {}),
        onDiagnostic: message => appState?.addDiagnostic({ level: "warning", source: "voice", message }) });
      void voice.migrateKey();
      for (const [name, run] of Object.entries(credentialServices)) services[name] = async (inv, request, ctx) => {
        const result = await run(inv, request, ctx);
        await privateAuthority.assertSafe(inv.taskId, result); inv.assertCurrent(); return result;
      };
      const pluginProviders = bindNativePluginProviders({ plugins: () => plugins, settings: modelSettings, resolver,
        onDiagnostic: message => appState?.addDiagnostic({ level: "warning", source: "plugin", message }) });
      pluginProviders.sync(); cleanup.push(() => pluginProviders.close());
      pluginResources?.attach(plugins);
      const knownSources = new Map<string, NonNullable<ReturnType<NativePluginManager["source"]>>>();
      plugins.subscribe(() => { for (const [id, old] of knownSources) if (plugins.activeSource(id) !== old) { credentials.forgetSource(old); knownSources.delete(id); }
        for (const state of plugins.snapshot()) { const source = plugins.activeSource(state.id); if (source) knownSources.set(state.id, source); } });
      temporary = new TemporaryToolsRegistry(paths.temporaryToolsDir);
      const temporaryTools = createNativeTemporaryTools({ runtime: () => runtime, roots: () => roots, privateAuthority, registry: temporary,
        interactions, sandboxEnabled: () => config.snapshot().value.sandbox.enabled, cwd });
      runtime.install(temporaryTools.extension);
      children = installNativeSubagents({ runtime, roots, privateAuthority, store, policies, config, trustedDirectories, cwd, temporaryTools: temporary,
        modelAllowed: (provider, id) => modelSettings.isAllowed(provider, id), assertAdmission: () => lifecycle.assertAdmission() });
    }
    const scheduleView = await NativeScheduleView.open(runtime.engine, schedules, id => store.get(id), () => appState?.addDiagnostic({ level: "error", source: "schedule", message: "Scheduled work could not be read; inspect the conversation before retrying." }), id => store.projectForChat(id)?.project.archived === true);
    appState = new AppStateService(paths, store, interactions, operations, trustedDirectories, config, scheduleView, plugins, modelSettings, skills, automations, policies,
      restricted ? undefined : () => connections?.settings() ?? []); cleanup.push(() => appState?.close());
    const Service = restricted ? PluginlessNativeService : NativeApplicationService;
    const designReviews = new DesignComments(paths.stateDir);
    service = new Service({ paths, designReviews, store, lifecycle, interactions, trustedDirectories, config, plugins, modelSettings, skills, toolPolicies: policies, vault,
      defaultUserInfo: "", appState, automations, native: runtime, notifications, hostOperations, scheduleView, activity: appState, models: models.models,
      ...(temporary ? { temporaryTools: temporary } : {}),
      ...(voice ? { voice } : {}),
      defaults: { cwd: paths.workspaceDir },
      timeAwarenessEnabled: () => !restricted && !!runtime.pluginBindings().registry.snapshot().extension("plugin.time-awareness"),
      mainChatGreeting: !restricted, historySnapshotsDirectory: paths.nativeHistorySnapshotsDir,
      ...(!restricted ? { pluginCallers: callers, pluginResources: resources, pluginCommands: nativeCommands, pluginAgentChange: rootChange, rebindSelection, nativeReset: true, canRecoverResources: () => failedResourcePublication,
        reconcileCallableTools: (tx, id, model) => {
          const { allTools, hidden, allowedNames } = rootExcludedTools(model);
          return applyModelLimitedToolSelection(tx, id, { tools: allTools.filter(t => !hidden.has(t.name) && allowedNames.has(t.name)) }, plugins.toolModelFilters().keys());
        },
        withResourcePublication: async operation => {
          let result: number | undefined;
          await withIdleRebind(async proof => { result = await operation(proof); });
          if (result === undefined) throw new Error("Resource publication did not complete"); return result;
        },
        resourceSelection: (id: string) => { if (!store.get(id)) throw new Error("Unknown native root resource principal");
          return resourceSelection(new Set(service.nativeHostCommands(id).map(c => c.name))); } } : {}),
      reloadResources: async () => {
        const refreshSettings = async () => {
          config.reload(); modelStorage.checkExternalChanges(); await modelSettings.refreshMetadata();
        };
        if (restricted) { await refreshSettings(); await skills.refresh(); return; }
        // Drain admitted I/O under its original source. Ordinary Reload is not cancellation.
        reloadingResources = true;
        try {
          await withIdleRebind(async () => { await refreshSettings(); await plugins.reloadPlugins(!failedResourcePublication); });
        } finally { reloadingResources = false; }
        pluginsLoaded = true;
      },
      afterResourcePublication: async () => {
        if (restricted) return;
        // The outer resource lease has now been released. Connection admission
        // cannot run inside its own drain, nor confuse that pause with a supervisor's.
        if (lifecycle.accepting) { connectionsStarted = true; await connections?.reload(); }
        else appState?.addDiagnostic({ level: "info", source: "resources", message: "Resources were refreshed; work and connection startup remain paused by another maintenance owner." });
      },
    }, models.models, restricted ? undefined : () => connections);
    cleanup.push(() => service.close());
    let warnedAt = 0;
    if (!restricted) subscriptions = new Subscriptions(paths.databaseFile, { service, store, plugins, vault, lifecycle,
      changed: () => appState?.invalidateActivity(),
      accepting: () => lifecycle.accepting && pluginsLoaded && !shuttingDown,
      diagnostic() {
        if (Date.now() < warnedAt + 60000) return;
        warnedAt = Date.now();
        appState?.addDiagnostic({ level: "warning", source: "subscriptions", message: "A subscription could not run. Check its status and plugin access." });
      },
    });
    const products = new NativeProductBindings({ service, store, subscriptions, interactions,
      hasTemporaryServer: id => temporary?.list(id).some(s => s.status !== "stopped" && s.status !== "exited") ?? false,
      config, modelSettings, automations, appState, home: paths.home, ownership: roots,
      privateAuthority, enabled, supportedTools: [...supported], classifierAllowed: (_principal, provider) => modelSettings.isProviderAllowedForNonChat(provider), subagents: () => children,
      abortBash: () => supervisor.abortAll() });
    const productExtension = products.extension(); runtime.install({ ...productExtension, tools: productExtension.tools?.map(tool => ALWAYS_VISIBLE_MODEL_TOOLS.has(tool.name) ? tool : { ...tool, deferred: true }) });
    if (!restricted) {
      // No synthetic IDs/Models or child-to-parent alias. Bind the actual ToolTask's
      // retained root principal, SQL role tombstones and exact installed host registration.
      const authorizeDesktop = async (extension: Extension,
        api: ToolExecutionApi, ctx: Parameters<ToolExecutionApi["agent"]>[0]) => {
        lifecycle.assertAdmission();
        const pin = await roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
        privateAuthority.assertTask(api.taskId, api.models);
        const registration = runtime.captureHostRegistration(extension.name, extension);
        const retained = privateAuthority.retainSource(api.taskId, extension.name, signal => new NativeHostActionFence(
          [signal, registration.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])], () => {
            // Do not recursively enter the same private owner's retained sources.
            // Actual task/Models are checked at authorization entry/exit; this
            // retained fence keeps original SQL-role, source, signal and registration.
            pin.assertCurrent(); registration.assertCurrent();
            const p = pin.principal;
            if (!p.interactive || p.automation || p.temporary)
              throw new Error("This feature requires its original authenticated owning chat");
          }));
        retained.assertCurrent(); privateAuthority.assertTask(api.taskId, api.models);
        return { publicId: pin.principal.chatId, signal: retained.signal, assertCurrent: retained.assertCurrent };
      };
      if (electronCallback) {
        const desktopFeature = createNativeElectron({ callback: electronCallback,
          authorize: (api, ctx) => authorizeDesktop(desktopFeature, api, ctx),
          resolvePath: (id, path) => {
            const policy = trustedDirectories.policy(id, () => store.get(id)?.trustedDirectories ?? [], cwd(id));
            return policy.resolveTrustedPath(resolvePath(cwd(id), policy.expandPath(path)), "read");
          },
          confirm: async (id, request, signal) => {
            const answer = await interactions.request({ kind: "confirm", sessionId: id, ...request }, signal);
            return answer.status === "submitted" && answer.kind === "confirm" && answer.confirmed;
          } });
        runtime.install(desktopFeature);
      }
      const supervisor = supervisorClient(options.supervisorControl);
      rebuildReports = createRebuildReports({ store, service, lifecycle, supervisor, shutdown: shutdown.signal });
      const lifecycleTools = createNativePlatformLifecycle({ interactions, supervisor, trackRebuild: rebuildReports.track,
        queueReload: chatId => service.queueReload(chatId),
        connections: {
          status: () => { if (!connections) throw new Error("Connections are unavailable"); return connections.status(); },
          queueReload: (chatId, server) => { (service as NativeApplicationService).queueConnectionReload(chatId, server); },
          offerSignIn: (server, chatId) => {
            if (!connections) throw new Error("Connections are unavailable");
            return connections.offerSignIn(server, chatId, captureActionChat(chatId), (id, title, message) => reportAction(chatId, id, title, message));
          },
        },
        authorize: async (api, ctx) => {
        lifecycle.assertAdmission(); const root = await roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
        const proof = privateAuthority.retainSource(api.taskId, "promi.platform.lifecycle", signal => {
          const registration = runtime.captureHostRegistration(lifecycleTools.name, lifecycleTools);
          return new NativeHostActionFence([signal, registration.signal], () => { root.assertCurrent(); registration.assertCurrent(); lifecycle.assertAdmission(); });
        });
        proof.assertCurrent(); return { publicId: root.principal.chatId, interactive: root.principal.interactive, automation: root.principal.automation, assertCurrent: proof.assertCurrent };
      } }); runtime.install(lifecycleTools);
      // Connections are core: their two chat tools are a core extension, not a plugin's.
      const connectionTools = createNativeConnectionTools({
        authorize: async (api, ctx) => {
          lifecycle.assertAdmission();
          if (!children) throw new Error("Connections are unavailable");
          const owner = await new NativeMcpCallAuthority({ runtime, authority: privateAuthority, roots, children, hostOperations }).prove(api, ctx);
          const proof = privateAuthority.retainSource(api.taskId, CONNECTION_TOOLS_EXTENSION, signal => {
            const registration = runtime.captureHostRegistration(connectionTools.name, connectionTools);
            return new NativeHostActionFence([signal, registration.signal], () => { owner.assertCurrent(); registration.assertCurrent(); lifecycle.assertAdmission(); });
          });
          proof.assertCurrent();
          return { chatId: owner.chatId, interactive: owner.interactive, ...(owner.fromMcpApp ? { fromMcpApp: true } : {}), assertCurrent: proof.assertCurrent };
        },
        status: () => { if (!connections) throw new Error("Connections are unavailable"); return connections.status(); },
        offerSignIn: (server, chatId) => {
          if (!connections) throw new Error("Connections are unavailable");
          return connections.offerSignIn(server, chatId, captureActionChat(chatId), (id, title, message) => reportAction(chatId, id, title, message));
        },
      });
      runtime.install(connectionTools);
    }
    // Passive initial inventory neither imports Node code nor mutates executing sources.
    // In particular it must NOT run a global-empty publication barrier over saved future
    // schedule anchors. All code is withheld until authenticated explicit approval/Reload.
    if (!restricted) {
      plugins.discoverForApproval();
      installNativePlatformWaits({ runtime, service, roots, privateAuthority, lifecycle, schedules, view: scheduleView, until: untilOwner?.admission,
        async approveUntil({ code, publicId, api, ctx, assertCurrent }) {
          const signal = AbortSignal.any([privateAuthority.assertTask(api.taskId, api.models), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
          const messages = await userMessages(publicId);
          assertCurrent();
          return approveUntilCheck({ code, publicId, cwd: cwd(publicId), settings: effectiveJudgeSettings(policies.snapshot().judge),
            judge: createNativeSecurityJudge(api.models, judgePolicy), userMessages: messages,
            interactions, signal, assertCurrent,
          });
        } });
    }
    // Bind once, against the FINAL startup guard. Subsequent live publications use the
    // all-drained refresh method on this SAME owner.
    await refreshBindings(); await service.initialize();
    // Mark interrupted automation runs failed and abort their durable tasks BEFORE runtime.resume()
    // so hidden runs from a previous process never resurrect and starve startup plugins/connections.
    automations.failInterruptedRuns();
    await service.abortInterruptedAutomationRuns();
    automationOwner.bind(service); cleanup.push(automationOwner.stop);
    const consent = new DurableConsentBridge({ runtime, interactions, diagnostic: message => appState?.addDiagnostic({ level: "warning", source: "permission", message }), authorizeInteraction: async taskId => {
      const task = await runtime.engine.getTask(taskId, bg); if (!task) return false;
      try {
        const host = await hostOperations.privateAttendance(taskId);
        if (host?.fromMcpApp) return host.interactive;
        const proof = interactionProofs.get(taskId); if (!proof) return false;
        privateAuthority.assertTask(taskId); proof.assertCurrent(); return proof.principal.conversationId === task.conversationId && proof.principal.interactive;
      } catch { return false; }
    } }); cleanup.push(() => consent.close());
    if (!restricted) {
      if (!children || !appState) throw new Error("Native normal owners are not bound");
      connections = createNativeApplicationConnections({ vault, activity: appState, paths, runtime, privateAuthority, roots, children, slots, interactions,
        hostOperations, service, store, trustedDirectories, withIdleRebind, ready: () => httpReady, changed: () => appState?.invalidateSettings(), pluginResources });
    }
    const token = randomBytes(32).toString("base64url"), server = createChatServer(service, { serverId: randomUUID(),
      // The chat only sees "Conversation request failed"; keep the real cause in the app's log.
      onError: error => { console.error("[promi] chat request failed:", error instanceof Error ? error.stack ?? error.message : String(error)); } }); cleanup.push(() => server.close());
    const drain = createNativeSupervisorDrain({ lifecycle, runtime, schedules, notifications, judges, until: untilOwner?.authority(), maintenance: platformSchedules?.maintenance });
    cleanup.push(drain.release);
    const listener = new PromiWebSocketListener({ token, appState, interactions, service, subscriptions, lifecycleDrain: async (paused, options) => {
      if (paused === false) updateDrain.clear();
      if (options?.notice) updateDrain.warn();
      if (options?.interrupt) {
        drain.assertPaused();
        await updateDrain.interrupt(runtime, options.interrupt, async (id, noticeId) => {
          const chat = store.get(id);
          if (!chat) return;
          await service.hostNote(id, "Interrupted by an update", "Review what finished before continuing. Promi did not automatically restart this reply.",
            { id: noticeId, identity: rowIdentity(chat) });
          service.markSessionUnread(id);
        });
      }
      return drain.state(paused);
    }, lifecycleKey: options.lifecycleKey,
      uploads: {
        assertChat(id) {
          const chat = store.get(id);
          if (!httpReady || !chat || chat.archived) throw new Error("Chat is unavailable");
          lifecycle.assertAdmission();
        },
        save(id, name, bytes) {
          const row = store.get(id);
          if (!row) throw new Error("Chat is unavailable");
          return uploads.save(rowIdentity(row), name, bytes, config.snapshot().value.timezone);
        },
      },
    });
    stopIngress = async () => {
      httpReady = false; nativeCommands?.close();
      connections?.retireForShutdown();
      await listener.close();
    };
    cleanup.push(() => listener.close());
    await listener.start(link => server.accept(link)); httpReady = true; appState.start();
    let automationStarted = false, deletionsCompleted = false, automationsAborted = false;
    const resume = () => {
      if (!pluginStartupSettled || shuttingDown || !lifecycle.accepting) return;
      runtime.resume();
      if (!automationsAborted) { automationsAborted = true; void service.completeInterruptedAutomationRuns(); }
      if (!automationStarted && (pluginsLoaded || restricted)) { automationOwner.start(); subscriptions?.start(); automationStarted = true; }
      rebuildReports?.resume();
      if (!deletionsCompleted) { deletionsCompleted = true; void service.completeInterruptedDeletions(); }
    };
    const settleStartup = () => { if (!pluginStartupSettled) { pluginStartupSettled = true; } resume(); };
    cleanup.push(lifecycle.subscribe(resume)); resume();
    // Load plugin code once the app is listening: built-ins, provider plugins and code the
    // person already approved start without a Reload; anything else stays off until turned on.
    // Then connect the servers the person turned on. Nothing here prompts.
    // A supervised start begins paused (PROMI_LIFECYCLE_START_PAUSED); connect once it resumes.
    const connectionsFailed = () => appState?.addDiagnostic({ level: "warning", source: "plugin", message: "Plugins or connections couldn't start; use Reload to try again." });
    const startupFailed = (error: unknown) => {
      if (!pluginsLoaded) {
        plugins.failStartup(error instanceof PluginIdleWindowTimeout
          ? "Plugins couldn’t start while chats were busy; use Reload to try again."
          : "Plugins couldn’t start; use Reload to try again.");
      }
      connectionsFailed();
    };
    const startConnections = async () => {
      if (!pluginsLoaded || connectionsStarted || shuttingDown || !lifecycle.accepting || !connections) return;
      connectionsStarted = true;
      try { await connections.reload(); }
      catch (error) { connectionsStarted = false; throw error; }
    };
    /** Work left from the previous run keeps chats busy; poll passively without holding
     * the publication queue so Settings toggles and manual Reload run immediately. */
    const loadPluginsWhenQuiet = async () => {
      const giveUp = performance.now() + STARTUP_PLUGIN_PATIENCE_MS;
      for (let attempt = 1; ; attempt++) {
        if (pluginsLoaded || shuttingDown) return;
        try {
          await withIdleRebind(async () => {
            if (pluginsLoaded || shuttingDown) return;
            await plugins.reloadPlugins();
          }, { onlyIfIdle: true });
          return;
        } catch (error) {
          if (!(error instanceof PluginIdleWindowTimeout || error instanceof PluginPublicationDeferred) || shuttingDown || performance.now() >= giveUp) {
            throw error instanceof PluginPublicationDeferred
              ? new PluginIdleWindowTimeout("Plugins couldn’t start while chats were busy; use Reload to try again.")
              : error;
          }
          await new Promise<void>(resolve => setTimeout(resolve, Math.min(500, attempt * 50)));
        }
      }
    };
    if (!restricted) {
      cleanup.push(lifecycle.subscribe(() => { if (pluginsLoaded && !connectionsStarted && lifecycle.accepting) startBackgroundPublication(startConnections, () => {}, connectionsFailed); }));
      startBackgroundPublication(async () => {
        try { await withIdleRebind(async () => { await plugins.reloadPlugins(); }, { onlyIfIdle: true }); }
        catch (error) {
          if (!(error instanceof PluginPublicationDeferred)) throw error;
          // Unfinished work must run before it can drain, so start scheduling first.
          settleStartup();
          await loadPluginsWhenQuiet();
        }
        pluginsLoaded = true; settleStartup(); await startConnections();
      }, () => {}, error => { settleStartup(); startupFailed(error); });
    }
    // No approval prompts at startup. Connections the person turned on start after plugins load.
    if (policies.decisionChecksMigrationConflict) appState.addDiagnostic({
      level: "warning", source: "security", message: "Safety checks kept their existing ID because another policy already uses the new ID.",
    });
    appState.addDiagnostic({ level: "info", source: "capabilities", message: restricted ? "Restricted native fixture: plugins and background product features are unavailable." : `Native application composition ${NORMAL_NATIVE_CAPABILITIES.version}. Plugins and connections start once turned on in Settings. Local dictation is not implemented.` });
    const connection = { serverId: server.serverId, httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address, token };
    let closing: Promise<void> | undefined;
    return { connection, service, modelSettings, policies, runtime, close: () => closing ??= closeAll() };
  } catch (error) { await closeAll().catch(() => undefined); throw error; }
}
