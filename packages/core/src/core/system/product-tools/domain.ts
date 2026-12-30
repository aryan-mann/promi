import type { RuntimeAppAccess } from "../../apps/access.js";
import { inspectPromiUi, prepareRuntimeApp, type RuntimeAppHost } from "../../apps/prepare.js";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { AppPaths } from "@promi/config";
import * as P from "@promi/protocol";
import { assertOutsideNativeTask } from "@promi/runtime";
import { z } from "zod";
import type { JsonObject, NestedToolExecutionResult } from "@promi/runtime/native";
import type { NativePluginChannel } from "@promi/runtime/plugins";
import { AppError } from "../../transport/errors.js";
import { SessionStore, type StoredSession } from "../../chats/session-store.js";
import { LifecycleGate } from "../../lifecycle/gate.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import type { TrustedDirectories } from "../../filesystem/trusted-directories.js";
import type { ProductConfigStore } from "../../config/store.js";
import type { NativeModelSettings } from "../../models/settings.js";
import type { NativePluginManager } from "../plugins/manager.js";
import type { NativeSkillCatalog } from "../../prompts/skills.js";
import type { ToolPolicyStore } from "../../security/tool-policies.js";
import type { CredentialVault } from "../../vault/store.js";
import type { PrivateSlotScope } from "../../vault/private-slots.js";
import { VaultRequests } from "../../vault/requests.js";
import { PluginPageAccess } from "../plugins/pages/access.js";
import { pluginFailure, pluginStage, tracePluginOperation } from "../plugins/operation-diagnostics.js";
import { PluginLifecycle } from "../plugins/lifecycle.js";
import { scaffoldNativePlugin, type NativeScaffoldInput } from "../plugins/scaffold.js";
import { decideToolCall } from "../../security/security.js";
import { resolvePolicies } from "../../security/tool-policies.js";
import { ComposerSendAccess } from "../contributions/composer-send-access.js";
import { actionResultText, checkComposerActionAccess, clearComposerActionFiles } from "../contributions/composer-actions.js";
import { runNativeComposerWorkflow } from "../contributions/composer-workflow.js";
import { runSpeechOutput } from "../contributions/speech-output.js";
import { nativeHostResult } from "./host-operations.js";
import { ComputerBroker } from "../contributions/computers.js";
import { deleteCanvasEntry, listCanvasFiles, readCanvasFile, renameCanvasEntry, resolveCanvasEntry, patchCanvasFile, writeCanvasFile } from "../../../features/canvas/files.js";
import { resolveLocalImage } from "../../filesystem/local-images.js";
import { canonicalReviewDirectory, readReviewComparison, readReviewFileDiff } from "../../../features/review/diff.js";
import { findGithubPullRequestForReview } from "../../../features/review/github-pull-request.js";
import { ReviewStore } from "../../../features/review/store.js";
import { exportReviewComments } from "../../../features/review/export.js";
import { formatReviewSetMessage } from "../../../features/review/set.js";
import { projectFile, saveProjectInstructions } from "../../chats/project-files.js";
import { userInfoRevision } from "../../prompts/user-info-file.js";

/** Core Voice as product tools use it; bootstrap composes it from `features/voice-mode`. */
export interface CoreVoice {
  composerAction(): Promise<(Omit<P.ComposerAction, "sendAllowed"> & { tool: string }) | undefined>;
  offersDictation(actionId?: string): boolean;
  voxNexusProgress(): number | null;
  importVoxNexus(data: Buffer | P.VoxNexusDownload, signal: AbortSignal): Promise<void>;
  transcribe(params: unknown, signal: AbortSignal): Promise<string>;
  speechOutputs(includeSetupOffers?: boolean): P.SpeechOutput[];
  speak(text: string, signal: AbortSignal): Promise<{ audio?: { mimeType: "audio/wav"; data: string } }>;
}

export interface NativeProductOptions {
  paths: AppPaths; store: SessionStore; lifecycle: LifecycleGate; interactions: InteractionBroker;
  trustedDirectories: TrustedDirectories; config: ProductConfigStore; plugins: NativePluginManager;
  modelSettings: NativeModelSettings; skills: Pick<NativeSkillCatalog, "readableFilePaths" | "update" | "skillPaths" | "document" | "saveDocument">; toolPolicies: ToolPolicyStore; vault: CredentialVault;
  /** Core Voice: the Dictate action and the on-device voice. */
  voice?: CoreVoice;
  designReviews?: { access(file: P.CanvasFileContent, input: P.DesignCommentsInput): P.DesignCommentsResult };
  /** Bootstrap supplies the product default, not an import from the legacy onboarding extension. */
  defaultUserInfo: string;
  appState: {
    refresh(...sections: P.CoreStateSection[]): void;
    invalidateSettings(): void;
    setSessionWorking(id: string, working: boolean): void;
    addDiagnostic(value: { level: "error" | "warning" | "info"; source: string; message: string }): void;
    markPresentationOpened(session: string, id: string): boolean;
  };
  /** Existing durable provenance is authoritative even after definition deletion. */
  automations: {
    isRunChat(id: string): boolean;
    runChatProvenance(id: string): { runId: string; automation: { id: string; name: string } } | undefined;
    get(id: string): P.Automation | undefined;
    create(input: P.AutomationCreate): P.Automation;
    update(id: string, input: P.AutomationUpdate, revision: number): P.Automation | undefined;
    delete(id: string, revision: number): boolean;
    runNow(id: string, revision: number, args?: Record<string, unknown>, source?: string): P.AutomationRun | undefined;
  };
}

/** SDK-free product/store/UI logic retained from service.ts. Native execution is supplied by
 * the subclass, never by an old AgentSession-shaped adapter. All tokens remain host-local. */
export abstract class NativeProductDomain<Options extends NativeProductOptions = NativeProductOptions> {
  readonly lifecycle: LifecycleGate;
  readonly vault: CredentialVault;
  protected readonly pages: PluginPageAccess;
  protected readonly sendAccess: ComposerSendAccess;
  protected readonly reviewStore: ReviewStore;
  protected readonly computers: ComputerBroker;
  protected readonly vaultInputs: VaultRequests;
  private readonly reviewSends = new Set<string>();
  private readonly pluginLifecycle: PluginLifecycle;
  private pluginMutation: object | undefined;
  protected constructor(protected readonly options: Options) {
    this.lifecycle = options.lifecycle; this.vault = options.vault;
    const ownMutation = (release: () => void) => {
      try { this.lifecycle.assertAdmission(); }
      catch (error) { pluginFailure("admission-busy"); release(); throw error; }
      const lease = {}; this.pluginMutation = lease;
      return () => { if (this.pluginMutation === lease) this.pluginMutation = undefined; release(); };
    };
    this.pluginLifecycle = new PluginLifecycle(options.paths, {
      reserveMutation: id => ownMutation(options.plugins.reserveMutation(id)),
      reserveQueuedMutation: async id => ownMutation(await options.plugins.reserveQueuedMutation(id)),
      assertMutationCurrent: () => {
        if (!this.pluginMutation) throw new Error("No owned native plugin mutation lease");
      },
      changed: () => this.changed("settings"),
      owner: id => options.plugins.origin(id), problem: id => options.plugins.problem(id),
      hasCanvasPanel: id => options.plugins.contributions().some(c => c.plugin === id && c.kind === "threadPanel"),
      apply: async (id, enabled, publishSelection, restoreSelection, copyRoot) => {
        try {
          this.computers.closePlugin(id);
          await this.computers.waitForStops();
          await options.plugins.applyLocalPlugin(id, enabled, publishSelection, restoreSelection, copyRoot);
        } finally {
          this.changed("settings");
        }
      },
    });
    this.pages = new PluginPageAccess(options.paths.pluginPageApprovalsFile);
    this.sendAccess = new ComposerSendAccess(options.paths.composerSendApprovalsFile);
    this.vaultInputs = new VaultRequests(options.vault, options.interactions);
    clearComposerActionFiles(join(options.paths.cacheDir, "composer-actions"));
    this.reviewStore = new ReviewStore(options.paths.reviewsDatabaseFile,
      message => options.appState.addDiagnostic({ level: "error", source: "review", message }), options.paths.reviewsBackupDir);
    this.computers = new ComputerBroker({
      providers: () => options.plugins.computerProviders(),
      caller: source => {
        const plugin = options.plugins.snapshot().find(p => options.plugins.source(p.id)?.identity === source && p.enabled);
        const owner = plugin && options.plugins.source(plugin.id);
        return plugin && owner ? { plugin: plugin.id, label: plugin.name, generation: owner.revision } : undefined;
      },
      context: id => options.store.get(id)?.modelRef,
      run: async (id, provider, request, signal) => {
        const result = await this.runHostTool(id, provider.public.plugin, provider.tool, z.record(z.string(), z.json()).parse(request), signal);
        if (result.isError) throw new Error("Computer provider rejected the request");
        return result.structuredOutput;
      },
      confirm: async (id, request, actor, signal, command) => {
        if (!options.store.get(id) || options.automations.isRunChat(id)) return false;
        const source = actor.kind === "agent" ? options.plugins.snapshot().find(p => options.plugins.source(p.id)?.identity === actor.source && p.enabled) : undefined;
        if (actor.kind === "agent" && !source) return false;
        return this.confirm(id, command ? "Allow this assistant action?" : "Connect to this computer?",
          `${request.target.label}\n${request.purpose}\n${source ? `Requester: ${source.name}. Driver: ${request.plugin} / ${request.provider}. ` : ""}Access: ${request.scopes.join(", ")}. Expires after ${actor.kind === "agent" && actor.semantic ? "five minutes or when this turn ends" : "one minute"}. Control can affect other apps and sensitive information.${actor.kind === "agent" ? ` Visible text and screenshots may be sent to ${options.store.get(id)?.modelRef ?? "the selected model"} and saved in history.` : ""}`,
          signal, command ? { label: "Requested action", content: JSON.stringify(command, null, 2), format: "json" } : undefined);
      },
      confirmStep: (id, session, step, signal, label) => this.confirm(id, "Allow this assistant action?",
        `${session.target.label} · ${session.plugin}\n${step.kind}${label ? ` on ${JSON.stringify(label)} (untrusted control label)` : ""}. Only approve the exact action shown.`, signal,
        { label: "Requested action", content: JSON.stringify(step, null, 2), format: "json" }),
      changed: id => {
        const sessions = this.computers.sessions(id);
        options.interactions.setStatus(id, "promi.computers", sessions.length ? `Computer: ${sessions.map(s => `${s.session.target.label} (${s.phase})`).join(" · ").slice(0, 1800)}` : undefined);
      },
    });
  }
  protected abstract runHostTool(id: string, plugin: string, name: string, args: JsonObject, signal?: AbortSignal, check?: () => void, hostOnly?: boolean): Promise<NestedToolExecutionResult>;
  abstract submitSessionMessage(id: string, input: P.SessionMessage): Promise<void>;
  protected requireMetadataRow(id: string): StoredSession {
    const row = this.options.store.get(id);
    if (!row) throw new AppError("not_found", "Unknown chat");
    return row;
  }
  protected require(id: string): StoredSession {
    const row = this.requireMetadataRow(id);
    if (row.surface) throw new AppError("invalid_request", "This action requires a conversation, not a linked chat.");
    return row;
  }
  protected changed(...sections: P.CoreStateSection[]) { this.options.appState.refresh(...sections); }
  protected metadata(id: string) { const row = this.options.store.productMetadataFor(id); if (!row) throw new AppError("not_found", "Unknown chat"); return row; }
  protected async confirm(id: string, title: string, message: string, signal?: AbortSignal,
    details?: { label: string; content: string; format: "json" }) {
    if (this.options.automations.isRunChat(id)) return false;
    const response = await this.options.interactions.request({ kind: "confirm", sessionId: id, title, message, confirmLabel: "Allow once", ...(details ? { details } : {}) }, signal);
    return response.status === "submitted" && response.kind === "confirm" && response.confirmed;
  }
  getChatDetails(id: string): P.ChatDetails {
    const row = this.requireMetadataRow(id), infoHistory = row.infos.slice(-P.MAX_CHAT_INFO_HISTORY);
    return { ...this.metadata(id), ...(row.surface && { surfaceTarget: row.surface.targetLabel }), infoHistory, infoHistoryTruncated: infoHistory.length < row.infos.length };
  }
  setChatDisplayMode(id: string, displayMode: P.ChatDisplayMode) { this.require(id); const row = this.options.store.patch(id, { displayMode }); this.changed("chats"); return row!; }
  clearChatDisplayModes() { const cleared = this.options.store.clearDisplayModes(); if (cleared) this.changed("chats"); return { cleared }; }
  markSessionUnread(id: string) { const r = this.require(id), at = Math.max(r.lastCompletedAt ?? 0, r.lastNotificationAt ?? 0); if (at) this.options.store.patch(id, { lastViewedAt: at - 1 }); this.changed("chats"); }
  markSessionTemporary(id: string) { if (this.require(id).kind !== "chat") throw new AppError("invalid_request", "Only regular chats can be temporary"); this.options.store.patch(id, { temporary: true }); this.changed("chats"); }
  setChatResources(id: string, resources: readonly P.ChatResource[]) { this.require(id); this.options.store.patch(id, { resources: P.chatResourceListSchema.parse(resources) }); this.changed("chats"); }
  removeChatResource(id: string, uri: string) { const row = this.require(id); this.setChatResources(id, row.resources.filter(r => r.uri !== uri)); }
  readProjectFile(id: string, name: "instructions.md" | "plan.md") { const p = this.project(id); return projectFile(p.directory, name); }
  updateProjectInstructions(id: string, content: string, revision: string) { return saveProjectInstructions(this.project(id).directory, content, revision); }
  protected project(id: string) { const p = this.options.store.projects().find(p => p.id === id); if (!p) throw new AppError("not_found", "Unknown project"); return p; }
  moveProjectUp(id: string) { const p = this.options.store.moveProjectUp(id); if (!p) throw new AppError("not_found", "Unknown project"); this.changed("bootstrap"); return p; }
  renameProject(id: string, name: string) { const p = this.options.store.renameProject(id, name); if (!p) throw new AppError("not_found", "Unknown project"); this.changed("bootstrap"); return p; }
  setProjectSnoozedTill(id: string, at: number | null) { const p = this.options.store.setProjectSnoozedTill(id, at); if (!p) throw new AppError("not_found", "Unknown project"); this.changed("bootstrap"); return p; }
  protected filesystemPolicy(id: string) { const row = this.require(id); return this.options.trustedDirectories.policy(id, () => this.options.store.get(id)?.trustedDirectories ?? [], row.cwd ?? this.options.paths.workspaceDir); }
  listSessionFiles(id: string, path?: string, offset?: number) { return listCanvasFiles(this.filesystemPolicy(id), path, [this.options.paths.sharedAgentsDir], offset); }
  protected readonly runtimeApps?: RuntimeAppAccess;
  protected runtimeAppHost(): RuntimeAppHost {
    return {
      paths: this.options.paths,
      resolveFile: (id, path) => this.filesystemPolicy(id).resolveTrustedPath(path),
    };
  }
  inspectPromiUi(id: string, input: P.PromiUiInput) {
    this.require(id);
    return inspectPromiUi(this.runtimeAppHost(), id, input);
  }
  openRuntimeApp(id: string, app: P.RuntimeApp, theme: "dark" | "light") {
    this.require(id);
    const prepared = prepareRuntimeApp(this.runtimeAppHost(), id, app, theme);
    if (prepared.tools.length && !this.runtimeApps) throw new Error("App tool access unavailable");
    const token = this.runtimeApps?.issue(id, app, prepared);
    return { html: prepared.html, libraries: prepared.libraries ?? [], title: prepared.title, ...(token ? { token } : {}) };
  }
  async invokeRuntimeApp(id: string, token: string, call: P.RuntimeToolCall, signal: AbortSignal) {
    this.require(id);
    if (!this.runtimeApps) throw new Error("App tool access unavailable");
    return this.runtimeApps.call(id, token, call, signal);
  }
  closeRuntimeApp(id: string, token: string) { this.runtimeApps?.close(id, token); }
  readSessionFile(id: string, path: string) { return readCanvasFile(this.filesystemPolicy(id), path, this.options.skills.readableFilePaths(), plugin => this.options.plugins.documentationRoot(plugin)); }
  resolveSessionFile(id: string, path: string) { return resolveCanvasEntry(this.filesystemPolicy(id), path, this.options.skills.readableFilePaths(), plugin => this.options.plugins.documentationRoot(plugin)); }
  renameSessionFile(id: string, path: string, name: string) { return renameCanvasEntry(this.filesystemPolicy(id), path, name); }
  deleteSessionFile(id: string, path: string) { return deleteCanvasEntry(this.filesystemPolicy(id), path); }
  writeSessionFile(id: string, path: string, content: string, revision: string) { return writeCanvasFile(this.filesystemPolicy(id), path, content, revision); }
  patchSessionFile(id: string, path: string, edits: readonly P.CanvasFileTextEdit[], revision: string, length: number) { return patchCanvasFile(this.filesystemPolicy(id), path, edits, revision, length); }
  resolveSessionImage(id: string, path: string) { return resolveLocalImage(path, this.options.paths.workspaceDir, this.filesystemPolicy(id).assertUploadRead); }
  resolveSessionFileImage(id: string, path: string) { return resolveLocalImage(this.filesystemPolicy(id).resolveTrustedPath(path), this.options.paths.workspaceDir); }
  addTrustedDirectory(path: string, access: P.TrustedDirectoryAccess) { const value = this.options.trustedDirectories.add(path, access); this.changed("settings"); return value; }
  removeTrustedDirectory(path: string) { const value = this.options.trustedDirectories.remove(path); this.changed("settings"); return value; }
  /** Everything this chat can reach: permanent roots, implicit read-only tooling, global and chat-only grants. */
  describeChatTrustedDirectories(id: string) { return { ...this.filesystemPolicy(id).describe(), chatWorkingDirectory: this.require(id).cwd ?? this.options.paths.workspaceDir }; }
  previewChatTrustedDirectories(id: string, input: P.TrustedDirectoryMutation) {
    const row = this.require(id), result = this.options.trustedDirectories.prepareOverlay(row.trustedDirectories, input);
    if (this.options.store.projectForChat(id) && row.cwd && !result.next.some(g => g.path === row.cwd && g.access === "read-write")) throw new AppError("invalid_request", "A project chat needs access to its own folder");
    return result;
  }
  modifyChatTrustedDirectories(id: string, input: P.TrustedDirectoryMutation) {
    this.previewChatTrustedDirectories(id, input); const row = this.require(id);
    const next = this.options.trustedDirectories.modifyOverlay(row.trustedDirectories, input);
    this.options.store.patch(id, { trustedDirectories: next }); this.options.trustedDirectories.notifySession(id); this.changed("chats"); return this.metadata(id);
  }
  updateConfig(input: P.ProductConfigUpdate) { return this.options.config.update(input); }
  /** The core.personalization notes, with a content revision for safe replacement. */
  getUserInfo(): P.UserInfoFile { const content = this.options.config.personalization(); return { content, revision: userInfoRevision(content) }; }
  updateUserInfo(input: P.UserInfoFileUpdate): P.UserInfoFile {
    if (this.getUserInfo().revision !== input.revision) throw new Error("Your notes changed elsewhere. Reload them before saving.");
    this.options.config.setPersonalization(input.content); this.changed("bootstrap", "settings"); return this.getUserInfo();
  }
  readSkillDocument(id: string) { return this.options.skills.document(id); }
  saveSkillDocument(id: string, input: P.SkillDocumentUpdate) { return this.options.skills.saveDocument(id, input); }
  updateSkill(id: string, input: P.SkillUpdate) { return this.options.skills.update(id, input); }
  securitySettings() { return P.securitySettingsState(this.options.toolPolicies.snapshot()); }
  updateSecurityPolicies(input: P.ToolPolicyState) { const saved = this.options.toolPolicies.replace(input); this.changed("settings"); return saved; }
  chatSecurity(id: string) { this.require(id); return this.options.toolPolicies.chatOverrides(id); }
  updateChatSecurity(id: string, input: unknown) { this.require(id); const parsed = P.chatToolPolicyOverridesSchema.parse({ ...(typeof input === "object" && input ? input : {}), chatId: id }); const saved = this.options.toolPolicies.replaceChatOverrides(parsed); this.changed("settings"); return saved; }
  refreshModelCatalog(id?: string) { return this.options.modelSettings.refreshCatalog(id); }
  updateModelProvider(id: string, input: P.ModelProviderUpdate, scope?: PrivateSlotScope) { return this.options.modelSettings.update(id, input, this.credentialScope(scope)); }
  selectModelProvider(id: string, modelId: string) { return this.options.modelSettings.selectModel(id, modelId); }
  respondToModelProviderOAuth(id: string, code: string) { return this.options.modelSettings.respondToOAuth(id, code); }
  cancelModelProviderOAuth(id: string) { return this.options.modelSettings.cancelOAuth(id); }
  privateCredentialSlots() { return this.options.modelSettings.credentialAuth.slots.list(); }
  async updatePrivateCredentialSlot(slot: string, input: P.PrivateCredentialSelectionUpdate, scope?: PrivateSlotScope) {
    const result = await this.options.modelSettings.credentialAuth.slots.select(slot, input, this.credentialScope(scope)); this.options.appState.invalidateSettings(); return result;
  }
  protected credentialScope(scope?: PrivateSlotScope): PrivateSlotScope { return { signal: scope?.signal, assertCurrent: () => { scope?.assertCurrent?.(); this.lifecycle.assertAdmission(); } }; }
  /** Same private owner as submitVaultInput; scope guards the eventual private save, not merely UI completion. */
  requestVaultInput(id: string, input: { key: string; operation: "save" | "replace"; purpose?: string }, signal: AbortSignal, scope: { revalidate(): Promise<void>; assertCurrent(): void }) {
    this.require(id); this.lifecycle.assertAdmission(); scope.assertCurrent();
    return this.vaultInputs.request(id, input, signal, scope);
  }
  submitVaultInput(id: string, input: { value: string; expectedRevision: number }) { return this.vaultInputs.submit(id, input); }
  /** Settings-visible plugins, as the Plugins page shows them. */
  pluginSettingsTarget(id: string) { return this.options.plugins.settingsTarget(id); }
  pluginStates(): P.PluginState[] { return this.options.plugins.snapshot(); }
  /** Check a configuration change before requesting approval. */
  validatePluginConfiguration(id: string, configuration: Record<string, string | number | boolean>) { this.options.plugins.validateConfigurationUpdate(id, configuration); }
  pluginKeyBinding(id: string, field: string) { return this.options.plugins.credentialBinding(id, field); }

  /** Host-only. Never read key-wide host approval from a plugin update or tool arguments. */
  async bindPluginKey(binding: ReturnType<NativePluginManager["credentialBinding"]>, selection: P.VaultKeySelection,
    scope: { hostApproval?: P.VaultHostApproval; signal?: AbortSignal; assertCurrent?: () => void }) {
    const { plugin, field, consumer, reference, slot, label, hosts } = binding;
    if (scope.hostApproval && JSON.stringify(scope.hostApproval.hosts) !== JSON.stringify(hosts)) throw new Error("Key destinations changed.");
    const check = () => {
      scope.assertCurrent?.(); this.lifecycle.assertAdmission();
      const active = this.pluginKeyBinding(plugin, field);
      if (active.approvalContext !== binding.approvalContext || active.consumer !== consumer || active.reference !== reference || reference !== selection.reference) throw new Error("Plugin access changed.");
    };
    check();
    await this.vault.bindAll(slot, [{ consumer, label }], reference, selection.revision, {
      expectedEntryId: selection.entryId, hostApproval: scope.hostApproval, signal: scope.signal, assertCurrent: check,
    });
    if (scope.hostApproval) {
      check();
      const state = await this.vault.checkBinding(consumer, reference);
      const keys = await this.vault.list();
      const entry = keys.entries.find(key => key.id === selection.entryId);
      check();
      if (state !== "ready" || !entry || keys.revision !== selection.revision + 1 || !hosts.every(host => P.vaultKeyHostAllowed(entry.hosts, host))) {
        throw new Error("Couldn't verify key access. Review the plugin's key again.");
      }
    }
    this.options.appState.invalidateSettings();
  }

  async updatePlugin(id: string, input: P.PluginUpdate, options?: { waitForApply?: boolean; approvedKey?: { field: string; hostApproval: P.VaultHostApproval } }) {
    return tracePluginOperation(this.options.store.pluginDiagnostics, { operation: "settings", plugin: id }, async () => {
      pluginStage("admission");
      assertOutsideNativeTask("Updating plugin settings");
      input = P.pluginUpdateSchema.parse(input);
      // A key choice approves only the destination the person saw. The binding is tied to the
      // plugin's applied settings, so: check against the current binding, apply, then approve
      // the new binding only if its destination and key are exactly what was chosen.
      const selections = Object.entries(input.credentialSelections ?? {});
      const approvedKey = options?.approvedKey;
      if (approvedKey && (selections.length !== 1 || selections[0]?.[0] !== approvedKey.field)) throw new Error("Key approval does not match the field.");
      const approvals = new Map<string, ReturnType<NativePluginManager["credentialBinding"]>>();
      for (const [field, selection] of selections) {
        let current: ReturnType<NativePluginManager["credentialBinding"]>;
        try { current = this.options.plugins.credentialBinding(id, field); } catch { throw new AppError("invalid_request", "Turn the plugin on and let its settings apply before choosing a key."); }
        if (current.approvalContext !== selection.consumer || current.endpoint !== selection.endpoint) throw new AppError("invalid_request", "The plugin changed since the key was chosen. Choose the key again.");
        approvals.set(field, current);
      }
      this.computers.closePlugin(id); await this.computers.waitForStops();
      pluginStage("selection");
      for (const [field, before] of approvals) {
        if (this.pluginKeyBinding(id, field).approvalContext !== before.approvalContext) throw new Error("The plugin changed. Review the key again.");
      }
      const result = await this.options.plugins.update(id, input, { waitForApply: selections.length > 0 || options?.waitForApply });
      if (options?.waitForApply && input.preference === "enabled" && !result.enabled) pluginFailure("candidate-rejected");
      for (const [field, selection] of selections) {
        if (selection.reference === "") continue;
        let next: ReturnType<NativePluginManager["credentialBinding"]>;
        try { next = this.options.plugins.credentialBinding(id, field); } catch { throw new AppError("invalid_request", "The settings were saved, but the key couldn't be approved yet. Choose it again once the plugin has applied its settings."); }
        // Same code, destination, hosts and key placement as the binding the person chose for.
        const before = approvals.get(field)!;
        if (next.endpoint !== selection.endpoint || next.reference !== selection.reference || next.source !== before.source
          || JSON.stringify(next.hosts) !== JSON.stringify(before.hosts) || JSON.stringify(next.auth) !== JSON.stringify(before.auth)) {
          throw new AppError("invalid_request", "The plugin changed while saving. Choose the key again.");
        }
        await this.bindPluginKey(next, selection, { hostApproval: approvedKey?.hostApproval });
      }
      this.computers.reconcile(); this.changed("settings"); return result;
    });
  }
  async runPluginLifecycle(input: P.PluginLifecycleRequest, approvedCopy?: { id: string; digest: string }) {
    if (input.action === "inspect") return this.pluginLifecycle.run(input);
    const { action } = input;
    return tracePluginOperation(this.options.store.pluginDiagnostics, { operation: action,
      ...(action === "prepare" ? {} : { plugin: input.plugin }), ...(approvedCopy ? { copy: approvedCopy.id } : {}),
    }, async () => {
      pluginStage("admission");
      return this.pluginLifecycle.run(input, approvedCopy);
    });
  }
  /** A new plugin folder in a place this chat may write; defaults to plugins/<name> in its workspace. */
  scaffoldChatPlugin(chatId: string, input: NativeScaffoldInput & { directory?: string }) {
    this.lifecycle.assertAdmission();
    const policy = this.filesystemPolicy(chatId);
    const requested = input.directory ?? join(this.options.paths.workspaceDir, "plugins", input.name);
    const directory = policy.resolveWritablePath(requested);
    return scaffoldNativePlugin({ name: input.name, ...(input.displayName ? { displayName: input.displayName } : {}), ...(input.description ? { description: input.description } : {}) },
      { directory, readOnlyRoots: [], assertWrite: path => { if (policy.resolveWritablePath(path) !== path) throw new Error("Plugin files must stay in a folder this chat may write"); } });
  }
  /** Copy a plugin folder this chat may read into its waiting copy. Nothing running changes. */
  prepareChatPlugin(chatId: string, source: string) {
    this.lifecycle.assertAdmission();
    return this.pluginLifecycle.prepare(this.filesystemPolicy(chatId).resolveTrustedPath(source, "read"));
  }
  pluginLoadTarget(plugin: string, action: "activate" | "rollback" | "restore" | "remove") { return this.pluginLifecycle.loadTarget(plugin, action); }
  async testSecurity(input: P.ToolPolicyTest, signal?: AbortSignal) {
    const state = this.options.toolPolicies.snapshot();
    const policies = input.policy ? [{ id: input.policy.id ?? "draft", name: input.policy.name, builtIn: false, rules: input.policy.rules }] : input.policyIds ? resolvePolicies(state, {}, input.policyIds) : this.options.toolPolicies.effectivePolicies(input.chatId);
    // Without a native classifier host, judge policies produce ask/deny, never allow.
    return decideToolCall(policies, { tool: input.tool, args: input.args, aliases: [], cwd: input.cwd ?? this.options.paths.workspaceDir, userMessages: input.userMessages ?? [] }, { signal, judgeSettings: P.effectiveJudgeSettings(state.judge) });
  }
  messageUiRegistry() { return this.options.plugins.messageUiRegistry(); }
  listPluginContributions() { return P.pluginContributionsSchema.parse({ contributions: this.options.plugins.contributions() }); }
  listPluginStylesheets() { return { stylesheets: this.options.plugins.stylesheets() }; }
  readPluginStylesheet(plugin: string) { return this.options.plugins.stylesheetEntry(plugin); }
  readPluginContributionEntry(plugin: string, id: string) { return this.options.plugins.contributionEntry(plugin, id); }
  pluginPagePermission(plugin: string, id: string): P.PluginPagePermission { const p = this.options.plugins.pagePermission(plugin, id); return { ...p, remembered: this.pages.remembered(p.fingerprint), revocation: this.pages.revocation(p.fingerprint) }; }
  pluginPageApprovals() { return { approvals: this.pages.approvals() }; }
  revokePluginPageApproval(fingerprint: string) { this.pages.revoke(fingerprint); this.changed("settings"); }
  resolvePluginPanelFile(id: string, plugin: string, contribution: string) {
    const row = this.require(id), panel = this.options.plugins.panelFile(plugin, contribution);
    if (panel.mainChatOnly && row.kind !== "profile") throw new AppError("invalid_request", "Sidebar entries open in Main Chat");
    const folder = resolve(row.cwd ?? this.options.paths.workspaceDir), path = resolve(folder, panel.file);
    if (!path.startsWith(folder + sep)) throw new AppError("invalid_request", "Panel file must stay in the chat folder");
    return { path, exists: existsSync(path) };
  }
  private pageFile(id: string, input: string) { const absolute = resolve(input); let ancestor = absolute; while (!existsSync(ancestor)) { const parent = dirname(ancestor); if (parent === ancestor) throw new Error("No trusted parent"); ancestor = parent; } return resolve(this.filesystemPolicy(id).resolveTrustedPath(ancestor), relative(ancestor, absolute)); }
  private requireSurface(row: StoredSession, plugin: string, page: string) {
    const binding = row.surface;
    if (!binding || binding.provider !== plugin || binding.page !== page) throw new Error("This page does not belong to the linked chat.");
    if (row.archived) throw new Error("Restore the archived link before opening it.");
    const active = this.options.plugins.activeSource(plugin);
    if (!active) throw new Error("The linked plugin is unavailable. Check Settings → Plugins.");
    if (active.digest !== binding.source) throw new Error("The linked plugin changed. Review it before deleting this link and linking again.");
    return binding;
  }
  openPluginPage(id: string, plugin: string, contribution: string, input: P.PluginPageOpen) {
    const row = this.requireMetadataRow(id);
    if (row.surface) this.requireSurface(row, plugin, contribution);
    const source = this.options.plugins.pageSource(plugin, contribution), permission = this.pluginPagePermission(plugin, contribution);
    if (input.fingerprint !== permission.fingerprint) throw new Error("Page changed; review its access again");
    const c = this.options.plugins.contributions().find(c => c.plugin === plugin && c.id === contribution); if (!c) throw new Error("Page unavailable");
    if (c.kind === "chatSurface") {
      this.requireSurface(row, plugin, contribution);
      if (input.decision !== "once" || input.path !== undefined) throw new Error("Approve access for this view only.");
      return this.pages.open(id, permission, "", source.html, "once");
    }
    if (row.surface) throw new Error("The linked chat page is no longer available.");
    let path: string;
    if (c.kind === "fileViewer") { if (!input.path || !c.fileSuffixes.some(s => input.path!.toLowerCase().endsWith(s.toLowerCase()))) throw new Error("Choose a supported file"); const f = this.readSessionFile(id, input.path); if (f.kind !== "text") throw new Error("Text file required"); path = f.path; }
    else { path = this.pageFile(id, this.resolvePluginPanelFile(id, plugin, contribution).path); if (input.path && resolve(input.path) !== path) throw new Error("Page is bound to another file"); }
    const opened = this.pages.open(id, permission, path, source.html, input.decision); if (input.decision === "remember") this.changed("settings"); return opened;
  }
  consumePluginPage(id: string, token: string) { return this.pages.consume(id, token, (p, c) => this.options.plugins.pagePermission(p, c).fingerprint); }
  private pageAccess(id: string, token: string, capability: P.PluginPageCapability) { return this.pages.assert(token, id, (p, c) => this.options.plugins.pagePermission(p, c).fingerprint, capability); }
  readPluginPageFile(id: string, token: string): P.PluginPageFile {
    const a = this.pageAccess(id, token, "file.read"); if (this.pageFile(id, a.file) !== a.file) throw new Error("File target changed");
    if (!existsSync(a.file)) return { absent: true, path: a.file, name: a.file.split(/[\\/]/).at(-1) ?? a.file };
    const file = this.readSessionFile(id, a.file); if (file.kind !== "text") throw new Error("Text file required"); return { ...file, writable: file.writable && a.permission.permissions.capabilities.includes("file.save") };
  }
  writePluginPageFile(id: string, token: string, content: string, revision: string) { const a = this.pageAccess(id, token, "file.save"); if (this.pageFile(id, a.file) !== a.file) throw new Error("File target changed"); return this.writeSessionFile(id, a.file, content, revision); }
  closePluginPage(id: string, token: string) { this.pages.close(id, token); }
  private pluginPageChannelAuthority(sessionId: string, token: string, name: string) {
    this.lifecycle.assertAdmission();
    const row = this.requireMetadataRow(sessionId);
    const access = this.pageAccess(sessionId, token, "channels");
    const { plugin, id, fingerprint, permissions } = access.permission;
    const binding = row.surface && this.requireSurface(row, plugin, id);
    const grant = permissions.channels?.find(channel => channel.name === name);
    if (!grant) throw new Error("This page was not approved for that channel");
    const channel = this.options.plugins.pageChannel(plugin, id, grant.name);
    if (channel.direction !== grant.direction) throw new Error("Plugin page channel direction changed");
    return {
      authority: { ...(binding && { reference: binding.reference }), direction: grant.direction, open: channel.open, expiresAt: access.expiresAt, identity: `${channel.revision}:${fingerprint}:${grant.name}` },
      pageSignal: access.lifetime.signal,
      sourceSignal: channel.signal,
    };
  }
  resolvePluginPageChannel(sessionId: string, token: string, name: string): {
    direction: P.PluginPageChannelDirection; open: NativePluginChannel["open"]; expiresAt: number; identity: string; reference?: string;
  } {
    return this.pluginPageChannelAuthority(sessionId, token, name).authority;
  }
  /** Prompt retirement; the transport must still re-resolve at use boundaries and on its watchdog. */
  watchPluginPageChannelAuthority(sessionId: string, token: string, name: string, identity: string, onRevoke: () => void): () => void {
    const { authority, pageSignal, sourceSignal } = this.pluginPageChannelAuthority(sessionId, token, name);
    if (authority.identity !== identity) throw new Error("Plugin page channel authority changed");
    const signal = AbortSignal.any([pageSignal, sourceSignal]);
    signal.throwIfAborted();
    signal.addEventListener("abort", onRevoke, { once: true });
    const unsubscribe = this.lifecycle.subscribe(() => { if (!this.lifecycle.accepting) onRevoke(); });
    return () => { unsubscribe(); signal.removeEventListener("abort", onRevoke); };
  }
  async callPluginPageTools(id: string, token: string, calls: readonly P.PluginPageToolCall[], signal?: AbortSignal): Promise<P.PluginPageToolResults> {
    if (!calls.length || calls.length > P.PLUGIN_PAGE_MAX_TOOL_CALLS) throw new Error("Invalid tool batch");
    const access = this.pageAccess(id, token, "tools.call");
    const check = () => { const current = this.pageAccess(id, token, "tools.call"); if (current.permission.fingerprint !== access.permission.fingerprint) throw new Error("Page authority changed"); };
    const results: P.PluginPageToolResults["results"] = [];
    for (const call of calls) {
      check(); if (access.permission.permissions.tools && !access.permission.permissions.tools.includes(call.name)) throw new Error(`Page may not call ${call.name}`);
      const result = await this.runHostTool(id, access.permission.plugin, call.name, z.record(z.string(), z.json()).parse(call.arguments), signal, check, false);
      const value = result.structuredOutput, text = typeof value === "string" ? value : value === undefined ? result.diagnostics.map(d => d.message).join("\n") : JSON.stringify(value);
      results.push({ name: call.name, text: text.slice(0, P.PLUGIN_PAGE_MAX_TOOL_TEXT), truncated: text.length > P.PLUGIN_PAGE_MAX_TOOL_TEXT, structuredContent: value, isError: result.isError });
    }
    return { results };
  }
  /** Plugin actions, never one claiming Voice's owner id. */
  private pluginComposerActions() {
    // Voice mode uses the first audio action. Never substitute a plugin while a local
    // engine is missing or being set up, including on a stale client's submission.
    const voice = this.options.config.voice();
    const localOnly = voice.dictation && voice.localDictation;
    return this.options.plugins.composerActions().filter(a => a.plugin !== P.VOICE_OWNER && !(localOnly && a.input === "audio"));
  }
  async listComposerActions(): Promise<{ actions: P.ComposerAction[] }> {
    const voice = await this.options.voice?.composerAction();
    const declared = [...(voice ? [voice] : []), ...this.pluginComposerActions()];
    return { actions: declared.map(a => ({
      plugin: a.plugin, pluginName: a.pluginName, id: a.id, label: a.label, input: a.input, result: a.result,
      ...(a.description ? { description: a.description } : {}), ...(a.icon ? { icon: a.icon } : {}),
      ...(a.accept ? { accept: [...a.accept] } : {}), ...(a.languages ? { languages: [...a.languages] } : {}),
      sendAllowed: this.sendAccess.allowed(a.plugin),
    })) };
  }
  voxNexusProgress() { return this.options.voice?.voxNexusProgress() ?? null; }
  async importVoxNexus(data: Buffer | P.VoxNexusDownload, signal: AbortSignal) {
    if (!this.options.voice) throw new Error("Voice is unavailable.");
    await this.options.voice.importVoxNexus(data, signal);
    this.changed("settings");
  }
  allowComposerSend(plugin: string) {
    const sends = plugin === P.VOICE_OWNER ? this.options.voice?.offersDictation() === true
      : this.pluginComposerActions().some(a => a.plugin === plugin && (a.result === "send" || a.input === "audio"));
    if (!sends) throw new Error("No sending action");
    this.sendAccess.allow(plugin); this.changed("settings");
  }
  revokeComposerSend(plugin: string) { this.sendAccess.revoke(plugin); this.changed("settings"); }
  composerSendApprovals() { return { approvals: this.sendAccess.approvals() }; }
  async runComposerAction(id: string, plugin: string, actionId: string, input: P.ComposerActionRun, signal: AbortSignal) {
    if (plugin === P.VOICE_OWNER) return this.runVoiceAction(id, actionId, input, signal);
    const action = this.pluginComposerActions().find(a => a.plugin === plugin && a.id === actionId); if (!action) throw new Error("Action unavailable");
    checkComposerActionAccess(action, input, this.sendAccess.allowed(plugin));
    const source = this.options.plugins.source(plugin);
    if (!source) throw new Error("Action source unavailable");
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.options.plugins.source(plugin) !== source || !this.pluginComposerActions().some(a => a.plugin === plugin && a.id === actionId && a.tool === action.tool)) throw new Error("Action source changed; retry explicitly");
    };
    assertCurrent();
    return runNativeComposerWorkflow({ action, request: input, dictation: this.options.config.dictation(), directory: join(this.options.paths.cacheDir, "composer-actions"), signal,
      sendAllowed: () => this.sendAccess.allowed(plugin),
      assertCurrent,
      run: async (params, signal) => { const result = await this.runHostTool(id, plugin, action.tool, z.record(z.string(), z.json()).parse(params), signal); if (result.isError) throw new Error("Action failed; inspect its effects before retrying"); return actionResultText(nativeHostResult(result)); },
    });
  }
  /** Core Voice runs in Promi itself: no plugin tool or task, and only the chosen service gets the recording. */
  private async runVoiceAction(id: string, actionId: string, input: P.ComposerActionRun, signal: AbortSignal) {
    this.require(id);
    const voice = this.options.voice;
    const action = await voice?.composerAction();
    if (!voice || !action || action.id !== actionId) throw new Error("Dictation isn't ready. Check your engine in Settings → Voice.");
    return runNativeComposerWorkflow({ action, request: input, dictation: this.options.config.dictation(), directory: join(this.options.paths.cacheDir, "composer-actions"), signal,
      sendAllowed: () => this.sendAccess.allowed(P.VOICE_OWNER),
      assertCurrent: () => { signal.throwIfAborted(); if (!voice.offersDictation(actionId)) throw new Error("Voice settings changed; retry explicitly"); },
      run: (params, signal) => voice.transcribe(params, signal),
    });
  }
  listSpeechOutputs() { return { outputs: [...(this.options.voice?.speechOutputs(true) ?? []), ...this.options.plugins.speechOutputs(true).filter(o => o.plugin !== P.VOICE_OWNER).map(o => ({ plugin: o.plugin, pluginName: o.pluginName, id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}), ...(o.setup ? { setup: o.setup } : {}) }))] }; }
  async speak(id: string, plugin: string, outputId: string, request: P.SpeechRequest, signal: AbortSignal) {
    if (plugin === P.VOICE_OWNER) {
      this.require(id);
      const voice = this.options.voice, output = voice?.speechOutputs().find(o => o.id === outputId);
      if (!voice || !output) throw new Error("Voice unavailable");
      const result = await runSpeechOutput({ output, text: request.text, signal, run: async (params, signal) => ({ content: [], structuredContent: await voice.speak(params.text, signal) }) });
      return result.status === "audio" ? { wav: result.wav } : {};
    }
    const output = this.options.plugins.speechOutputs().find(o => o.plugin === plugin && o.id === outputId); if (!output) throw new Error("Voice unavailable");
    const result = await runSpeechOutput({ output, text: request.text, signal, run: async (params, signal) => { const result = await this.runHostTool(id, plugin, output.tool, params, signal); return nativeHostResult(result); } });
    return result.status === "audio" ? { wav: result.wav } : {};
  }
  agentComputerBroker() { return this.computers; }
  computerService() { return this; }
  listComputerProviders() { return { providers: this.computers.providers() }; }
  listComputerSessions(id: string) { this.require(id); return { sessions: this.computers.sessions(id) }; }
  computerTargets(id: string, plugin: string, provider: string, signal: AbortSignal) { this.require(id); return this.lifecycle.fresh(async () => ({ targets: await this.computers.targets(id, plugin, provider, signal) })); }
  openComputer(id: string, input: P.ComputerOpen, signal: AbortSignal) { this.require(id); return this.lifecycle.fresh(() => this.computers.open(id, input, { kind: "human" }, signal)); }
  callComputer(id: string, computer: string, token: string, command: P.ComputerCommand, signal: AbortSignal) { const run = () => this.computers.callHuman(id, computer, token, command, signal); return command.operation === "close" ? run() : this.lifecycle.fresh(run); }
  stopComputer(id: string, computer: string) { this.computers.stop(id, computer); }
  markCanvasPresentationOpened(id: string, presentation: string) { this.require(id); return { opened: this.options.appState.markPresentationOpened(id, presentation) }; }
  protected reviewRepo(id: string, path: string) { this.require(id); return canonicalReviewDirectory(path, this.options.paths.home); }
  getReviewComparison(id: string, input: P.ReviewDiffRequest) { this.require(id); return readReviewComparison(input, this.options.paths.home); }
  getReviewFileDiff(id: string, input: P.ReviewFileDiffRequest) { this.require(id); return readReviewFileDiff(input, this.options.paths.home); }
  getReviewPullRequest(id: string, input: P.ReviewPullRequestRequest) { this.require(id); return findGithubPullRequestForReview(input.repoPath, this.options.paths.home, { token: this.options.config.githubTokenForCore() }); }
  designComments(id: string, input: P.DesignCommentsInput) {
    this.require(id);
    if (!this.options.designReviews) throw new Error("Design comments are unavailable.");
    return this.options.designReviews.access(this.readSessionFile(id, input.path), input);
  }
  listReviewComments(id: string, path: string, branch: string) { return this.reviewStore.list(this.reviewRepo(id, path), branch); }
  createReviewComment(id: string, input: P.ReviewCommentCreate) { return this.reviewStore.create(id, { ...input, repoPath: this.reviewRepo(id, input.repoPath) }); }
  createReviewReply(id: string, comment: string, input: P.ReviewMessageCreate) { this.require(id); return this.reviewStore.reply(comment, input); }
  updateReviewComment(id: string, comment: string, input: P.ReviewCommentUpdate) { this.require(id); return this.reviewStore.update(comment, input); }
  updateReviewCommentStatuses(id: string, ids: readonly string[], status: P.ReviewCommentStatus) { this.require(id); return this.reviewStore.updateStatuses(ids, status); }
  deleteReviewComment(id: string, comment: string) { this.require(id); return this.reviewStore.delete(comment); }
  async sendReviewComments(id: string, input: P.ReviewSetSendRequest) {
    const path = this.reviewRepo(id, input.repoPath), key = `${path}\0${input.branch}`;
    if (this.reviewSends.has(key)) throw new AppError("busy", "Discussions are already being sent"); this.reviewSends.add(key);
    try {
      const set = this.reviewStore.createSet(id, path, input.branch, input.ids, this.options.paths.reviewsDatabaseFile);
      try { await this.submitSessionMessage(id, { text: formatReviewSetMessage(set, path), images: [] }); } catch (error) { this.reviewStore.deleteSet(set.id); throw error; }
      this.reviewStore.updateStatuses(input.ids, "sent"); return set;
    } finally { this.reviewSends.delete(key); }
  }
  async exportReviewComments(id: string, input: P.ReviewCommentExportRequest) {
    const path = this.reviewRepo(id, input.repoPath), ids = new Set(input.ids), comments = this.reviewStore.list(path, input.branch).filter(c => ids.has(c.id) && c.status === "draft");
    if (comments.length !== ids.size) throw new Error("Selected comments changed");
    return { artifactPath: await exportReviewComments({ artifactsDir: this.options.paths.artifactsDir, home: this.options.paths.home, repoPath: path, comments }) };
  }
  createAutomation(input: P.AutomationCreate) { return this.options.automations.create(input); }
  updateAutomation(id: string, input: P.AutomationUpdate, revision: number) { const r = this.options.automations.update(id, input, revision); if (!r) throw new AppError("not_found", "Automation not found"); return r; }
  deleteAutomation(id: string, revision: number) { if (!this.options.automations.delete(id, revision)) throw new AppError("not_found", "Automation not found"); }
  runAutomation(id: string, revision: number, args?: Record<string, unknown>) { const r = this.options.automations.runNow(id, revision, args); if (!r) throw new AppError("not_found", "Automation not found"); return r; }
  protected async closeDomain() { this.computers.dispose(); await this.computers.waitForStops(); this.vaultInputs.close(); this.reviewStore.close(); }
}
