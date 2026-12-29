import { statSync } from "node:fs";
import * as P from "@promi/protocol";
import { PluginMutationBusy, RejectedLocalPluginCopy } from "../plugins/manager.js";
import type { Cursor } from "@promi/runtime/native";
import { bg } from "./state.js";
import { z } from "zod";
import { snippetAround, type NativePromiService, type NativeProductActor } from "../../chats/service.js";
import type { NativeSubagents } from "../subagents/subagents.js";
import type { SessionStore } from "../../chats/session-store.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import type { ProductConfigStore } from "../../config/store.js";
import { parseChatModelRef, type NativeModelSettings } from "../../models/settings.js";
import type { AutomationManager } from "../../../features/automations/manager.js";
import { validateTrigger } from "../../../features/automations/manager.js";
import { validateManualInputArguments, validateManualInputSchema } from "../../../features/automations/input.js";
import type { AppStateService } from "../../state/app-state.js";
import { canonicalReviewDirectory } from "../../../features/review/diff.js";
import { isProductJson, productObject } from "./data.js";
import { createNativeProductTools, NATIVE_PRODUCT_TOOL_NAMES, type NativeProductOptions, type ProductOwnership } from "./tools.js";
import type { ProductCall, ProductPlan, ProductConfirmation, ProductDomains, ProductJson, ProductObject, CreationInput } from "./tool-contracts.js";
import { authorizePluginKey } from "./plugin-key-approval.js";
import { NativeProductConfigOwner } from "./config-owner.js";
import { projectWorkers } from "./project-workers.js";
import { NativeProductApprovalPlans } from "./approval-plans.js";
import { chatApprovedPluginCode } from "../plugins/code-consent.js";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";

/** These are deliberately absent from the installed registry, not advertised stubs.
 * NativePluginManager.update/lifecycle publication currently drains its own caller.
 * Its CURRENT credentialBinding cannot approve a prospective destination.
 */
export const PENDING_NATIVE_PRODUCT_TOOLS: readonly string[] = [];
const pending = new Set<string>(PENDING_NATIVE_PRODUCT_TOOLS);
const unavailable = async (): Promise<never> => { throw new Error("Native product owner is not installed for this operation"); };
function json(value: unknown): ProductJson {
  // Product DTOs have optional undefined members; normalize only JSON serialization, never
  // validation inputs, runtime IDs, schemas, authority, or secret-bearing provider results.
  const result: unknown = JSON.parse(JSON.stringify(value));
  if (!isProductJson(result)) throw new Error("Product owner returned non-JSON data");
  return result;
}
const page = z.object({ offset: z.number().int().min(0).max(1000000).default(0), limit: z.number().int().min(1).max(100).default(20) });
const id = z.string().min(1).max(256);
const readRequest = z.object({
  operation: z.enum(["list", "search", "read"]), query: z.string().min(1).max(1000).optional(), conversation_id: id.optional(),
  conversation_ids: z.array(id).min(1).max(100).optional(),
  include_archived: z.boolean().optional(), ...page.shape,
}).strict();
const organization = z.object({
  chat_id: id.optional(), title: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(), emoji: z.string().max(32).optional(),
  archived: z.boolean().optional(), visibility: P.chatVisibilitySchema.optional(),
  projectId: id.nullable().optional(), snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  snoozeForSeconds: z.number().int().min(60).max(31536000).optional(),
}).strict();

export interface NativeProductBindingsOptions {
  service: NativePromiService;
  subscriptions?: import("../../subscriptions/manager.js").Subscriptions;
  store: SessionStore;
  interactions: InteractionBroker;
  config: ProductConfigStore;
  modelSettings: NativeModelSettings;
  automations: AutomationManager;
  appState: AppStateService;
  home: string;
  /** Composite private authority owner supplied by its separate implementation. It MUST reread
   * actual graph/product/source/policy epochs and provide a synchronous epoch guard. No fallback. */
  ownership: ProductOwnership;
  /** EXACT instance installed as Harness.beginModelOperation. No local replacement/fallback. */
  privateAuthority: NativePrivateAuthority;
  enabled: NativeProductOptions["enabled"];
  /** Host-owned v1 subset: unsupported tools are absent, not advertised stubs. */
  supportedTools?: readonly string[];
  classifierAllowed: NativeProductOptions["classifierAllowed"];
  /** Lets threads read/search open the calling chat's subagents by name. */
  subagents?: () => NativeSubagents | undefined;
  hasTemporaryServer?(chatId: string): boolean;
  /** Stops every running Bash command after a change to folder access, the sandbox or credentials. */
  abortBash?: () => void;
}

/** Actual store/domain bindings. Construct once alongside the service, never per model ID.
 * Only bindCall (called from the real execute callback) can install the private actor association.
 */
export class NativeProductBindings {
  private readonly actors = new WeakMap<ProductCall, NativeProductActor>();
  private readonly approvals: NativeProductApprovalPlans;
  private readonly configOwner: NativeProductConfigOwner;
  readonly domains: ProductDomains;
  constructor(private readonly o: NativeProductBindingsOptions) {
    this.configOwner = new NativeProductConfigOwner(o);
    this.approvals = new NativeProductApprovalPlans(o.interactions, call => {
      this.actor(call);
      this.row(call);
    });
    this.domains = {
      subscriptions: async (call, input) => {
        if (!o.subscriptions) return unavailable();
        await this.current(call);
        return json(o.subscriptions.request(call.principal.chatId, input, () => call.assertCurrent()));
      },
      ui: {
        inspect: async (call, input) => {
          await this.current(call);
          return productObject(o.service.inspectPromiUi(call.principal.chatId, input));
        },
        questions: async (call, questions, title) => {
          await this.current(call);
          const result = await o.interactions.request({ kind: "ui", sessionId: call.principal.chatId,
            toolCallId: call.callId, presentation: { kind: "questions", questions, ...(title ? { title } : {}) } }, call.signal);
          await this.current(call);
          return result.status === "cancelled" ? { status: "cancelled" } : { status: "answered", value: result.value };
        },
      },
      vault: {
        authorizePlugin: (call, input) => authorizePluginKey(o, call, input, () => this.current(call)),
        request: async (call, input) => {
          await this.current(call);
          const result = await o.service.requestVaultInput(call.principal.chatId, input, call.signal, {
            revalidate: () => this.current(call), assertCurrent: () => call.assertCurrent(),
          });
          await this.current(call); return result;
        },
      },
      threads: {
        read: (call, input) => this.read(call, input),
        workers: async (call, operation, ids, offset) => {
          await this.current(call);
          return json(await projectWorkers(o, this.approvals, call, operation, ids, offset));
        },
        prepareCreate: (call, inputs) => this.prepareCreate(call, inputs),
        update: async (call, inputs) => {
          // Validate the entire batch before mutating its first item. No best-effort parse.
          const requests = inputs.map(input => organization.parse(input));
          const results: ProductJson[] = [];
          for (const input of requests) {
            await this.current(call);
            if (input.snoozedUntil !== undefined && input.snoozeForSeconds !== undefined) throw new Error("Choose one snooze form");
            const { chat_id, snoozedUntil, snoozeForSeconds, ...changes } = input;
            const snoozedTill = snoozedUntil === null ? null : snoozedUntil !== undefined ? Date.parse(snoozedUntil)
              : snoozeForSeconds !== undefined ? Date.now() + snoozeForSeconds * 1000 : undefined;
            const { tags: _legacyTags, ...updated } = await o.service.updateOrganization(this.actor(call), chat_id ?? call.principal.chatId,
              { ...changes, ...(snoozedTill === undefined ? {} : { snoozedTill }) }, () => call.assertCurrent());
            results.push(json(updated));
          }
          return { chats: results };
        },
        describe: async (call, chatId) => {
          await this.current(call);
          const row = this.o.store.productMetadataFor(chatId); if (!row) throw new Error("Unknown thread");
          const { resources = [], tags: _legacyTags, ...thread } = row;
          return json({ thread, links: [...resources] });
        },
      },
      notifications: { deliver: async (call, input) => {
        await this.current(call); return o.service.notify(this.actor(call), input, () => call.assertCurrent());
      } },
      links: {
        read: async call => { await this.current(call); return [...this.row(call).resources]; },
        set: async (call, links) => {
          const parsed = P.chatResourceListSchema.parse(links);
          await this.current(call); call.assertCurrent(); o.service.setChatResources(call.principal.chatId, parsed);
          return [...this.row(call).resources];
        },
      },
      present: async (call, input) => {
        await this.current(call);
        let item = P.presentItemSchema.parse(input);
        if (item.kind === "local_review") item = { kind: "local_review", config: { repoPath: canonicalReviewDirectory(item.config.repoPath, o.home) } };
        else if (statSync(item.config.path, { throwIfNoEntry: false })?.isDirectory()) {
          item = { kind: "local_review", config: { repoPath: canonicalReviewDirectory(item.config.path, o.home) } };
        }
        call.assertCurrent(); const shown = o.appState.presentItem(call.principal.chatId, item);
        return { id: shown.id, kind: shown.item.kind };
      },
      config: {
        read: (call, input) => this.configOwner.read(call, input),
        prepare: async (call, input) => {
          await this.current(call);
          const prepared = await this.configOwner.prepare(call, input);
          return this.approvals.prepare(call, prepared.confirmation, () => prepared.commit(call));
        },
      },
      plugins: {
        inspect: async call => { await this.current(call); return json(await o.service.runPluginLifecycle({ action: "inspect" })); },
        diagnostics: async (call, filters) => {
          await this.current(call);
          if (call.principal.role !== "main" || !call.principal.interactive || call.principal.automation) throw new Error("Plugin diagnostics are available in Promi’s Main Chat only");
          return json({ events: o.store.pluginDiagnostics.recent(filters), newestFirst: true });
        },
        scaffold: async (call, input) => { await this.current(call); return json(o.service.scaffoldChatPlugin(call.principal.chatId, input)); },
        prepare: async (call, source) => { await this.current(call); return json(await o.service.prepareChatPlugin(call.principal.chatId, source)); },
        prepareChange: async (call, input) => {
          await this.current(call);
          const target = o.service.pluginLoadTarget(input.plugin, input.action);
          const loads = input.action !== "remove";
          if (!target) throw new Error(input.action === "activate"
            ? `Nothing of ${input.plugin} is waiting to be activated; prepare it first` : `${input.plugin} has no copy to ${input.action}`);
          const title = { activate: "Load this plugin's code?", rollback: "Go back to this plugin's previous code?", restore: "Turn this plugin back on?", remove: "Turn this plugin off?" }[input.action];
          const confirmation = Object.freeze({ title,
            message: loads
              ? `${input.plugin} can run local code with your account's access. Only this copy is approved. Page and tool permissions stay separate.`
              : `Browser-only plugins turn off without waiting; other plugins wait for active work to finish. You can restore ${input.plugin} later with its saved data.`,
            details: Object.freeze({ label: loads ? "Exact code" : "Plugin", format: "json" as const,
              content: JSON.stringify({ plugin: input.plugin, action: input.action, copy: target.id, digest: target.digest, ...(target.version ? { version: target.version } : {}) }, null, 2) }) });
          return this.approvals.prepare(call, confirmation, async () => {
            const again = o.service.pluginLoadTarget(input.plugin, input.action);
            if (again?.id !== target.id || again.digest !== target.digest) throw new Error(`${input.plugin} changed during approval; ask again`);
            const name = target.name;
            // The publication may need this tool’s turn to finish, so do not await it here.
            o.service.queueChatChange(call.principal.chatId, name, async () => {
              try {
                const run = () => o.service.runPluginLifecycle({ action: input.action, plugin: input.plugin }, target);
                const result = await (loads ? chatApprovedPluginCode.run({ plugin: input.plugin, digest: target.digest, used: false }, run) : run());
                if (!("title" in result)) throw new Error("Missing plugin result");
                return { title: result.title, content: result.message };
              } catch (error) {
                if (error instanceof RejectedLocalPluginCopy) return { title: `Couldn't load ${name}`, content: error.message };
                if (error instanceof PluginMutationBusy) return { title: `${name} wasn't changed`, content: "Another plugin change was applying. This request did not change the plugin." };
                throw error;
              }
            }, { operation: input.action, plugin: input.plugin, copy: target.id });
            return json({
              status: "approved", plugin: input.plugin, action: input.action,
              message: "Approved and pending. Promi queues plugin changes and applies them in order when safe. Promi will show progress here and wake this chat to review the result. For now, report it as pending.",
            });
          });
        },
      },
      automations: {
        read: (call, input) => this.readAutomations(call, input),
        prepareWrite: (call, input) => this.prepareAutomation(call, input),
        prepareTrigger: async (call, input) => {
          await this.current(call);
          const definition = o.automations.get(input.id); if (!definition) throw new Error("Unknown automation");
          const args = input.arguments === undefined ? undefined : structuredClone(input.arguments);
          validateManualInputArguments(definition, args);
          return this.approvals.prepare(call, this.confirmation("Run this automation?", { definition, arguments: args }), async () => {
            this.executionModel(definition.model, definition.thinkingLevel);
            const run = o.automations.runNow(definition.id, definition.revision, args, call.principal.chatId);
            if (!run) throw new Error("Automation no longer exists");
            return json({ triggered: true, run });
          });
        },
      },
    };
  }
  extension() {
    return createNativeProductTools({ domains: this.domains, ownership: this.o.ownership,
      enabled: (name, principal) => !pending.has(name) && this.o.enabled(name, principal),
      classifierAllowed: this.o.classifierAllowed,
      excludeTools: [...pending, ...NATIVE_PRODUCT_TOOL_NAMES.filter(name => this.o.supportedTools !== undefined && !this.o.supportedTools.includes(name))],
      bindCall: async (call, api, context) => {
        const actor = await this.o.service.actor(api, context);
        const identity = await this.o.service.native.publicIdentity(api.conversationId);
        if (!identity || actor.taskId !== call.principal.taskId || actor.conversationId !== call.principal.conversationId || identity.publicId !== call.principal.chatId) throw new Error("Native caller changed");
        if (identity.child !== (call.principal.role === "subagent")) throw new Error("A native child cannot inherit its root's product role");
        // Native's posthook assertFresh/assertCurrent now retains the ORIGINAL call proof.
        // A later resolver or retry can never renew this task after source revocation.
        const retained = this.o.privateAuthority.retainSource(api.taskId, "promi.product.bound-call", ownerSignal => ({
          signal: AbortSignal.any([ownerSignal, call.signal]),
          assertCurrent: () => { ownerSignal.throwIfAborted(); call.assertCurrent(); },
          assertFresh: async () => { ownerSignal.throwIfAborted(); await call.revalidate(); ownerSignal.throwIfAborted(); call.assertCurrent(); },
          dispose() {},
        }));
        retained.assertCurrent();
        this.actors.set(call, actor);
      },
    });
  }
  private actor(call: ProductCall) { const actor = this.actors.get(call); if (!actor) throw new Error("No actual native call binding"); return actor; }
  private async current(call: ProductCall) { this.actor(call); await call.revalidate(); call.assertCurrent(); this.row(call); }
  private row(call: ProductCall) { const row = this.o.store.get(call.principal.chatId); if (!row) throw new Error("Owning chat was deleted"); return row; }
  private confirmation(title: string, value: unknown): ProductConfirmation {
    return Object.freeze({ title, message: "Review the exact proposed operation. Approval is for this operation once only.",
      details: Object.freeze({ label: "Exact operation", content: JSON.stringify(value, null, 2), format: "json" as const }) });
  }
  private async prepareCreate(call: ProductCall, inputs: CreationInput[]) {
    await this.current(call);
    const requests = inputs.map(input => {
      const { initial_user_message, model, ...rest } = input;
      return { ...structuredClone(rest), title: input.title.trim(),
        initialUserMessage: initial_user_message, ...(model === undefined ? {} : { model: parseModel(model) }) };
    });
    const plan = await this.o.service.prepareOrganizedChats(this.actor(call), requests, {
      revalidate: () => this.current(call), assertCurrent: () => call.assertCurrent(),
    });
    // Only the storage-resolved policy can exempt this batch. The service checks it
    // again at each boundary, including before handoff or starting a model.
    const confirmation = plan.requiresApproval === false ? null : this.confirmation("Create these chats?", plan.requests);
    if (confirmation && (!call.principal.interactive || call.principal.automation || call.principal.role === "subagent")) {
      throw new Error("Starting this thread needs a person to approve it");
    }
    return this.approvals.prepare(call, confirmation, async assertApproval => {
      const result = await plan.commit(assertApproval ?? (() => { throw new Error("Creation now requires fresh approval"); }));
      return json({ chats: result.map(({ chat: { tags: _legacyTags, ...chat }, ...outcome }) => ({ ...outcome, chat })) });
    });
  }
  private async read(call: ProductCall, input: ProductObject): Promise<ProductJson> {
    await this.current(call); const request = readRequest.parse(input);
    // A missing or unlinked page ID must not fall through to a subagent lookup.
    const subagents = request.conversation_id && !request.conversation_id.startsWith("v:") &&
      !this.o.store.get(request.conversation_id) ? this.o.subagents?.() : undefined;
    if (subagents && request.conversation_id && request.operation !== "list") return json(await this.readSubagent(call, subagents, request.conversation_id, request));
    if (request.operation === "read") {
      if (!request.conversation_id) throw new Error("read needs conversation_id");
      return json(await this.o.service.readMessages(this.actor(call), request.conversation_id, request.offset, request.limit));
    }
    if (request.operation === "search") {
      if (!request.query) throw new Error("search needs query");
      const results = await this.o.service.searchChats(request.query, request.conversation_id ? [request.conversation_id] : undefined, { archived: request.include_archived === true, withinThread: request.conversation_id !== undefined, agentContext: true });
      return json({ results: results.slice(request.offset, request.offset + request.limit), total: results.length });
    }
    const summary = (row: P.ChatMetadata) => ({ id: row.id, title: row.title, description: row.description ?? "",
      ...(row.surface ? { surface: row.surface } : {}),
      archived: row.archived, updatedAt: row.updatedAt, ...(row.visibility ? { visibility: row.visibility, visibilitySetBy: row.visibilitySetBy } : {}) });
    if (request.conversation_ids) {
      // Specific threads by id; unknown ids are reported rather than failing the call.
      const byId = new Map(this.o.store.productMetadata().filter(row => row.kind === "chat").map(row => [row.id, row]));
      const found = request.conversation_ids.flatMap(chatId => { const row = byId.get(chatId); return row ? [row] : []; });
      return json({ threads: found.map(row => ({ ...summary(row), ...(row.emoji ? { emoji: row.emoji } : {}) })),
        missing: request.conversation_ids.filter(chatId => !byId.has(chatId)) });
    }
    const rows = this.o.store.productMetadata().filter(row => row.kind === "chat" && (request.include_archived || !row.archived));
    const ranked = request.query ? rankThreads(rows, request.query) : [...rows].sort((a, b) => b.updatedAt - a.updatedAt);
    const pageRows = ranked.slice(request.offset, request.offset + request.limit);
    return json({ threads: pageRows.map(summary),
      total: ranked.length, nextOffset: request.offset + pageRows.length < ranked.length ? request.offset + pageRows.length : null });
  }
  /** A subagent's history, newest first, including its tool calls and results. */
  private async readSubagent(call: ProductCall, subagents: NativeSubagents, id: string, request: { operation: string; query?: string | undefined; offset: number; limit: number }) {
    const parent = (await this.o.service.native.conversation(call.principal.chatId)).id;
    const { messages, ...about } = await subagents.threadMessages(parent, id);
    if (request.operation === "search") {
      const terms = (request.query ?? "").toLocaleLowerCase().split(/\s+/u).filter(Boolean);
      if (!terms.length) throw new Error("search needs query");
      const results: { messageId: string; role: string; snippet: string; timestamp: number }[] = [];
      for await (const message of messages) {
        const lower = message.text.toLocaleLowerCase();
        if (terms.every(term => lower.includes(term))) results.push({ messageId: message.id, role: message.role, snippet: snippetAround(message.text, terms[0]!), timestamp: message.timestamp });
        if (results.length === 100) break;
      }
      return { ...about, results: results.slice(request.offset, request.offset + request.limit), total: results.length };
    }
    const page: { id: string; role: string; text: string; timestamp: number }[] = [];
    let skipped = 0, bytes = 0, more = false;
    for await (const message of messages) {
      if (skipped++ < request.offset) continue;
      if (page.length === request.limit || bytes + Buffer.byteLength(message.text) > 256 * 1024) { more = true; break; }
      page.push(message); bytes += Buffer.byteLength(message.text);
    }
    return { ...about, messages: page.reverse(), nextOffset: more ? request.offset + page.length : null, order: "newest-page-chronological" };
  }
  private async readAutomations(call: ProductCall, input: ProductObject) {
    await this.current(call);
    const request = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("list"), query: z.string().default(""), ...page.shape }),
      z.object({ kind: z.literal("definition"), id }), z.object({ kind: z.literal("history"), id, ...page.shape }),
    ]).parse(input);
    if (request.kind === "definition") { const definition = this.o.automations.get(request.id); if (!definition) throw new Error("Unknown automation"); return json({ automation: definition }); }
    const limit = Math.min(request.limit, 50), rows = request.kind === "list"
      ? this.o.automations.listPage(request.query, limit + 1, request.offset)
      : this.o.automations.history(request.id, limit + 1, request.offset);
    return json({ results: rows.slice(0, limit), nextOffset: rows.length > limit ? request.offset + limit : null,
      defaultTimezone: this.o.config.snapshot().value.timezone });
  }
  private executionModel(model?: P.ModelRef, effort?: P.ThinkingLevel) {
    if (!model) throw new Error("Automation needs an explicit model");
    if (!this.o.modelSettings.canUseChatModel(model, effort)) throw new Error("Automation model or effort unavailable");
  }
  private async prepareAutomation(call: ProductCall, input: ProductObject): Promise<ProductPlan> {
    await this.current(call);
    if (this.o.automations.isRunChat(call.principal.chatId)) throw new Error("Automation runs cannot manage definitions");
    const kind = z.enum(["create", "update", "delete"]).parse(input.kind);
    const definition = kind === "create" ? undefined : this.o.automations.get(id.parse(input.id));
    const revision = kind === "create" ? undefined : z.number().int().positive().parse(input.revision);
    if (kind !== "create" && (!definition || definition.revision !== revision)) throw new Error("Automation revision changed");
    if (kind === "delete") {
      if (!definition || revision === undefined) throw new Error("Automation unavailable");
      return this.approvals.prepare(call, this.confirmation("Delete this automation?", { definition, revision }), async () => {
        if (this.o.automations.isRunChat(call.principal.chatId)) throw new Error("Automation source role changed");
        if (!this.o.automations.delete(definition.id, revision)) throw new Error("Automation unavailable");
        return { written: true, deleted: true };
      });
    }
    const raw = kind === "create" ? input.automation : input.changes;
    const value = z.record(z.string(), z.unknown()).parse(structuredClone(raw));
    {
      const agent = await this.o.service.native.conversation(call.principal.chatId).then(c => c.agent(bg));
      if (value.model === undefined && kind === "create") value.model = agent.model && { provider: agent.model.provider, id: agent.model.modelId };
      if (value.thinkingLevel === undefined && kind === "create") value.thinkingLevel = agent.thinkingLevel;
      if (value.trigger && typeof value.trigger === "object" && "kind" in value.trigger && value.trigger.kind === "schedule") {
        const trigger = z.object({ kind: z.literal("schedule"), cron: z.string(), timezone: z.string().optional() }).parse(value.trigger);
        const timezone = trigger.timezone ?? (definition?.trigger.kind === "schedule" ? definition.trigger.timezone : this.o.config.snapshot().value.timezone);
        if (!timezone) throw new Error("Choose an explicit or saved timezone");
        value.trigger = { ...trigger, timezone };
      }
    }
    const parsed = kind === "create" ? P.automationCreateSchema.parse(value) : P.automationUpdateSchema.parse(value);
    const trigger = parsed.trigger ?? definition?.trigger;
    if (trigger) {
      validateTrigger(trigger);
      validateManualInputSchema(parsed.inputSchema === null ? undefined : parsed.inputSchema ?? definition?.inputSchema, trigger);
    }
    const model = parsed.model ?? definition?.model, effort = parsed.thinkingLevel ?? definition?.thinkingLevel;
    this.executionModel(model, effort);
    return this.approvals.prepare(call, this.confirmation("Approve this automation change?", { kind, id: definition?.id, revision, value: parsed }), async () => {
      if (this.o.automations.isRunChat(call.principal.chatId)) throw new Error("Automation source role changed");
      this.executionModel(model, effort);
      if (kind === "create") return json({ written: true, automation: this.o.automations.create(P.automationCreateSchema.parse(parsed)) });
      if (!definition || revision === undefined) throw new Error("Automation unavailable");
      const updated = this.o.automations.update(definition.id, P.automationUpdateSchema.parse(parsed), revision);
      if (!updated) throw new Error("Automation unavailable"); return json({ written: true, automation: updated });
    });
  }
}
function parseModel(value: string): P.ModelRef {
  const ref = parseChatModelRef(value);
  if (!ref) throw new Error("Expected provider/model");
  return ref;
}

/** BM25 over title (weighted), latest description. Exact title words win ties. */
function rankThreads<T extends { title: string; description?: string; updatedAt: number }>(rows: readonly T[], query: string): T[] {
  const words = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const terms = [...new Set(words(query))]; if (!terms.length) return [...rows];
  const docs = rows.map(row => [...words(row.title), ...words(row.title), ...words(row.description ?? "")]);
  const average = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  const df = new Map(terms.map(t => [t, docs.filter(d => d.includes(t)).length]));
  const scored = rows.map((row, i) => {
    const doc = docs[i] ?? []; let score = 0;
    for (const t of terms) {
      const tf = doc.filter(w => w === t).length; if (!tf) continue;
      const n = df.get(t) ?? 0, idf = Math.log(1 + (rows.length - n + 0.5) / (n + 0.5));
      score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * doc.length / Math.max(1, average)));
    }
    return { row, score };
  });
  return scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score || b.row.updatedAt - a.row.updatedAt).map(s => s.row);
}
