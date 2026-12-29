import { randomUUID } from "node:crypto";
import * as P from "@promi/protocol";
import { AppError } from "../../transport/errors.js";
import { canonical } from "@promi/runtime";
import type { JsonObject } from "@promi/runtime/native";
import type { ChatCreationRequest, ChatCreationResult, ChatOrganizationChanges } from "../../system/product-tools/contract.js";
import { bg, admitProduct, configureProduct, hash, rowIdentity } from "../../system/product-tools/state.js";
import { chatCreationsRequireApproval } from "../creation-policy.js";
import { createProjectFiles, createThreadDirectory, projectDirectory } from "../project-files.js";
import type { StoredSession } from "../session-store.js";
import { prefix, slug } from "./chat-values.js";
import type { NativeProductActor, NativePromiServiceOptions } from "./options.js";
import type { ChatServicePorts } from "./ports.js";

type OrganizationHost = Pick<ChatServicePorts, "require" | "requireMetadataRow" | "now" | "changed" | "source" | "assertSelection" | "assertNativeModel" | "metadata"> & {
  stopArchivedChats(chats: readonly StoredSession[], callerChatId?: string): Promise<void>;
  createStored(input: P.CreateChatOptions & { parentRelation?: P.ChatParentRelation }, extra?: Partial<StoredSession>, grant?: string, effort?: P.ThinkingLevel, check?: () => void): Promise<string>;
  project(id: string): P.Project;
};

export class ChatOrganization {
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: OrganizationHost) {}
  async createProject(input: P.ProjectCreate) {
    return this.options.lifecycle.fresh(async () => {
      const request = P.projectCreateSchema.parse(input), id = randomUUID(), coordinatorChatId = randomUUID();
      const directory = projectDirectory(this.options.paths.projectsDir, request.name, id); createProjectFiles(directory, request.instructions);
      await this.host.createStored({ id: coordinatorChatId, name: prefix(`${request.name} · Project`, 120), cwd: directory }, {}, directory);
      // Keep an orphan on persistence failure; never delete a directory with possible user data.
      const now = this.host.now(), project = this.options.store.createProject(P.projectSchema.parse({ id, name: request.name, directory, coordinatorChatId, createdAt: now, updatedAt: now, archived: false }));
      this.host.changed("bootstrap", "chats"); return project;
    });
  }
  async createProjectThread(projectId: string, input: P.ProjectThreadCreate, model?: P.ModelRef) {
    return this.options.lifecycle.fresh(() => this.createThread(projectId, input, model));
  }
  private async createThread(projectId: string, input: P.ProjectThreadCreate, model?: P.ModelRef, delegation?: {
    effort?: P.ThinkingLevel; visibility: P.ChatVisibility; authorize(): Promise<void>; check(): void;
  }) {
    const { authorize = async () => {}, check = () => {}, effort } = delegation ?? {};
    const request = P.projectThreadCreateSchema.parse(input), project = this.host.project(projectId);
    if (project.archived || this.options.store.threads().some(t => t.projectId === projectId && t.name === request.name)) throw new Error("Project is archived or thread name is already used");
    await authorize(); check(); const directory = createThreadDirectory(project.directory, request.name), chatId = randomUUID();
    await this.host.createStored({ id: chatId, name: request.title, cwd: directory, ...(model ? { model } : {}) },
      delegation ? { visibility: delegation.visibility, visibilitySetBy: "model" } : {}, directory, effort, check);
    await authorize(); check();
    const thread = this.options.store.createThread(P.projectThreadSchema.parse({ projectId, chatId, name: request.name, goal: request.goal, createdAt: this.host.now() }));
    this.host.changed("bootstrap", "chats");
    // The delegated path performs its attributed handoff after revalidating the caller.
    if (request.goal && !delegation) await this.handoff(chatId, request.goal, request.autostart);
    return thread;
  }
  async moveChatToProject(id: string, projectId: string | null, check: () => void = () => {}) {
    check();
    const row = this.host.require(id), membership = this.options.store.projectForChat(id);
    if (row.kind !== "chat" || row.temporary || this.options.automations.isRunChat(id) || membership?.role === "coordinator") throw new Error("Only lasting regular chats can move projects");
    if ((membership?.project.id ?? null) === projectId) return this.host.metadata(id);
    const project = projectId === null ? undefined : this.host.project(projectId); if (project?.archived) throw new Error("Project is archived");
    const name = slug(row.title), directory = project ? createThreadDirectory(project.directory, name) : undefined;
    this.options.store.moveThread(id, project && directory ? { projectId: project.id, name, directory, goal: row.infos.at(-1)?.description || `Continue ${row.title}` } : null);
    // Next native configure changes cwd for future phases only; no pretend rollback of an
    // in-flight tool's captured filesystem/environment. Existing tools remain scoped.
    const moved = this.host.require(id);
    await configureProduct(this.options.native, id, rowIdentity(moved), { cwd: moved.cwd ?? this.options.paths.workspaceDir }, () => { check(); this.options.lifecycle.assertAdmission(); });
    this.options.trustedDirectories.notifySession(id); this.host.changed("bootstrap", "chats"); return this.host.metadata(id);
  }
  async handoff(id: string, goal: string, start: boolean, check: () => void = () => {}, from?: { chatId: string; title: string }) {
    const row = this.host.require(id), c = await this.options.native.conversation(id);
    const requestId = `handoff-${hash({ id, goal })}`;
    const source: { source?: { chatId: string; title: string } } = from ? { source: { chatId: from.chatId, title: from.title } } : {};
    const data = (extra: Record<string, string>): JsonObject => source.source ? { ...extra, source: source.source } : extra;
    const displayTitle = row.title;
    await admitProduct(this.options.native, c, id, rowIdentity(row), start
      ? { type: "input", content: goal, requestId, entry: { kind: "promi.handoff", data: data({ author: "assistant", displayTitle }) }, whenBusy: "followUp" }
      : { type: "write", requestId, entry: { kind: "promi.handoff", data: data({ author: "assistant", displayTitle, goal }), model: [{ role: "user", content: goal, timestamp: this.host.now() }] } },
      async tx => { this.options.lifecycle.assertAdmission(); if (start) await this.host.assertNativeModel(tx, c.id, id); check(); }, undefined, check);
    // A non-autostart handoff is a passive native context entry. No fake assistant reply.
  }
  private creationPolicy(source: Awaited<ReturnType<ChatServicePorts["source"]>>, requests: readonly ChatCreationRequest[]) {
    const row = source.row, membership = this.options.store.projectForChat(row.id);
    if (source.child && requests.some(r => r.parentChatId !== undefined)) throw new Error("A delegated actor has no independent product chat to parent a sub-thread");
    return chatCreationsRequireApproval({ id: row.id, main: !source.child && this.options.store.profile()?.id === row.id,
      regular: row.kind === "chat", temporary: row.temporary, automation: this.options.automations.isRunChat(row.id),
      ...(!source.child && membership ? { project: { id: membership.project.id, role: membership.role } } : {}),
    }, requests, this.options.store.projects());
  }
  /** Host-only opaque closure. Product bindings own the broker receipt; no model approval flag. */
  async prepareOrganizedChats(actor: NativeProductActor, requests: readonly ChatCreationRequest[], scope: { revalidate(): Promise<void>; assertCurrent(): void }) {
    if (!requests.length || requests.length > 5) throw new Error("Create between one and five chats");
    const frozen: ChatCreationRequest[] = JSON.parse(canonical(requests));
    for (const request of frozen) request.visibility = P.chatVisibilitySchema.parse(request.visibility ?? "background");
    let source = await this.host.source(actor);
    const callingConversation = await this.options.native.engine.conversation(actor.conversationId, bg);
    if (!callingConversation) throw new Error("Native source conversation unavailable");
    const callingAgent = await callingConversation.agent(bg);
    const inherited = callingAgent.model ? { provider: callingAgent.model.provider, id: callingAgent.model.modelId } : undefined;
    for (const request of frozen) {
      if (!request.title.trim() || request.title.length > 120 || request.initialUserMessage.length > 20000 || (request.autostart && !request.initialUserMessage.trim())) throw new Error("Invalid chat creation title or handoff");
      const model = request.model ?? inherited;
      if (!model) throw new Error("Choose a model before delegating a chat");
      this.host.assertSelection(model, request.thinkingLevel ?? callingAgent.thinkingLevel);
    }
    const requiresApproval = this.creationPolicy(source, frozen);
    let used = false;
    return { requiresApproval, requests: structuredClone(frozen.map(request => ({ ...request, model: request.model ?? inherited, thinkingLevel: request.thinkingLevel ?? callingAgent.thinkingLevel }))), commit: async (assertApproval: () => void): Promise<ChatCreationResult[]> => {
    if (used) throw new Error("Creation plan already consumed"); used = true;
    const authorize = async () => {
      await scope.revalidate(); source = await this.host.source(actor);
      if (this.creationPolicy(source, frozen)) assertApproval();
      for (const request of frozen) {
        const model = request.model ?? inherited; if (!model) throw new Error("Creation model unavailable");
        this.host.assertSelection(model, request.thinkingLevel ?? callingAgent.thinkingLevel);
      }
      scope.assertCurrent();
    };
    const results: ChatCreationResult[] = [];
    for (const request of frozen) {
      await authorize(); const model = request.model ?? inherited;
      let id: string;
      const effort = request.thinkingLevel ?? callingAgent.thinkingLevel;
      const visibility = request.visibility ?? "background";
      if (request.projectId) {
        const thread = await this.createThread(request.projectId, {
          name: slug(request.title), title: request.title, goal: request.initialUserMessage, autostart: false,
        }, model, { effort, visibility, authorize, check: scope.assertCurrent });
        id = thread.chatId;
      } else {
        id = await this.host.createStored({
          name: request.title, parentChatId: source.row.id,
          ...(request.parentChatId ? { parentRelation: "subthread" as const } : {}), ...(model ? { model } : {}),
        }, { visibility, visibilitySetBy: "model" }, undefined, effort, scope.assertCurrent);
      }
      await authorize();
      scope.assertCurrent();
      if (request.initialUserMessage) await this.handoff(id, request.initialUserMessage, request.autostart, scope.assertCurrent, { chatId: source.row.id, title: source.row.title });
      const configured = await (await this.options.native.conversation(id)).agent(bg);
      results.push({ chat: this.host.metadata(id), workStatus: request.autostart ? "started" : "primed", ...(model ? { model: `${model.provider}/${model.id}` } : {}), thinkingLevel: configured.thinkingLevel });
    }
    return results;
    } };
  }
  async updateChat(id: string, input: P.ChatUpdate): Promise<StoredSession> {
    const row = this.host.requireMetadataRow(id);
    if (row.kind === "profile") throw new AppError("invalid_request", "Main Chat cannot be organized");
    if (input.visibility !== undefined && (row.surface || row.temporary || this.options.automations.isRunChat(id) || this.options.store.projectForChat(id)?.role === "coordinator")) {
      throw new AppError("invalid_request", "Only lasting chats and project workers have a visibility choice");
    }
    this.options.store.patch(id, {
      ...(input.visibility === undefined ? {} : { visibility: input.visibility, visibilitySetBy: "user" }),
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      ...(input.emoji === undefined ? {} : { emoji: { value: input.emoji, setBy: "user" } }),
      ...(input.snoozedTill === undefined ? {} : { snoozedTill: input.snoozedTill ?? undefined, snoozeSetBy: input.snoozedTill === null ? undefined : "user" }),
    });
    if (input.title !== undefined) {
      this.options.store.patch(id, { userManagedTitle: true });
      this.options.store.appendInfo(id, { title: input.title, description: row.infos.at(-1)?.description ?? "" });
    }
    const newlyArchived = input.archived !== undefined
      ? this.options.store.setArchived(id, input.archived).filter(session => session.archived)
      : [];
    this.host.changed("chats");
    const current = this.host.requireMetadataRow(id);
    if (input.archived === true) await this.stopArchiveTargets(current, newlyArchived);
    return current;
  }
  private async stopArchiveTargets(current: StoredSession, newlyArchived: StoredSession[], callerChatId?: string) {
    // Include the explicit target even when a retry didn't change its archived flag.
    const targets = new Map(newlyArchived.map(chat => [chat.id, chat]));
    targets.set(current.id, current);
    await this.host.stopArchivedChats([...targets.values()], callerChatId);
  }
  async setProjectArchived(id: string, archived: boolean): Promise<P.Project> {
    const project = this.options.store.setProjectArchived(id, archived);
    if (!project) throw new AppError("not_found", "Unknown project");
    this.host.changed("bootstrap");
    if (archived) {
      const memberIds = new Set([
        project.coordinatorChatId,
        ...this.options.store.threads().filter(thread => thread.projectId === id).map(thread => thread.chatId),
      ]);
      const targets = [...memberIds]
        .map(chatId => this.options.store.get(chatId))
        .filter((chat): chat is StoredSession => chat !== undefined);
      await this.host.stopArchivedChats(targets);
    }
    return project;
  }
  async updateOrganization(actor: NativeProductActor, id: string, changes: ChatOrganizationChanges, check: () => void = () => {}) {
    const source = await this.host.source(actor);
    check();
    if (changes.visibility !== undefined) {
      const target = this.host.require(id), membership = this.options.store.projectForChat(id);
      if (source.child || target.kind !== "chat" || target.temporary || this.options.automations.isRunChat(id) || membership?.role === "coordinator" ||
          target.visibilitySetBy !== "model" || target.pinned) {
        throw new Error("Only unpinned delegated threads without a human visibility choice can be changed by Promi");
      }
      if (source.row.id !== id && source.row.id !== this.options.store.profile()?.id) {
        const owns = membership ? !membership.project.archived && membership.project.coordinatorChatId === source.row.id
          : target.parentChatId === source.row.id && !this.options.store.projectForChat(source.row.id);
        if (!owns || source.row.temporary || this.options.automations.isRunChat(source.row.id) || Object.keys(changes).length !== 1) {
          throw new Error("Only the parent or project coordinator can change their delegated thread’s visibility");
        }
      }
      if (changes.projectId !== undefined) throw new Error("Move a thread separately from changing visibility");
    }
    if (changes.projectId !== undefined) await this.moveChatToProject(id, changes.projectId, check);
    check();
    const row = this.host.requireMetadataRow(id);
    if (row.kind !== "chat" || row.temporary) throw new Error("This chat cannot be organized");
    if (row.surface && (source.child || source.row.id !== this.options.store.profile()?.id)) {
      throw new Error("Only Main Chat may organize a plugin page");
    }
    const userSnoozed = row.snoozeSetBy === "user" && (row.snoozedTill ?? 0) > this.host.now();
    this.options.store.patch(id, {
      ...(changes.visibility === undefined ? {} : { visibility: changes.visibility, visibilitySetBy: "model" }),
      ...(changes.emoji !== undefined && row.emoji?.setBy !== "user" ? { emoji: P.chatEmojiSchema.parse({ value: changes.emoji, setBy: "model" }) } : {}),
      ...(changes.snoozedTill !== undefined && !userSnoozed ? { snoozedTill: changes.snoozedTill ?? undefined, snoozeSetBy: changes.snoozedTill === null ? undefined : "model" as const } : {}),
    });
    if (changes.title !== undefined || changes.description !== undefined) this.options.store.appendModelInfo(id, { title: changes.title ?? row.title, description: changes.description ?? row.infos.at(-1)?.description ?? "" });
    const newlyArchived = changes.archived !== undefined
      ? this.options.store.setArchived(id, changes.archived).filter(session => session.archived)
      : [];
    this.host.changed("chats");
    if (changes.archived === true) await this.stopArchiveTargets(this.host.requireMetadataRow(id), newlyArchived, source.row.id);
    return this.host.metadata(id);
  }
}
