import { createPluginPageChannelConnection } from "@promi/client";
import {
  PLUGIN_PAGE_CHANNEL_MAX_OPEN, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS,
  pluginPageChannelFrameSchema, pluginPageChannelIdSchema, pluginPageChannelOpenResultSchema, pluginPageChannelOpenSchema, pluginPageChannelPortMessageSchema,
  pluginPageChannelPortOpenSchema, pluginPageChannelResultSchema,
  type CoreConnection, type PluginPageChannelResult,
} from "@promi/protocol";

type Socket = ReturnType<typeof createPluginPageChannelConnection>;
type Ack = (result: PluginPageChannelResult) => void;
const unavailable = { ok: false, error: "Channel unavailable" } satisfies PluginPageChannelResult;
const ok = { ok: true } satisfies PluginPageChannelResult;

/** Owns ports for exactly one approved frame. No application credentials cross these ports. */
export function createPluginPageChannelBridge(connection: CoreConnection, sessionId: string, accessToken: string, documentNonce: string, signal: AbortSignal, onDisconnect?: () => void) {
  let socket: Socket | undefined;
  const lanes = new Map<string, { deliver(bytes: Uint8Array, ack: Ack): void; close(notify?: boolean): void }>();
  const dispose = () => {
    const active = socket;
    socket = undefined;
    for (const lane of lanes.values()) lane.close(false);
    active?.disconnect();
  };
  function connectedSocket(): Socket {
    if (socket) return socket;
    const active = createPluginPageChannelConnection(connection);
    socket = active;
    const failed = () => { if (socket === active) { dispose(); onDisconnect?.(); } };
    active.on("disconnect", failed);
    active.on("connect_error", failed);
    active.on("channel:data", (input: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      const parsed = pluginPageChannelFrameSchema.safeParse(input);
      const lane = parsed.success ? lanes.get(parsed.data.channelId) : undefined;
      if (parsed.success && lane) lane.deliver(parsed.data.bytes, result => ack(result));
      else ack(unavailable);
    });
    active.on("channel:close", (input: unknown) => {
      const result = pluginPageChannelIdSchema.safeParse(input);
      if (result.success) lanes.get(result.data.channelId)?.close(false);
    });
    active.connect();
    return active;
  }

  function receive(input: unknown, port: MessagePort): void {
    const parsed = pluginPageChannelPortOpenSchema.safeParse(input);
    if (!parsed.success || parsed.data.documentNonce !== documentNonce || signal.aborted || lanes.size >= PLUGIN_PAGE_CHANNEL_MAX_OPEN) {
      port.postMessage({ type: "closed" }); port.close(); return;
    }
    const channelId = crypto.randomUUID();
    const request = pluginPageChannelOpenSchema.parse({ channelId, sessionId, accessToken, name: parsed.data.name, args: parsed.data.args });
    const active = connectedSocket();
    let closed = false, opened = false, sending = false, attempting = false, attempted = false;
    let outstanding: Ack | undefined;
    const release = () => { if (closed && !attempting && !sending) lanes.delete(channelId); };
    function close(notify = true) {
      if (closed) return;
      closed = true;
      active.off("connect", open);
      clearTimeout(timer);
      release();
      outstanding?.(unavailable);
      outstanding = undefined;
      port.postMessage({ type: "closed" });
      port.close();
      if (notify && attempted && active.connected) active.emit("channel:close", { channelId });
    }
    const timer = setTimeout(close, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS);
    const open = () => {
      if (closed || signal.aborted || !active.connected) { close(); return; }
      attempted = true;
      attempting = true;
      void active.timeout(PLUGIN_PAGE_CHANNEL_TIMEOUT_MS).emitWithAck("channel:open", request).then((result: unknown) => {
        if (closed) return;
        const response = pluginPageChannelOpenResultSchema.safeParse(result);
        if (!response.success || !response.data.ok) { close(); return; }
        clearTimeout(timer);
        opened = true;
        port.postMessage({ type: "opened", duplex: response.data.direction === "duplex" });
      }).catch(() => close()).finally(() => { attempting = false; release(); });
    };
    lanes.set(channelId, {
      deliver(bytes, ack) {
        if (closed || signal.aborted || outstanding) { ack(unavailable); close(); return; }
        outstanding = ack;
        const buffer = new Uint8Array(bytes).buffer;
        port.postMessage({ type: "data", bytes: buffer }, [buffer]);
      }, close,
    });
    port.onmessageerror = () => close();
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
      const message = pluginPageChannelPortMessageSchema.safeParse(data);
      if (closed || signal.aborted || !message.success || message.data.type === "close") { close(); return; }
      if (message.data.type === "consumed") {
        const ack = outstanding;
        outstanding = undefined;
        if (!ack) { close(); return; }
        ack(ok);
        return;
      }
      if (!opened || sending || !active.connected) { close(); return; }
      sending = true;
      void active.timeout(PLUGIN_PAGE_CHANNEL_TIMEOUT_MS).emitWithAck("channel:data", { channelId, bytes: message.data.bytes }).then((result: unknown) => {
        if (closed) return;
        const ack = pluginPageChannelResultSchema.safeParse(result);
        port.postMessage({ type: "sent", ok: ack.success && ack.data.ok });
      }).catch(() => close()).finally(() => { sending = false; release(); });
    };
    if (active.connected) open(); else active.once("connect", open);
  }
  return { receive, dispose };
}
