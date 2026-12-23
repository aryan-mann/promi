import { deflateRawSync } from "node:zlib";
import { webSocketLink } from "@earendil-works/chord";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

// Exercises the published Chord WebSocket adapter, not an imitation of its parser.
// The maintained patch must reject both packing representations before inflation.
describe("untrusted Chord WebSocket payloads", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of cleanups.splice(0).reverse()) await close();
  });

  async function connection() {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 256 * 1024 });
    cleanups.push(async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected an ephemeral TCP listener");
    const accepted = new Promise<WebSocket>((resolve) => server.once("connection", (socket) => resolve(socket)));
    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    client.on("error", () => { /* teardown observes closure rather than unhandled socket errors */ });
    const socket = await accepted;
    await new Promise<void>((resolve, reject) => {
      if (client.readyState === WebSocket.OPEN) return resolve();
      client.once("open", resolve);
      client.once("error", reject);
    });
    const link = webSocketLink(socket, { compress: false, acceptPacked: false });
    return { client, link };
  }

  it("delivers ordinary text frames", async () => {
    const { client, link } = await connection();
    const received = new Promise<string>((resolve) => link.receive((frame) => resolve(frame.t)));
    client.send(JSON.stringify({ t: "ping" }));
    expect(await received).toBe("ping");
    expect(link.closed).toBe(false);
  });

  it("rejects packed arguments disguised as a text frame", async () => {
    const { client, link } = await connection();
    let delivered = 0;
    link.receive(() => { delivered += 1; });
    const closed = new Promise<void>((resolve) => link.onClose(() => resolve()));
    const packed = deflateRawSync(JSON.stringify({ text: "bounded fixture" })).toString("base64");
    client.send(JSON.stringify({ t: "call", id: "fixture", hold: "fixture", member: "submit", z: ["args", packed] }));
    await closed;
    expect(delivered).toBe(0);
    expect(link.closed).toBe(true);
  });

  it("rejects binary packing before decoding the payload", async () => {
    const { client, link } = await connection();
    let delivered = 0;
    link.receive(() => { delivered += 1; });
    const closed = new Promise<void>((resolve) => link.onClose(() => resolve()));
    const envelope = Buffer.from(JSON.stringify({ t: "call", id: "fixture", hold: "fixture", member: "submit", z: "args" }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(envelope.length);
    client.send(Buffer.concat([length, envelope, deflateRawSync(JSON.stringify({ text: "bounded fixture" }))]));
    await closed;
    expect(delivered).toBe(0);
    expect(link.closed).toBe(true);
  });
});
