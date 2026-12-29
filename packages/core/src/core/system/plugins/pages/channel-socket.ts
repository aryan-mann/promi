import {
  PLUGIN_PAGE_CHANNEL_MAX_OPEN, PLUGIN_PAGE_CHANNEL_NAMESPACE, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS,
  pluginPageChannelBytesSchema, pluginPageChannelFrameSchema, pluginPageChannelIdSchema,
  pluginPageChannelOpenSchema, pluginPageChannelResultSchema,
  type PluginPageChannelDirection, type PluginPageChannelOpen, type PluginPageChannelResult,
} from "@promi/protocol";
import type { NativePluginChannel } from "@promi/runtime/plugins";
import type { Server, Socket } from "socket.io";

export type ResolvedPluginPageChannel = {
  direction: PluginPageChannelDirection;
  open: NativePluginChannel["open"];
  expiresAt: number;
  identity: string;
  reference?: string;
};

type Resolve = (sessionId: string, token: string, name: string) => ResolvedPluginPageChannel;
type Watch = (sessionId: string, token: string, name: string, identity: string, revoke: () => void) => () => void;
type Ack = (result: PluginPageChannelResult) => void;
const ok: PluginPageChannelResult = { ok: true };
const unavailable: PluginPageChannelResult = { ok: false, error: "Channel unavailable" };
const busy: PluginPageChannelResult = { ok: false, error: "Channel is busy" };
const MAX_CHANNELS = 128;

/** Per-view, non-recoverable byte lanes; this namespace never carries chat or tool activity. */
export function installPluginPageChannelSocket(server: Server, authorize: (socket: Socket) => boolean, resolve: Resolve, watch: Watch): void {
  const namespace = server.of(PLUGIN_PAGE_CHANNEL_NAMESPACE);
  const byView = new Map<string, number>();
  let total = 0;
  namespace.use((socket, next) => authorize(socket) ? next() : next(new Error("Unauthorized")));
  namespace.on("connection", socket => {
    const channels = new Map<string, Lane>();
    socket.on("channel:open", (input: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      const parsed = pluginPageChannelOpenSchema.safeParse(input);
      if (!parsed.success) { ack(unavailable); return; }
      const request = parsed.data;
      const current = byView.get(request.accessToken) ?? 0;
      if (total >= MAX_CHANNELS || current >= PLUGIN_PAGE_CHANNEL_MAX_OPEN || channels.size >= PLUGIN_PAGE_CHANNEL_MAX_OPEN || channels.has(request.channelId)) { ack(busy); return; }
      let backend: ResolvedPluginPageChannel;
      try { backend = resolve(request.sessionId, request.accessToken, request.name); }
      catch { ack(unavailable); return; }
      total += 1;
      byView.set(request.accessToken, current + 1);
      const lane = new Lane(socket, request, backend, resolve, () => {
        channels.delete(request.channelId);
        total -= 1;
        const remaining = (byView.get(request.accessToken) ?? 1) - 1;
        if (remaining) byView.set(request.accessToken, remaining);
        else byView.delete(request.accessToken);
      });
      channels.set(request.channelId, lane);
      try { lane.track(watch(request.sessionId, request.accessToken, request.name, backend.identity, () => lane.close())); }
      catch { ack(unavailable); lane.close(); return; }
      ack({ ok: true, direction: backend.direction });
      lane.start();
    });
    socket.on("channel:data", (input: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      const parsed = pluginPageChannelFrameSchema.safeParse(input);
      const channel = parsed.success ? channels.get(parsed.data.channelId) : undefined;
      if (!parsed.success || !channel) { ack(unavailable); return; }
      channel.receive(parsed.data.bytes, result => ack(result));
    });
    socket.on("channel:close", (input: unknown) => {
      const parsed = pluginPageChannelIdSchema.safeParse(input);
      if (parsed.success) channels.get(parsed.data.channelId)?.close();
    });
    socket.on("disconnect", () => { for (const channel of channels.values()) channel.close(); });
  });
}

class Lane {
  private readonly abort = new AbortController();
  private readonly watchdog: ReturnType<typeof setInterval>;
  private unwatch: (() => void) | undefined;
  private out = false;
  private released = false;
  private reading = false;
  private wake: (() => void) | undefined;
  private inbound: { bytes: Uint8Array; ack: Ack; timer: ReturnType<typeof setTimeout>; yielded: boolean } | undefined;

  constructor(private readonly socket: Socket, private readonly request: PluginPageChannelOpen,
    private readonly backend: ResolvedPluginPageChannel, private readonly resolve: Resolve, private readonly release: () => void) {
    this.watchdog = setInterval(() => { this.revalidate(); }, 1_000);
    this.watchdog.unref();
  }

  track(unwatch: () => void): void { this.unwatch = unwatch; }

  start(): void {
    void Promise.resolve().then(async () => {
      if (!this.revalidate()) return;
      await this.backend.open({
        reference: this.backend.reference, args: this.request.args, chatId: this.request.sessionId, signal: this.abort.signal,
        send: bytes => this.send(bytes), messages: this.messages(),
      });
      if (this.current() && this.inbound?.yielded) this.settleInbound(ok);
    }).catch(() => {}).finally(() => this.close());
  }

  private current(): boolean {
    if (this.abort.signal.aborted) return false;
    if (this.socket.connected && this.backend.expiresAt > Date.now()) return true;
    this.close();
    return false;
  }

  private revalidate(): boolean {
    if (!this.current()) return false;
    try {
      const {sessionId, accessToken, name} = this.request;
      const next = this.resolve(sessionId, accessToken, name);
      if (next.identity === this.backend.identity && next.reference === this.backend.reference && next.open === this.backend.open && next.direction === this.backend.direction) return true;
    } catch { /* The grant or exact source retired. */ }
    this.close();
    return false;
  }

  receive(bytes: Uint8Array, ack: Ack): void {
    if (this.backend.direction !== "duplex" || !this.current()) { ack(unavailable); return; }
    if (this.inbound) { ack(busy); this.close(); return; }
    const timer = setTimeout(() => this.close(), PLUGIN_PAGE_CHANNEL_TIMEOUT_MS);
    timer.unref();
    this.inbound = { bytes, ack, timer, yielded: false };
    this.wake?.();
  }

  private settleInbound(result: PluginPageChannelResult): void {
    const current = this.inbound;
    if (!current) return;
    this.inbound = undefined;
    clearTimeout(current.timer);
    if (this.socket.connected) current.ack(result);
  }

  private async *messages(): AsyncGenerator<Uint8Array> {
    if (this.reading) throw new Error("Only one reader is allowed");
    this.reading = true;
    while (this.current()) {
      const frame = this.inbound;
      if (!frame) {
        await new Promise<void>(resolve => { this.wake = resolve; });
        this.wake = undefined;
        continue;
      }
      if (!this.revalidate()) return;
      frame.yielded = true;
      yield frame.bytes;
      if (this.current()) this.settleInbound(ok);
    }
  }

  private async send(payload: Uint8Array): Promise<void> {
    if (!this.current()) throw new Error("Channel closed");
    if (this.out) throw new Error("Wait for the previous channel frame");
    const bytes = pluginPageChannelBytesSchema.parse(payload);
    this.out = true;
    let onAbort = () => {};
    const cancelled = new Promise<never>((_, reject) => { onAbort = () => reject(new Error("Channel closed")); });
    this.abort.signal.addEventListener("abort", onAbort, { once: true });
    const delivery = Promise.resolve().then(() => {
      if (!this.revalidate()) throw new Error("Channel closed");
      return this.socket.timeout(PLUGIN_PAGE_CHANNEL_TIMEOUT_MS)
        .emitWithAck("channel:data", { channelId: this.request.channelId, bytes });
    }).finally(() => { this.out = false; this.releaseClosed(); });
    try {
      const ack: unknown = await Promise.race([delivery, cancelled]);
      if (!this.current() || !pluginPageChannelResultSchema.parse(ack).ok) throw new Error("Channel closed");
    } catch {
      this.close();
      throw new Error("Channel delivery ended");
    } finally { this.abort.signal.removeEventListener("abort", onAbort); }
  }

  private releaseClosed(): void {
    // Socket.IO owns the acknowledgement timer. Keep the quota reserved until the timer
    // settles so rapidly closing/reopening lanes cannot accumulate pending acknowledgements.
    if (!this.released && !this.out && this.abort.signal.aborted) {
      this.released = true;
      this.release();
    }
  }

  close(): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    clearInterval(this.watchdog);
    this.unwatch?.();
    this.unwatch = undefined;
    this.settleInbound(unavailable);
    this.wake?.();
    this.releaseClosed();
    if (this.socket.connected) this.socket.emit("channel:close", { channelId: this.request.channelId });
  }
}
