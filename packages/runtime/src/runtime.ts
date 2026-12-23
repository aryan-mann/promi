import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { randomUUID } from "node:crypto";
import {
  configure, createRegistry, defineDoc, Harness, InboxDoc, LiveDoc, type AgentChange, type Conversation,
  type ConversationId, type Extension, type HarnessOptions, type SubmissionDraft, type Tx,
} from "@earendil-works/pi-durable";
import { admit } from "./admissions";
import { IndexedLegacy, MAX_INDEXED_SOURCE_BYTES } from "./history-indexed";
import { assertLegacySealed, importLegacyBatch, LegacyImport, legacyDestinationCwdSchema, MAX_SOURCE_BYTES, type LegacySourceIdentity } from "./history";
import { cancelCurrent, createConversationQueue } from "./queue";
import { createPermissions, Permissions, type PermissionAnswer, type PermissionPolicy } from "./permissions";
import { nativeTaskTelemetry } from "./native-task-scope";

/** Apply the execution guard after ordinary wrappers as well as before intent. */
function permissionExtension(registry: ReturnType<typeof createRegistry>, permissions: ReturnType<typeof createPermissions>): Extension {
  const names = new Set(registry.snapshot().tools().map(({ tool }) => tool.name));
  return permissions.registration([...names].map((tool) => ({ tool, wrap: permissions.secure })));
}

type LegacyDirectoryState = LegacySourceIdentity & { target: ConversationId; status: "importing" | "ready" };
const Directory = defineDoc<{ chats: { publicId: string; id: ConversationId; creation?: string; legacy?: LegacyDirectoryState }[] }>({
  kind: "promi.conversations", version: 1, scope: "session",
  initial: () => ({ chats: [] }), checkpointWhen: () => true,
});

/** Exact native session directory token for same-commit host identity/readiness publication. */
export { Directory as ConversationDirectory };

export type RuntimeOptions = Omit<HarnessOptions, "registry" | "readOnly"> & {
  readonly extensions: readonly Extension[];
  readonly policy: PermissionPolicy;
};

/** Product identity and consent above native conversations; no AgentSession emulation or second queue. */
export class PromiRuntime {
  private readonly forceTails = new Map<string, Promise<void>>();
  private readonly registrationIncarnation = randomUUID();
  private readonly registrationLeases = new Map<string, { controller: AbortController; fingerprint: string }>();

  /** Proof from the EXACT installed registry, not a source name supplied by a tool.
   * Only compiled host tools use this seam. Plugins must use their source owner's lease. */
  captureProductRegistration(tool: string) {
    const name = "promi.product-tools";
    const extension = this.registry.snapshot().extension(name);
    if (!extension?.tools?.some(t => t.name === tool)) throw new Error("Product registration unavailable");
    return this.captureHostRegistration(name, extension);
  }
  /** Exact installed native extension incarnation, including same-object A → B → A.
   * Expected registration objects come from compiled host selection, never model JSON. */
  captureHostRegistration(name: string, expected: Extension) {
    const extension = this.registry.snapshot().extension(name);
    if (!extension || extension !== expected) throw new Error("Host registration unavailable");
    let lease = this.registrationLeases.get(name);
    if (!lease) { lease = { controller: new AbortController(), fingerprint: `${this.registrationIncarnation}:${randomUUID()}` }; this.registrationLeases.set(name, lease); }
    const captured = lease;
    return Object.freeze({ source: Object.freeze({ id: `native:${name}`, fingerprint: captured.fingerprint }), signal: captured.controller.signal,
      assertCurrent: () => {
        captured.controller.signal.throwIfAborted();
        if (this.registry.snapshot().extension(name) !== extension || this.registrationLeases.get(name) !== captured) throw new Error("Product registration changed");
      },
    });
  }
  /** Nominal host lifecycle registration, not a same-name extension supplied by a caller. */
  capturePermissionRegistration(expected: Extension) {
    const guard = this.permissionCell.current;
    if (expected !== guard || this.registry.snapshot().extension(guard.name) !== guard) throw new Error("Genuine permission registration unavailable");
    const pin = this.captureHostRegistration(guard.name, guard);
    return Object.freeze({ guard, signal: pin.signal, assertCurrent: () => {
      pin.assertCurrent();
      if (this.permissionCell.current !== guard) throw new Error("Permission registration changed");
    } });
  }
  /** Genuine selected-hook/wrapper evidence exists ONLY during this policy await. */
  capturePermissionInvocation(token: object | undefined, call: Parameters<PermissionPolicy>[0], taskId: Parameters<PermissionPolicy>[4], models: Parameters<PermissionPolicy>[5], phase: Parameters<PermissionPolicy>[3]) {
    const proof = this.permissions.proveInvocation(token, call, taskId, models, phase);
    return Object.freeze({ ...this.capturePermissionRegistration(proof.guard), tool: proof.tool });
  }
  /** Exact compiled tool underneath the mandatory secure wrapper. A same-name provider
   * or an intervening third-party tool wrapper cannot authenticate as this source. */
  captureCoreRecoveryTool(extension: Extension, tool: NonNullable<Extension["tools"]>[number], effective: NonNullable<Extension["tools"]>[number]) {
    if (!extension.tools?.includes(tool) || this.permissions.originalSecuredTool(effective) !== tool) throw new Error("Actual secured core tool unavailable");
    const lease = this.captureHostRegistration(extension.name, extension);
    const execute = tool.execute, prepare = tool.prepareArguments, name = tool.name;
    const tools = extension.tools;
    const entries = [...tools];
    const check = () => {
      lease.assertCurrent();
      if (extension.tools !== tools || tools.length !== entries.length || tools.some((entry, i) => entry !== entries[i]) ||
        tool.name !== name || tool.execute !== execute || tool.prepareArguments !== prepare) throw new Error("Core source mutated");
      const installed = this.registry.snapshot().installed();
      let selected: typeof tool | undefined;
      for (const candidate of installed) for (const entry of candidate.tools ?? []) if (entry.name === name) selected = entry;
      if (selected !== tool) throw new Error("Effective core source replaced");
      for (const candidate of installed) if (candidate !== this.permissionCell.current && candidate.wraps?.some(wrap => "tool" in wrap && wrap.tool === name)) throw new Error("Unreviewed core wrapper");
    };
    check();
    return Object.freeze({ tool, signal: lease.signal, assertCurrent: check });
  }
  private revokeRegistration(name: string): void {
    this.registrationLeases.get(name)?.controller.abort();
    this.registrationLeases.delete(name);
  }
  private constructor(
    readonly engine: Harness,
    private readonly permissions: ReturnType<typeof createPermissions>,
    private readonly registry: ReturnType<typeof createRegistry>,
    private readonly permissionCell: { current: Extension },
  ) {}

  /** Open without starting recovered work; guards are bound before resume or admission. */
  static async open(storage: Parameters<typeof Harness.open>[0], options: RuntimeOptions) {
    const { extensions, policy, ...native } = options;
    const permissions = createPermissions(policy, options.now);
    const registry = createRegistry();
    const names = new Set<string>();
    for (const extension of extensions) {
      if (extension.name.startsWith("promi.permissions") || names.has(extension.name)) throw new Error("Reserved or duplicate extension name");
      names.add(extension.name);
      registry.install(extension);
    }
    // Last hook sees the final prepared arguments. Trusted host extensions may not bypass this guard.
    const permissionCell = { current: permissionExtension(registry, permissions) };
    registry.install(permissionCell.current);
    const engine: Harness = await Harness.open(storage, {
      ...native, registry, telemetry: nativeTaskTelemetry(native.telemetry),
      settings: () => {
        const settings = typeof native.settings === "function" ? native.settings() : native.settings;
        const guard = registry.snapshot().extension("promi.permissions");
        if (!guard || guard !== permissionCell.current) throw new Error("Mandatory permission guard is missing");
        return { ...settings, extensions: [
          ...(settings?.extensions ?? registry.snapshot().installed()).filter((extension) => extension.name !== guard.name), guard,
        ] };
      },
      // A selected Agent can explicitly omit default extensions. Refuse even generic
      // tool execution in that case; do not mistake a registry name for selected hooks.
      // This is an asynchronous execution boundary, NEVER a final writer guard.
      env: async (target, callContext) => {
        const conversation = await engine.conversation(target.conversationId, callContext);
        const agent = await conversation?.agent(callContext);
        if (!agent || agent.extensions.at(-1) !== permissionCell.current || registry.snapshot().extension("promi.permissions") !== permissionCell.current) throw new Error("Selected native permission guard unavailable");
        const environment = await native.env?.(target, callContext);
        if (registry.snapshot().extension("promi.permissions") !== permissionCell.current || agent.extensions.at(-1) !== permissionCell.current) throw new Error("Permission registration changed during environment acquisition");
        return environment;
      },
      conversationCreated: async (tx, conversation) => {
        await tx.doc(Permissions, conversation.id);
        await native.conversationCreated?.(tx, conversation);
      },
    }, context);
    permissions.bind(engine);
    return new PromiRuntime(engine, permissions, registry, permissionCell);
  }

  /** Stable public IDs map atomically to native IDs; no numeric ID crosses the host authorization boundary. */
  async create(publicId: string, agent: AgentChange = {}, creation?: string, finalCheck?: () => void): Promise<Conversation> {
    this.validatePublicId(publicId);
    if (creation !== undefined && !/^[a-f0-9]{64}$/.test(creation)) throw new Error("Invalid creation fingerprint");
    if (agent.extensions !== undefined) throw new Error("Extension selection is host-owned");
    const id = await this.engine.commit(async (tx) => {
      const directory = await tx.doc(Directory);
      const prior = directory.chats.find((chat) => chat.publicId === publicId);
      if (prior) {
        if (creation !== undefined && prior.creation !== creation) throw new Error("Conversation creation intent conflicts with its durable receipt");
        return prior.id;
      }
      const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
      await configure(tx, created.id, agent);
      directory.chats.push({ publicId, id: created.id, ...(creation === undefined ? {} : { creation }) });
      return created.id;
    }, context, finalCheck ? { beforeCommit: finalCheck } : undefined);
    return this.requireNative(id);
  }

  /** Resolve a product-authorized conversation; transport callers must authenticate before reaching here. */
  async conversation(publicId: string): Promise<Conversation> {
    this.validatePublicId(publicId);
    const directory = await this.engine.snapshot(Directory, context);
    const item = directory?.chats.find((chat) => chat.publicId === publicId);
    if (!item) throw new Error("Conversation not found");
    return this.requireNative(item.id);
  }

  /** Resolve native ownership to its product chat. Numeric IDs never grant authority on their own. */
  async publicIdentity(conversationId: ConversationId): Promise<{ publicId: string; child: boolean } | undefined> {
    const directory = await this.engine.snapshot(Directory, context);
    const direct = directory?.chats.find((chat) => chat.id === conversationId);
    if (direct) return { publicId: direct.publicId, child: false };
    const visited = new Set<ConversationId>();
    let current = conversationId;
    for (let depth = 0; depth < 64; depth++) {
      if (visited.has(current)) return undefined;
      visited.add(current);
      const owner = await this.engine.commit((tx) => tx.conversation(current), context);
      if (!owner?.owner) return undefined;
      current = owner.owner.conversationId;
      const root = directory?.chats.find((chat) => chat.id === current);
      if (root) return { publicId: root.publicId, child: true };
    }
    return undefined;
  }

  /** Admission fingerprints and native inbox/steer semantics replace host message forwarding. */
  async submit(publicId: string, draft: SubmissionDraft & { requestId: string }) {
    const conversation = await this.conversation(publicId);
    const { submission } = await admit(this.engine, conversation, draft, {
      kind: "runtime", authorize: tx => this.assertReady(tx, publicId, conversation.id),
    });
    return submission;
  }

  /** Claim a fresh, idle mapped target BEFORE any import work. This is not profile migration consent. */
  async beginLegacyImport(publicId: string, source: LegacySourceIdentity): Promise<ConversationId> {
    if (source.codec !== undefined) throw new Error("Use explicit browser DATA admission");
    return this.beginLegacyImportBounded(publicId, source, MAX_SOURCE_BYTES);
  }

  /** Explicit large DATA path; no change to buffered admission limits. */
  async beginIndexedLegacyImport(publicId: string, source: LegacySourceIdentity): Promise<ConversationId> {
    if (source.codec !== undefined) throw new Error("Use explicit browser DATA admission");
    return this.beginLegacyImportBounded(publicId, source, MAX_INDEXED_SOURCE_BYTES);
  }

  async beginPromiBrowserDataImport(publicId: string, source: LegacySourceIdentity): Promise<ConversationId> {
    if (source.codec !== "promi-browser-data-v1") throw new Error("Explicit browser DATA codec required");
    return this.beginLegacyImportBounded(publicId, source, 64 * 1024 * 1024);
  }

  private async beginLegacyImportBounded(publicId: string, source: LegacySourceIdentity, limit: number): Promise<ConversationId> {
    this.validatePublicId(publicId);
    const intent = { hash: source.hash, bytes: source.bytes, selected: source.selected, ...(source.codec === undefined ? {} : { codec: source.codec }),
      ...(source.destinationCwd === undefined ? {} : { destinationCwd: legacyDestinationCwdSchema.parse(source.destinationCwd) }) };
    if (intent.codec !== undefined && intent.codec !== "promi-browser-data-v1") throw new Error("Unknown legacy DATA codec");
    if (!/^[a-f0-9]{64}$/.test(intent.hash) || !Number.isSafeInteger(intent.bytes) || intent.bytes < 1 || intent.bytes > limit
      || (intent.selected !== null && (typeof intent.selected !== "string" || !intent.selected.length))) throw new Error("Invalid immutable legacy source identity");
    return this.engine.commit(async tx => {
      const item = (await tx.doc(Directory)).chats.find(item => item.publicId === publicId);
      if (!item) throw new Error("Conversation not found");
      if (item.legacy) {
        if (item.legacy.hash !== intent.hash || item.legacy.bytes !== intent.bytes || item.legacy.selected !== intent.selected || item.legacy.codec !== intent.codec || item.legacy.destinationCwd !== intent.destinationCwd) throw new Error("Legacy creation intent conflicts with durable receipt");
        return item.legacy.target;
      }
      const record = await tx.conversation(item.id);
      const live = await tx.doc(LiveDoc, item.id), inbox = await tx.doc(InboxDoc, item.id);
      const tasks = await tx.scanTasks({ conversationId: item.id }, 1);
      if (!record || record.owner || record.parent || (await tx.latestEntryId(item.id)) !== undefined || live.run || live.generation
        || live.compactions?.length || inbox.items.length || tasks.items.length) throw new Error("Legacy import requires a fresh idle conversation");
      item.legacy = { ...intent, target: item.id, status: "importing" };
      return item.id;
    }, context);
  }

  /** One bounded offline import checkpoint. Publication atomically retargets ONLY its sealed selected branch. */
  async advanceLegacyImport(publicId: string, source: string, batchSize = 64,
    beforePublish?: (tx: Tx, active: ConversationId) => Promise<void>, indexed?: IndexedLegacy): Promise<{ sealed: boolean; active: ConversationId | null }> {
    const directory = await this.engine.snapshot(Directory, context);
    const stored = directory?.chats.find(item => item.publicId === publicId)?.legacy;
    if (!stored) throw new Error("No admitted legacy import");
    const intent = { ...stored };
    if (indexed?.codec !== intent.codec) throw new Error("Legacy reader DATA codec differs from Directory intent");
    if (intent.status === "ready") return { sealed: true, active: (await this.conversation(publicId)).id };
    const result = indexed
      ? await indexed.importBatch(this.engine, intent.target, context, { batchSize, expected: intent })
      : await importLegacyBatch(this.engine, intent.target, source, context, { selected: intent.selected, batchSize, expected: intent });
    if (!result.sealed) return result;
    return this.engine.commit(async tx => {
      const item = (await tx.doc(Directory)).chats.find(item => item.publicId === publicId);
      if (!item?.legacy || item.legacy.target !== intent.target || item.legacy.hash !== intent.hash
        || item.legacy.bytes !== intent.bytes || item.legacy.selected !== intent.selected || item.legacy.codec !== intent.codec || item.legacy.destinationCwd !== intent.destinationCwd) throw new Error("Legacy directory publication conflict");
      const sealed = await tx.doc(LegacyImport, intent.target);
      if (!sealed.sealed || sealed.active === null || sealed.hash !== intent.hash || sealed.bytes !== intent.bytes || sealed.selected !== intent.selected || sealed.codec !== intent.codec || sealed.destinationCwd !== intent.destinationCwd) throw new Error("Legacy history is not sealed for this intent");
      await assertLegacySealed(tx, sealed.active);
      if (item.legacy.status === "ready" && item.id !== sealed.active) throw new Error("Legacy branch publication conflicts with durable receipt");
      if (item.legacy.status === "importing" && item.id !== intent.target) throw new Error("Legacy target changed during import");
      // Bind product identity/readiness documents in THIS same native commit.
      // A throw leaves the sealed archive recoverable but all public mutation fenced.
      await beforePublish?.(tx, sealed.active);
      item.id = sealed.active; item.legacy.status = "ready";
      return { sealed: true, active: sealed.active };
    }, context);
  }

  async configure(publicId: string, change: AgentChange) {
    if (change.extensions !== undefined) throw new Error("Extension selection is host-owned");
    const conversation = await this.conversation(publicId);
    await this.engine.commit(async tx => { await this.assertReady(tx, publicId, conversation.id); await configure(tx, conversation.id, change); }, context);
  }
  async stop(publicId: string) { await cancelCurrent(this.engine, await this.conversation(publicId)); }
  async editQueued(publicId: string, id: string, text: string, expectedText: string) {
    await (await this.queue(publicId)).edit(id, text, expectedText);
  }
  async removeQueued(publicId: string, id: string) { return (await this.queue(publicId)).remove(id); }
  sendQueued(publicId: string, ids: readonly string[]) {
    return this.serializeQueueSend(publicId, ids, async selected => (await this.queue(publicId)).send(selected));
  }
  /** One lock per public chat, before either caller resolves the selected branch and its policy. */
  serializeQueueSend<T>(publicId: string, ids: readonly string[], send: (selection: readonly string[]) => Promise<T>): Promise<T> {
    const selected = [...ids];
    const operation = (this.forceTails.get(publicId) ?? Promise.resolve()).then(() => send(selected));
    const tail = operation.then(() => {}, () => {});
    this.forceTails.set(publicId, tail);
    void tail.then(() => { if (this.forceTails.get(publicId) === tail) this.forceTails.delete(publicId); });
    return operation;
  }
  async watch(publicId: string) { return (await this.conversation(publicId)).watch(context); }
  async history(publicId: string) {
    return (await this.conversation(publicId)).entries({ order: "ascending" }, 100, undefined, context);
  }
  get activePermissionAttempts() { return this.permissions.activeAttempts; }
  /** Live-only permission eligibility; persisted v2 receipts alone are not actionable. */
  permissionActionable(receipt: import("./permissions").PermissionReceipt) {
    return this.permissions.actionable(receipt);
  }
  /** Host-only presentation invalidation; never a grant or a durable decision. */
  onPermissionEligibility(listener: () => void) { return this.permissions.subscribeEligibility(listener); }
  async pendingPermissions(publicId: string) {
    return this.permissions.list((await this.conversation(publicId)).id);
  }
  async decide(publicId: string, id: string, decision: "allow" | "deny") {
    return this.permissions.decide((await this.conversation(publicId)).id, id, decision);
  }
  /** A parent UI may decide a delegated task's request only while native ownership still binds it. */
  async decideOwned(publicId: string, owner: ConversationId, id: string, decision: PermissionAnswer) {
    this.validatePublicId(publicId);
    const identity = await this.publicIdentity(owner);
    if (!identity || identity.publicId !== publicId) throw new Error("Permission owner is outside this chat");
    return this.permissions.decide(owner, id, decision);
  }
  install(extension: Extension) { this.changeRegistration(extension, "install"); }
  uninstall(extension: Extension) { this.changeRegistration(extension, "uninstall"); }
  /** Revocation and guard replacement are synchronous. Even on failure the authorization
   * guard must be reinstalled last, after every possible argument rewrite. */
  private changeRegistration(extension: Extension, action: "install" | "uninstall") {
    if (extension.name.startsWith("promi.permissions")) throw new Error("Permission extension is host-owned");
    this.revokeRegistration(extension.name);
    this.registry.uninstall(this.permissions.extension);
    try { this.registry[action](extension); }
    finally {
      this.revokeRegistration("promi.permissions");
      this.permissionCell.current = permissionExtension(this.registry, this.permissions);
      this.registry.install(this.permissionCell.current);
    }
  }
  /** Host-only controller over the EXACT native registry, not a second/schema registry.
   * The product must still hold its global idle/rebind admission barrier for mutations.
   */
  pluginBindings() {
    return {
      registry: {
        snapshot: () => this.registry.snapshot(),
        capture: (extension: Extension) => this.captureHostRegistration(extension.name, extension),
        install: (extension: Extension) => this.install(extension),
        uninstall: (extension: Extension) => this.uninstall(extension),
      },
      secure: this.permissions.secure,
    };
  }
  /** Bind trusted native task services to the actual installed guard before recovery can run. */
  bindLifecycle<T>(lifecycle: { bind(engine: Harness, guard: Extension): T }): T {
    const guard = this.registry.snapshot().extension("promi.permissions");
    if (!guard) throw new Error("Mandatory permission guard is missing");
    this.capturePermissionRegistration(guard).assertCurrent();
    return lifecycle.bind(this.engine, guard);
  }
  resume() { this.engine.resume(); }
  close() {
    for (const lease of this.registrationLeases.values()) lease.controller.abort();
    this.registrationLeases.clear();
    return this.engine.close(context);
  }

  private async assertReady(tx: Tx, publicId: string, id: ConversationId): Promise<void> {
    const item = (await tx.doc(Directory)).chats.find(item => item.publicId === publicId);
    if (!item || item.id !== id) throw new Error("Conversation identity changed; retry admission");
    if (item.legacy?.status === "importing") throw new Error("Legacy history is fenced until sealed branch publication");
    if (item.legacy) await assertLegacySealed(tx, id);
  }
  private async queue(publicId: string) {
    const chat = await this.conversation(publicId);
    return createConversationQueue(this.engine, chat, {
      kind: "runtime", authorize: tx => this.assertReady(tx, publicId, chat.id),
    });
  }
  private validatePublicId(id: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(id)) throw new Error("Invalid conversation identity");
  }
  private async requireNative(id: ConversationId) {
    const conversation = await this.engine.conversation(id, context);
    if (!conversation) throw new Error("Conversation mapping is corrupt");
    return conversation;
  }
}
