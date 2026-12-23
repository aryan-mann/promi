import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";

import type { AppPaths } from "@promi/config";
import { EMPTY_TOOL_POLICY_STATE, securitySettingsState } from "@promi/protocol";
import type { ToolPolicyStore } from "../security/tool-policies.js";
import {
  appInteractionSchema,
  type CanvasPresentation,
  type ConversationMarker,
  type CoreActivityState,
  type CoreAutomationState,
  type CoreBootstrapState,
  type CoreChatState,
  type CoreModelState,
  type CoreSettingsState,
  type CoreStateEnvelope,
  type CoreStateInvalidation,
  type CoreStateRevisions,
  type CoreStateSection,
  type Diagnostic,
  type PluginState,
  type ModelProviderState,
  type SessionContextUsage,
  type CanvasPresentationItem,
  type SkillState,
  type TransientNotice,
  coreAppStateSchema as appStateSchema,
  diagnosticSchema,
} from "@promi/protocol";
import type { z } from "zod";

import type { NativeScheduleView } from "../scheduling/schedule-view.js";
import type { InteractionBroker } from "./interaction-broker.js";
import type { InterruptibleOperationBroker } from "./interruptible-operations.js";
import type { ProductConfigStore } from "../config/store.js";
import type { SessionStore } from "../chats/session-store.js";
import type { TrustedDirectories } from "../filesystem/trusted-directories.js";

export { appInteractionSchema, appStateSchema, diagnosticSchema };
export type AppState = z.input<typeof appStateSchema>;
export type { Diagnostic };

const MAX_DIAGNOSTICS = 100;

/**
 * Publishes product state that is broader than any one Pi session.
 *
 * It watches the containing directory for atomic user-info.md replacements and SQLite sidecars.
 */
export class AppStateService {
  private readonly listeners = new Set<(event: CoreStateInvalidation) => void>();
  private readonly revisions: CoreStateRevisions = {
    bootstrap: 1,
    chats: 1,
    settings: 1,
    models: 1,
    activity: 1,
    automations: 1,
  };
  private readonly diagnostics: Diagnostic[] = [];
  private lastDiagnosticAt = 0;
  private readonly workingSessions = new Set<string>();
  private readonly contextUsage = new Map<string, SessionContextUsage>();
  private readonly conversationMarkers = new Map<string, ConversationMarker[]>();
  private readonly notices = new Map<string, TransientNotice>();
  private readonly canvasPresentations = new Map<string, CanvasPresentation>();
  private readonly noticeTimers = new Map<string, NodeJS.Timeout>();
  private toolPolicyRevision = 0;
  private externalChangesPoll: NodeJS.Timeout | undefined;
  private readonly unsubscribeInteractions: () => void;
  private readonly unsubscribeOperations: () => void;
  private readonly unsubscribeDeferredWaits: () => void;
  private readonly unsubscribeConfig: () => void;
  private readonly unsubscribePlugins: () => void;
  private readonly unsubscribeModels: () => void;
  private readonly unsubscribeSkills: () => void;
  private readonly unsubscribeAutomations: () => void;

  constructor(
    private readonly paths: AppPaths,
    private readonly sessions: SessionStore,
    private readonly interactions: InteractionBroker,
    private readonly operations: InterruptibleOperationBroker,
    private readonly trustedDirectories: TrustedDirectories,
    private readonly config: ProductConfigStore,
    private readonly deferredWaits: Pick<NativeScheduleView, "summaries" | "subscribe">,
    private readonly plugins: {
      readonly mode?: "disabled";
      snapshot(): PluginState[];
      subscribe(listener: () => void): () => void;
    } = EMPTY_PLUGINS,
    private readonly models: {
      snapshot(): ModelProviderState[];
      subscribe(listener: () => void): () => void;
    } = EMPTY_MODELS,
    private readonly skills: {
      snapshot(): SkillState[];
      subscribe(listener: () => void): () => void;
    } = EMPTY_SKILLS,
    private readonly automations: {
      snapshot(): CoreAutomationState;
      subscribe(listener: () => void): () => void;
    } = EMPTY_AUTOMATIONS,
    private readonly toolPolicies?: ToolPolicyStore,
    private readonly connectionStates?: () => NonNullable<CoreSettingsState["connections"]>,
  ) {
    this.unsubscribeInteractions = interactions.subscribe(() => this.publish("activity"));
    this.unsubscribeOperations = operations.subscribe(() => this.publish("activity"));
    this.unsubscribeDeferredWaits = deferredWaits.subscribe(() => this.publish("activity"));
    this.unsubscribeConfig = config.subscribe(() => this.publish("settings"));
    this.unsubscribePlugins = plugins.subscribe(() => this.publish("settings"));
    this.unsubscribeModels = models.subscribe(() => this.publish("models"));
    this.unsubscribeSkills = skills.subscribe(() => this.publish("settings"));
    this.unsubscribeAutomations = automations.subscribe(() => this.publish("automations"));
  }

  snapshot(): AppState {
    return {
      ...this.bootstrapSnapshot(),
      ...this.chatSnapshot(),
      ...this.settingsSnapshot(),
      ...this.modelSnapshot(),
      ...this.activitySnapshot(),
      ...this.automationSnapshot(),
    };
  }

  snapshotSection(section: CoreStateSection): CoreStateEnvelope {
    const revision = this.revisions[section];
    switch (section) {
      case "bootstrap":
        return { section, revision, state: this.bootstrapSnapshot() };
      case "chats":
        return { section, revision, state: this.chatSnapshot() };
      case "settings":
        return { section, revision, state: this.settingsSnapshot() };
      case "models":
        return { section, revision, state: this.modelSnapshot() };
      case "activity":
        return { section, revision, state: this.activitySnapshot() };
      case "automations":
        return { section, revision, state: this.automationSnapshot() };
    }
  }

  revisionSnapshot(): CoreStateRevisions {
    return { ...this.revisions };
  }

  subscribe(listener: (event: CoreStateInvalidation) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Invalidate private credential metadata queries without adding values to app state. */
  invalidateSettings(): void { this.publish("settings"); }
  invalidateActivity(): void { this.publish("activity"); }

  addDiagnostic(diagnostic: Diagnostic): void {
    // Strictly increasing, so clients can tell new problems from ones they already showed.
    this.lastDiagnosticAt = Math.max(Date.now(), this.lastDiagnosticAt + 1);
    this.diagnostics.push({ ...diagnostic, at: diagnostic.at ?? this.lastDiagnosticAt });
    if (this.diagnostics.length > MAX_DIAGNOSTICS) {
      this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
    }
    this.publish("bootstrap");
  }

  setSessionWorking(sessionId: string, working: boolean): void {
    const changed = working
      ? !this.workingSessions.has(sessionId)
      : this.workingSessions.delete(sessionId);
    if (!changed) return;
    if (working) this.workingSessions.add(sessionId);
    this.publish("chats");
  }

  setSessionContextUsage(sessionId: string, usage: SessionContextUsage | undefined): void {
    const current = this.contextUsage.get(sessionId);
    if (!usage) {
      if (!current) return;
      this.contextUsage.delete(sessionId);
      this.publish("activity");
      return;
    }
    if (
      current?.tokens === usage.tokens &&
      current.contextWindow === usage.contextWindow &&
      current.percent === usage.percent
    ) {
      return;
    }
    this.contextUsage.set(sessionId, usage);
    this.publish("activity");
  }

  setConversationMarkers(
    sessionId: string,
    markers: readonly ConversationMarker[],
  ): void {
    const current = this.conversationMarkers.get(sessionId);
    if (
      current?.length === markers.length &&
      current.every(
        (marker, index) =>
          marker.id === markers[index]?.id &&
          marker.type === markers[index]?.type &&
          marker.timestamp === markers[index]?.timestamp,
      )
    ) {
      return;
    }
    this.conversationMarkers.set(sessionId, [...markers]);
    this.publish("activity");
  }

  presentItem(sessionId: string, item: CanvasPresentationItem, id: string = randomUUID()): CanvasPresentation {
    const presentation: CanvasPresentation = {
      id,
      sessionId,
      item,
      createdAt: Date.now(),
    };
    this.canvasPresentations.set(presentation.id, presentation);
    while (this.canvasPresentations.size > 100) {
      const oldest = this.canvasPresentations.keys().next().value;
      if (oldest) this.canvasPresentations.delete(oldest);
      else break;
    }
    this.publish("activity");
    return presentation;
  }

  /** Record that a canvas showed this chat's presentation, so later windows do not reopen it. */
  markPresentationOpened(sessionId: string, id: string): boolean {
    const presentation = this.canvasPresentations.get(id);
    if (!presentation || presentation.sessionId !== sessionId) return false;
    if (presentation.openedAt !== undefined) return true;
    this.canvasPresentations.set(id, { ...presentation, openedAt: Date.now() });
    this.publish("activity");
    return true;
  }

  /** Mark a presentation as ended (an MCP App whose adapter session closed). */
  closePresentation(id: string, reason: string): void {
    const presentation = this.canvasPresentations.get(id);
    if (!presentation || presentation.closed) return;
    this.canvasPresentations.set(id, { ...presentation, closed: { at: Date.now(), reason: reason.slice(0, 256) } });
    this.publish("activity");
  }

  addCacheMissNotice(
    sessionId: string,
    missedTokens: number,
    estimatedAdditionalCost: number,
  ): void {
    for (const existing of this.notices.values()) {
      if (existing.sessionId !== sessionId || existing.kind !== "cache_miss") continue;
      this.notices.delete(existing.id);
      const timer = this.noticeTimers.get(existing.id);
      if (timer) clearTimeout(timer);
      this.noticeTimers.delete(existing.id);
    }

    const now = Date.now();
    const notice: TransientNotice = {
      id: randomUUID(),
      sessionId,
      kind: "cache_miss",
      message: `Prompt cache miss — ${formatTokenCount(missedTokens)} context tokens were reprocessed (${formatCurrency(estimatedAdditionalCost)} extra).`,
      missedTokens,
      estimatedAdditionalCost,
      createdAt: now,
      expiresAt: now + 10_000,
    };
    this.notices.set(notice.id, notice);
    const timer = setTimeout(() => {
      this.noticeTimers.delete(notice.id);
      if (!this.notices.delete(notice.id)) return;
      this.publish("activity");
    }, notice.expiresAt - now);
    timer.unref();
    this.noticeTimers.set(notice.id, timer);
    this.publish("activity");
  }

  clearSessionStatus(sessionId: string): void {
    const workingChanged = this.workingSessions.delete(sessionId);
    let activityChanged = this.contextUsage.delete(sessionId);
    activityChanged = this.conversationMarkers.delete(sessionId) || activityChanged;
    for (const presentation of this.canvasPresentations.values()) {
      if (presentation.sessionId !== sessionId) continue;
      this.canvasPresentations.delete(presentation.id);
      activityChanged = true;
    }
    for (const notice of this.notices.values()) {
      if (notice.sessionId !== sessionId) continue;
      this.notices.delete(notice.id);
      const timer = this.noticeTimers.get(notice.id);
      if (timer) clearTimeout(timer);
      this.noticeTimers.delete(notice.id);
      activityChanged = true;
    }
    if (workingChanged) this.publish("chats");
    if (activityChanged) this.publish("activity");
  }

  /** Re-read durable state and publish only the affected resource sections. */
  refresh(
    ...sections: CoreStateSection[]
  ): void {
    const affected = sections.length > 0
      ? sections
      : ["bootstrap", "chats", "settings", "activity", "automations"] satisfies CoreStateSection[];
    this.publish(...affected);
  }

  start(): void {
    if (this.externalChangesPoll) return;
    const profileStamp = () => {
      try {
        const stat = statSync(this.paths.userInfoFile, { bigint: true, throwIfNoEntry: false });
        return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : "missing";
      } catch { return "unreadable"; }
    };
    let previousProfile = profileStamp();
    const hasExternalDatabaseChange = this.sessions.observeExternalChanges();
    // Directory watches can miss writes to an existing SQLite WAL, and atomic profile
    // replacements change the inode. Poll both metadata sources without reading their contents.
    this.externalChangesPoll = setInterval(() => {
      const profile = profileStamp();
      const profileChanged = profile !== previousProfile;
      previousProfile = profile;
      let databaseChanged: boolean;
      try { databaseChanged = hasExternalDatabaseChange(); }
      catch { databaseChanged = true; } // Refetch reports if durable state is unavailable.
      if (profileChanged || databaseChanged) this.publish("bootstrap", "chats", "automations");
      if (!databaseChanged) return;
      try {
        const revision = this.toolPolicies?.revision() ?? 0;
        if (revision !== this.toolPolicyRevision) {
          this.toolPolicyRevision = revision;
          this.publish("settings");
        }
      } catch {
        // Refetch will report unavailable settings; tool execution independently fails closed.
        this.publish("settings");
      }
    }, 250);
    this.externalChangesPoll.unref();
  }

  close(): void {
    clearInterval(this.externalChangesPoll);
    this.externalChangesPoll = undefined;
    this.unsubscribeInteractions();
    this.unsubscribeOperations();
    this.unsubscribeDeferredWaits();
    this.unsubscribeConfig();
    this.unsubscribePlugins();
    this.unsubscribeModels();
    this.unsubscribeSkills();
    this.unsubscribeAutomations();
    for (const timer of this.noticeTimers.values()) clearTimeout(timer);
    this.noticeTimers.clear();
    this.notices.clear();
    this.workingSessions.clear();
    this.contextUsage.clear();
    this.conversationMarkers.clear();
  }

  private publish(...sections: CoreStateSection[]): void {
    for (const section of new Set(sections)) {
      this.revisions[section] += 1;
      const event: CoreStateInvalidation = {
        section,
        revision: this.revisions[section],
      };
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch {
          // A disconnected renderer cannot affect core state.
        }
      }
    }
  }

  private bootstrapSnapshot(): CoreBootstrapState {
    const profile = this.sessions.profile();
    if (!profile) throw new Error("Profile session has not been prepared");
    return {
      profileRoot: this.paths.root,
      mainChat: { sessionId: profile.id },
      diagnostics: [...this.diagnostics],
      unreadableSettingsFiles: [this.config.unreadable(), this.trustedDirectories.unreadable()]
        .filter((file) => file !== undefined),
      projects: this.sessions.projects(),
      projectThreads: this.sessions.threads(),
    };
  }

  private chatSnapshot(): CoreChatState {
    return {
      // Empty compatibility field for older app-state consumers.
      tags: [],
      chats: this.sessions.productMetadata(),
      workingSessionIds: [...this.workingSessions],
    };
  }

  private settingsSnapshot(): CoreSettingsState {
    return {
      filesystem: this.trustedDirectories.snapshot(),
      config: this.config.snapshot(),
      plugins: this.plugins.snapshot(),
      ...(this.connectionStates ? { connections: this.connectionStates() } : {}),
      ...(this.plugins.mode ? { pluginMode: this.plugins.mode } : {}),
      skills: this.skills.snapshot(),
      security: securitySettingsState(this.toolPolicies?.snapshot() ?? EMPTY_TOOL_POLICY_STATE),
    };
  }

  private modelSnapshot(): CoreModelState {
    return { modelProviders: this.models.snapshot() };
  }

  private activitySnapshot(): CoreActivityState {
    return {
      interactions: this.interactions.snapshot(),
      extensionUi: this.interactions.extensionUiSnapshot(),
      operations: this.operations.snapshot(),
      deferredWaits: this.deferredWaits.summaries(),
      contextUsage: Object.fromEntries(this.contextUsage),
      inferenceUsage: {},
      conversationMarkers: Object.fromEntries(this.conversationMarkers),
      notices: [...this.notices.values()],
      canvasPresentations: [...this.canvasPresentations.values()],
    };
  }

  private automationSnapshot(): CoreAutomationState {
    return this.automations.snapshot();
  }

}

const EMPTY_PLUGINS = {
  snapshot: (): PluginState[] => [],
  subscribe: (): (() => void) => () => {},
};

const EMPTY_MODELS = {
  snapshot: (): ModelProviderState[] => [],
  subscribe: (): (() => void) => () => {},
};

const EMPTY_SKILLS = {
  snapshot: (): SkillState[] => [],
  subscribe: (): (() => void) => () => {},
};

const EMPTY_AUTOMATIONS = {
  snapshot: (): CoreAutomationState => ({ automations: [], runs: [] }),
  subscribe: (): (() => void) => () => {},
};

function formatTokenCount(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0)}K`;
}

function formatCurrency(value: number): string {
  return `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}
