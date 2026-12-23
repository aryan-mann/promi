import { createHost, type Ctx, type Link, type LinkOptions, type Ref } from "@earendil-works/chord";
import {
  Chat, Presentation, chatSnapshotHeaderSchema, sessionMetadataSchema, sessionHistoryItemSchema,
  presentationSnapshotSchema, selectionResultSchema,
  type AttachmentDescriptor, type PresentationSnapshot, type CreateChatOptions,
  type ModelRef, type SessionSnapshot, type ThinkingLevel,
} from "@promi/protocol";
import { browserMessageTimezone } from "./message-timezone.js";

export interface ClientOptions {
  /** Captured from authenticated connection discovery, never learned from the peer. */
  serverId: string;
  transport: () => Promise<Link>;
  onProtocolMismatch?: LinkOptions["onProtocolMismatch"];
}
export interface ConnectionStateChange {
  state: "connected" | "disconnected";
  reason?: string;
}
type Principal = { kind: "client" | "server" };

/** One authenticated presentation. Reconnection belongs to the renderer, not this host. */
export class ChatClient {
  private readonly host = createHost<Principal>({ kind: "client", self: { kind: "client" } });
  private readonly ingress = new AbortController();
  private readonly options: ClientOptions;
  readonly serverId: string;
  private link: Link | undefined;
  private directory: Ref<typeof Presentation> | undefined;
  private unsubscribeDirectory: (() => void) | undefined;
  private unsubscribeStatus: (() => void) | undefined;
  private connection: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private isConnected = false;
  private isDisposed = false;
  private revision = -1;
  private currentAttachment: AttachmentDescriptor | null = null;
  private attachmentTail: Promise<void> = Promise.resolve();
  private readonly views = new Map<string, ChatSession>();
  private readonly connectionListeners = new Set<(change: ConnectionStateChange) => void>();
  private readonly attachmentListeners = new Set<(attachment: AttachmentDescriptor | null) => void>();
  private selectionGeneration = 0;
  private selectionPending = false;

  constructor(options: ClientOptions) {
    this.options = { ...options };
    this.serverId = options.serverId;
  }
  get selecting(): boolean { return this.selectionPending; }
  get attachment(): AttachmentDescriptor | null { return this.currentAttachment; }
  get connected(): boolean { return this.isConnected; }
  get disposed(): boolean { return this.isDisposed; }
  onConnectionStateChange(listener: (change: ConnectionStateChange) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }
  onAttachmentChange(listener: (attachment: AttachmentDescriptor | null) => void): () => void {
    this.attachmentListeners.add(listener);
    return () => this.attachmentListeners.delete(listener);
  }
  static async connect(options: ClientOptions): Promise<ChatClient> {
    const client = new ChatClient(options);
    try { await client.connect(); return client; }
    catch (error) { await client.dispose(); throw error; }
  }
  connect(): Promise<void> {
    if (this.ingress.signal.aborted) return Promise.reject(new Error("Connection ended; create a new client"));
    return this.connection ??= this.open();
  }
  private async open(): Promise<void> {
    try {
      const link = await this.options.transport();
      if (this.ingress.signal.aborted) {
        link.close();
        throw new Error("Connection ended");
      }
      this.link = link;
      link.onClose((reason) => this.disconnect(reason));
      if (link.closed) throw new Error("Connection ended");
      this.host.connect(link, {
        principal: { kind: "server" },
        onProtocolMismatch: (versions) => {
          this.disconnect("Incompatible conversation protocol; refresh required");
          this.options.onProtocolMismatch?.(versions);
        },
      });
      const directory = await this.host.get(Presentation, {}, { signal: this.ingress.signal });
      this.directory = directory;
      this.ingress.signal.throwIfAborted();
      this.reconcile(directory.state.value);
      this.unsubscribeDirectory = directory.state.subscribe((value) => {
        try { this.reconcile(value); }
        catch { this.disconnect("Invalid conversation presentation"); }
      });
      this.unsubscribeStatus = directory.onStatus((status) => {
        if (status !== "live") this.disconnect("Conversation presentation unavailable");
      });
      this.ingress.signal.throwIfAborted();
      this.isConnected = true;
      for (const listener of this.connectionListeners) listener({ state: "connected" });
    } catch (error) {
      this.disconnect("Could not connect to conversations");
      throw error;
    }
  }
  private reconcile(value: PresentationSnapshot): void {
    presentationSnapshotSchema.parse(value);
    if (value.serverId !== this.serverId || (value.attachment && value.attachment.serverId !== this.serverId))
      throw new Error("Conversation server changed; reconnect required");
    if (value.revision < this.revision) return;
    const previous = this.currentAttachment;
    const next = value.attachment;
    const same = previous?.attachmentId === next?.attachmentId && previous?.sessionId === next?.sessionId;
    if (value.revision === this.revision && !same) throw new Error("Conflicting presentation revision");
    this.revision = value.revision;
    if (same) return;
    this.currentAttachment = next ? Object.freeze({ ...next }) : null;
    for (const [id, view] of this.views) {
      if (id !== next?.attachmentId) { this.views.delete(id); view.retire(); }
    }
    for (const listener of this.attachmentListeners) listener(this.currentAttachment);
  }
  private requireDirectory(): Ref<typeof Presentation> {
    this.ingress.signal.throwIfAborted();
    if (!this.connected || this.directory?.status !== "live") throw new Error("Not connected");
    return this.directory;
  }
  /** Connection-owned ingress only: aborting it must not cancel accepted durable model work. */
  call<T>(fn: (ctx: Ctx<Principal>) => Promise<T>): Promise<T> {
    this.requireDirectory();
    return this.host.root((ctx) => {
      this.requireDirectory();
      return fn(ctx);
    }, { signal: this.ingress.signal });
  }
  async listSessions() {
    const directory = this.requireDirectory();
    return sessionMetadataSchema.array().parse(await this.call((ctx) => directory.list(ctx)));
  }
  select(idOrOptions: string | CreateChatOptions, traceId?: string,
    onTiming?: (phase: "attach" | "hydrate", durationMs: number) => void): Promise<ChatSession> {
    // Reject at admission as well as dispatch: never enqueue a mutation while loading.
    try { this.requireDirectory(); } catch (error) { return Promise.reject(error); }
    const generation = ++this.selectionGeneration;
    this.selectionPending = true;
    // Do not put a new navigation behind another chat's slow plugin startup. The server fences
    // superseded publication and retains admitted work until its real lifecycle has settled.
    const selection = (async () => {
      const directory = this.requireDirectory();
      const attachAt = performance.now();
      const result = selectionResultSchema.parse(await this.call((ctx) => typeof idOrOptions === "string"
        ? directory.attach({ sessionId: idOrOptions, ...(traceId ? { traceId } : {}) }, ctx) : directory.create(idOrOptions, ctx)));
      this.requireDirectory();
      // A method result may overtake the state stream; it is itself a committed revision.
      this.reconcile({ serverId: result.attachment.serverId, ...result });
      onTiming?.("attach", performance.now() - attachAt);
      const hydrateAt = performance.now();
      const view = await this.hydrate(result.attachment.attachmentId);
      onTiming?.("hydrate", performance.now() - hydrateAt);
      return view;
    })();
    return selection.finally(() => {
      if (this.selectionGeneration === generation) this.selectionPending = false;
    });
  }
  adoptAttachment(attachmentId: string): Promise<ChatSession> {
    try { this.requireDirectory(); } catch (error) { return Promise.reject(error); }
    const adopted = this.attachmentTail.then(() => this.hydrate(attachmentId));
    this.attachmentTail = adopted.then(() => {}, () => {});
    return adopted;
  }
  private async hydrate(attachmentId: string): Promise<ChatSession> {
    this.requireDirectory();
    const target = this.attachment;
    if (!target || target.attachmentId !== attachmentId) throw new Error("Conversation is no longer current");
    const existing = this.views.get(attachmentId);
    if (existing?.attached) return existing;
    const service = await this.host.get(Chat, {
      sessionId: target.sessionId, attachmentId,
    }, { signal: this.ingress.signal });
    try {
      this.requireDirectory();
      if (this.attachment?.attachmentId !== attachmentId) throw new Error("Conversation changed while hydrating");
      // Selection and native attachment following can acquire the same ref concurrently.
      // Keep one view/subscription owner and release the redundant acquisition.
      const hydrated = this.views.get(attachmentId);
      if (hydrated?.attached) {
        service.release();
        return hydrated;
      }
      const view = new ChatSession(this, service, target);
      this.views.set(attachmentId, view);
      return view;
    } catch (error) { service.release(); throw error; }
  }
  async detach(attachmentId: string): Promise<void> {
    this.views.get(attachmentId)?.retire();
    this.views.delete(attachmentId);
    const detached = this.attachmentTail.then(async () => {
      if (!this.connected || this.attachment?.attachmentId !== attachmentId) return;
      const directory = this.requireDirectory();
      await this.call((ctx) => directory.detach({ attachmentId }, ctx));
    });
    this.attachmentTail = detached.catch(() => {});
    await detached;
  }
  disconnect(reason = "Disconnected"): void {
    if (this.ingress.signal.aborted) return;
    this.isConnected = false;
    this.ingress.abort(new Error(reason));
    this.unsubscribeDirectory?.();
    this.unsubscribeStatus?.();
    this.currentAttachment = null;
    for (const view of this.views.values()) view.retire();
    this.views.clear();
    this.directory?.release();
    this.directory = undefined;
    this.link?.close(reason);
    this.closing = this.host.close();
    // The explicit dispose path can still observe a shutdown failure.
    void this.closing.catch(() => {});
    for (const listener of this.attachmentListeners) listener(null);
    for (const listener of this.connectionListeners) listener({ state: "disconnected", reason });
  }
  async dispose(): Promise<void> {
    this.isDisposed = true;
    this.disconnect();
    await this.closing;
    this.connectionListeners.clear();
    this.attachmentListeners.clear();
  }
}

export interface ChatSessionState {
  attached: boolean;
  snapshot: SessionSnapshot;
  transcript: SessionSnapshot["transcript"];
}

/** Validated immutable projection, retained for read-only display after retirement. */
export class ChatSession {
  private current: ChatSessionState;
  private readonly listeners = new Set<(state: ChatSessionState) => void>();
  private readonly validatedItems = new WeakSet<object>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeStatus: () => void;
  private retired = false;
  private disposed = false;

  constructor(
    private readonly client: ChatClient,
    private readonly service: Ref<typeof Chat>,
    readonly attachment: AttachmentDescriptor,
  ) {
    const snapshot = this.validate(service.state.value);
    this.current = { snapshot, transcript: snapshot.transcript, attached: this.attached };
    this.unsubscribe = service.state.subscribe((value) => {
      let next: SessionSnapshot;
      try { next = this.validate(value); }
      catch { client.disconnect("Invalid conversation state"); return; }
      this.current = { snapshot: next, transcript: next.transcript, attached: this.attached };
      this.publish();
    });
    this.unsubscribeStatus = service.onStatus((status) => {
      if (status !== "live") this.retire();
    });
  }
  private validate(value: SessionSnapshot): SessionSnapshot {
    chatSnapshotHeaderSchema.parse(value);
    if (value.id !== this.attachment.sessionId) throw new Error("Conversation snapshot identity mismatch");
    for (const item of value.transcript) {
      if (this.validatedItems.has(item)) continue;
      sessionHistoryItemSchema.parse(item);
      this.validatedItems.add(item);
    }
    return value;
  }
  private publish(): void { for (const listener of this.listeners) listener(this.current); }
  /** Release observation, never detach a server-selected replacement. */
  retire(): void {
    if (this.retired) return;
    this.retired = true;
    this.unsubscribe();
    this.unsubscribeStatus();
    this.service.release();
    this.current = { ...this.current, attached: false };
    this.publish();
  }
  static open(client: ChatClient, id: string, traceId?: string,
    onTiming?: (phase: "attach" | "hydrate", durationMs: number) => void): Promise<ChatSession> {
    return client.select(id, traceId, onTiming);
  }
  static create(client: ChatClient, options: CreateChatOptions = {}): Promise<ChatSession> { return client.select(options); }
  get id(): string { return this.current.snapshot.id; }
  get state(): ChatSessionState { return this.current; }
  get phase() { return this.current.snapshot.phase; }
  get attached(): boolean {
    return !this.disposed && !this.retired && this.client.connected && this.service.status === "live"
      && this.client.attachment?.attachmentId === this.attachment.attachmentId;
  }
  subscribe(listener: (state: ChatSessionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }
  private mutate(fn: (ctx: Ctx<Principal>) => Promise<void>): Promise<void> {
    if (!this.attached) return Promise.reject(new Error("Conversation is detached"));
    return this.client.call((ctx) => {
      if (!this.attached) throw new Error("Conversation is detached");
      return fn(ctx);
    });
  }
  async submit(text: string): Promise<void> {
    const input = { text, ...browserMessageTimezone() };
    await this.mutate((ctx) => this.service.submit(input, ctx));
  }
  async steer(text: string): Promise<void> { await this.mutate((ctx) => this.service.steer({ text }, ctx)); }
  async abort(): Promise<void> { await this.mutate((ctx) => this.service.abort(ctx)); }
  async setModel(model: ModelRef): Promise<void> { await this.mutate((ctx) => this.service.setModel(model, ctx)); }
  async setModelEffort(model: ModelRef, thinkingLevel: ThinkingLevel): Promise<void> {
    await this.mutate((ctx) => this.service.setModelEffort({ model, thinkingLevel }, ctx));
  }
  async setThinking(level: ThinkingLevel): Promise<void> { await this.mutate((ctx) => this.service.setThinking(level, ctx)); }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.retire();
    this.listeners.clear();
    await this.client.detach(this.attachment.attachmentId);
  }
}
