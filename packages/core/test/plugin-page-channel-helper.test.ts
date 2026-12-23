import { runInNewContext } from "node:vm";
import { it, expect } from "vitest";
import { pluginPageChannelPortOpenSchema } from "@promi/protocol";
import { pluginPageChannelsHelper } from "../src/core/system/plugins/pages/channel-helper.js";

interface FrameChannel {
  send(bytes: Uint8Array): Promise<void>;
  messages: AsyncIterableIterator<Uint8Array>;
  close(): void;
}

it("transfers a private port from the injected helper, acknowledges consumption and closes without replay", async () => {
  const documentNonce = "d".repeat(43);
  const window: {
    parent: { postMessage(data: unknown, origin: string, ports: MessagePort[]): void };
    promiChannels?: { open(name: string, args?: unknown): Promise<FrameChannel> };
  } = { parent: { postMessage(data, origin, ports) {
    expect(origin).toBe("*");
    expect(data).toEqual({ type: "promi:channels.open", documentNonce, name: "example", args: { key: "one" } });
    const port = ports[0];
    if (!port) throw new Error("Expected a transferred MessagePort");
    host = port;
    host.postMessage({ type: "opened", duplex: true });
  } } };
  let host: MessagePort | undefined;
  runInNewContext(pluginPageChannelsHelper(documentNonce).replace(/^<script>|<\/script>$/gu, ""), {
    window, MessageChannel, Uint8Array, ArrayBuffer, setTimeout, clearTimeout,
  });
  if (!window.promiChannels) throw new Error("Missing injected channel API");
  const channel = await window.promiChannels.open("example", { key: "one" });
  if (!host) throw new Error("Missing host port");
  const port = host;
  const events: unknown[] = [];
  const nextHostMessage = () => new Promise<MessageEvent>(resolve => port.addEventListener("message", resolve, { once: true }));
  port.onmessage = ({ data }) => { events.push(data); };
  try {
    const bytes = Uint8Array.of(0, 255, 27);
    const message = nextHostMessage();
    const sent = channel.send(bytes);
    await expect(channel.send(bytes)).rejects.toThrow("previous channel frame");
    const event = await message;
    expect(event.data.type).toBe("data");
    expect(new Uint8Array(event.data.bytes)).toEqual(bytes);
    port.postMessage({ type: "sent", ok: true });
    await sent;

    port.postMessage({ type: "data", bytes: new Uint8Array(bytes).buffer });
    const read = await channel.messages.next();
    expect(read).toEqual({ done: false, value: bytes });
    expect(events).toHaveLength(1);
    const acknowledgement = nextHostMessage();
    const waiting = channel.messages.next();
    expect((await acknowledgement).data).toEqual({ type: "consumed" });
    const closed = nextHostMessage();
    channel.close();
    expect((await closed).data).toEqual({ type: "close" });
    expect(await waiting).toEqual({ done: true, value: undefined });
    await expect(channel.send(bytes)).rejects.toThrow("cannot send");
  } finally { channel.close(); port.close(); }
});

it("bounds sparse and cyclic iframe arguments before recursively validating JSON", () => {
  const open = { type: "promi:channels.open", documentNonce: "d".repeat(43), name: "sample" };
  const sparse = Array<unknown>(1_000_000);
  const cyclic: { next?: unknown } = {}; cyclic.next = cyclic;
  expect(pluginPageChannelPortOpenSchema.safeParse({ ...open, args: sparse }).success).toBe(false);
  expect(pluginPageChannelPortOpenSchema.safeParse({ ...open, args: cyclic }).success).toBe(false);
  expect(pluginPageChannelPortOpenSchema.safeParse({ ...open, args: { output: [1, "ok"] } }).success).toBe(true);
});
