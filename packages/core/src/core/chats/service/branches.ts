import { randomUUID } from "node:crypto";
import * as P from "@promi/protocol";
import { AgentDoc, type Cursor, type EntryRecord } from "@promi/runtime/native";
import { interruptNativeWaits } from "../../scheduling/wait-tools.js";
import { bg, admitProduct, forkProduct, hash, ready, rowIdentity } from "../../system/product-tools/state.js";
import { createThreadDirectory } from "../project-files.js";
import { retainedNativeInput } from "../retained-input.js";
import { content, prefix, slug } from "./chat-values.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatServicePorts } from "./ports.js";

type BranchHost = Pick<ChatServicePorts, "require" | "now" | "changed" | "assertSelection" | "assertNativeModel" | "retireObservation" | "reconcileRow"> & {
  handoff(id: string, goal: string, start: boolean): Promise<void>;
};

export class ChatBranches {
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: BranchHost) {}
  async rewindSession(id: string, messageId: string, retainImages = false): Promise<string | P.ConversationRewindResult> {
    // The lease keeps a plugin publication from rebinding the branch this replaces.
    const { input } = await this.options.lifecycle.fresh(() => this.branchBefore(id, messageId, undefined, retainImages), "rewind conversation");
    return retainImages ? { ...input, ...(input.images.length ? { attachmentNotice: "Retained exact stored image bytes and MIME. Original filenames, paths and composer metadata were not stored and cannot be recovered." } : {}) } : input.text;
  }
  async replaySession(id: string, messageId: string, model: P.ModelRef) {
    return this.options.lifecycle.fresh(() => this.replayBranch(id, messageId, model), "replay conversation");
  }
  private async replayBranch(id: string, messageId: string, model: P.ModelRef) {
    const { input, conversation, identity, authorize, selected } = await this.branchBefore(id, messageId, model, true);
    // Bind admission to the actual returned branch, never resolve the public ID again.
    // This is a fresh input, not a re-execution of the old task or a transport retry.
    await admitProduct(this.options.native, conversation, id, identity, { type: "input", content: content(input), requestId: randomUUID() },
      async tx => {
        authorize();
        const actual = (await tx.doc(AgentDoc, conversation.id)).model;
        if (actual?.provider !== selected.provider || actual.modelId !== selected.id) throw new Error("Replay branch model changed before admission; inspect the branch before retrying");
        await this.host.assertNativeModel(tx, conversation.id, id);
      },
      tx => this.options.notifications.consume(tx, conversation.id), authorize);
    await interruptNativeWaits(this.options.native.engine, conversation.id);
    this.options.store.patch(id, { updatedAt: this.host.now(), lastMessageAt: this.host.now() }); this.host.changed("chats");
  }
  private async branchBefore(id: string, messageId: string, model?: P.ModelRef, retainImages = false) {
    this.options.lifecycle.assertAdmission();
    const row = this.host.require(id), identity = rowIdentity(row);
    let roleEpoch = this.options.store.productRoleEpoch(id);
    const c = await this.options.native.conversation(id), history: EntryRecord[] = [];
    await c.commit(tx => ready(tx, c.id, id, identity).then(() => {}), bg);
    const latest = await c.entries({ order: "descending" }, 1, undefined, bg), head = latest.items[0]?.id;
    let cursor: Cursor | undefined, target: EntryRecord | undefined;
    do { const page = await c.entries({ order: "ascending" }, 200, cursor, bg); for (const entry of page.items) { if (`d-${entry.id}-0` === messageId) { target = entry; break; } history.push(entry); } if (target) break; cursor = page.next; } while (cursor);
    const input = retainedNativeInput(target);
    if (input.images.length && !retainImages) throw new Error("This turn has retained images. Use attachment-aware rewind (retainImages: true); no branch was changed");
    const agent = await c.agent(bg);
    const selected = model ?? { provider: agent.model?.provider ?? "", id: agent.model?.modelId ?? "" };
    // Replaying with another model keeps the chat's effort when that model supports it, else the nearest one it does.
    if (model) this.host.assertSelection(selected);
    const thinkingLevel = model && agent.thinkingLevel !== undefined
      ? this.options.modelSettings.compatibleThinkingLevel(selected.provider, selected.id, agent.thinkingLevel)
      : agent.thinkingLevel;
    const authorize = () => {
      this.options.lifecycle.assertAdmission();
      if (rowIdentity(this.host.require(id)) !== identity || this.options.store.productRoleEpoch(id) !== roleEpoch) throw new Error("Original product identity changed");
      this.host.assertSelection(selected, thinkingLevel);
      if (input.images.length) {
        if (!this.options.modelSettings.supportsImageInput(selected.provider, selected.id)) throw new Error("Selected model cannot accept retained images; no fallback was selected");
      }
    };
    authorize();
    const previous = history.at(-1)?.id;
    const conversation = await forkProduct(this.options.native, id, identity, { publicId: id, rowIdentity: identity, creation: hash({ id, messageId, previous: previous ?? null }), at: previous, replace: true, original: { id: c.id, head }, authorize,
      change: { ...this.options.pluginAgentChange?.({ provider: selected.provider, modelId: selected.id }), ...(previous !== undefined ? { modelTools: undefined } : {}), cwd: row.cwd ?? this.options.paths.workspaceDir, model: { provider: selected.provider, modelId: selected.id }, thinkingLevel },
    });
    authorize();
    roleEpoch = this.options.store.setModelRefAtRoleEpoch(id, roleEpoch, `${selected.provider}/${selected.id}`);
    await this.host.retireObservation(id); await this.host.reconcileRow(id, authorize);
    await this.options.notifications.retire(c.id);
    authorize(); return { input, conversation, identity, authorize, selected };
  }
  async forkChat(id: string, message: string) {
    const row = this.host.require(id); if (row.kind !== "chat") throw new Error("Main Chat cannot be forked");
    const source = await this.options.native.conversation(id);
    await source.commit(tx => ready(tx, source.id, id, rowIdentity(row)).then(() => {}), bg);
    const latest = await source.entries({ order: "descending" }, 1, undefined, bg), at = latest.items[0]?.id; if (!at) throw new Error("Empty conversation cannot be forked");
    const membership = this.options.store.projectForChat(id), targetId = randomUUID(), number = this.options.store.reserveForkNumber(id), title = prefix(`${row.title} Fork #${number}`, 120), name = slug(title);
    const cwd = membership ? createThreadDirectory(membership.project.directory, name) : row.cwd ?? this.options.paths.workspaceDir;
    const now = this.host.now(), target = { id: targetId, kind: "chat" as const, createdAt: now }, agent = await source.agent(bg);
    await forkProduct(this.options.native, id, rowIdentity(row), { publicId: targetId, rowIdentity: rowIdentity(target), creation: hash({ id: targetId, source: id, at }), at, change: { ...this.options.pluginAgentChange?.(agent.model), modelTools: undefined, cwd, ...(agent.model ? { model: agent.model } : {}), thinkingLevel: agent.thinkingLevel } });
    this.options.store.upsert({ ...row, visibility: undefined, visibilitySetBy: undefined, id: targetId, sessionFile: "", kind: "chat", cwd, title, createdAt: now, updatedAt: now, parentChatId: id, parentRelation: !membership && !row.temporary && !this.options.automations.isRunChat(id) ? "fork" : undefined, infos: [], lastCompletedAt: undefined, lastViewedAt: now, unreadCount: undefined, firstUnreadAt: undefined, trustedDirectories: membership ? [{ path: cwd, access: "read-write" }] : row.trustedDirectories });
    if (membership) this.options.store.createThread(P.projectThreadSchema.parse({ projectId: membership.project.id, chatId: targetId, name, goal: message, createdAt: now }));
    await this.host.reconcileRow(targetId); if (message) await this.host.handoff(targetId, message, true); this.host.changed("bootstrap", "chats"); return { id: targetId, title };
  }
}
