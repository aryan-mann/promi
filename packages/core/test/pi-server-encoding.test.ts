import { createHost, hostNamed, method, remote, webSocketLink, type Link, type WebSocketLike } from "@earendil-works/chord";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { ChordStateMirror } from "../src/core/transport/chord-state.js";
import { replicatedState } from "@earendil-works/chord";
import { boundedWebSocket, MAX_INCOMING_FRAME_BYTES, MAX_PENDING_BYTES } from "../src/core/transport/websocket-listener.js";

const LONE_SURROGATE = "\ud83d";
const Result = Type.Object({ text: Type.String() });
const WireFault = remote("test.promi.encoding-fault", {
  version: 1, input: Type.Object({ key: Type.String() }), host: hostNamed("server"),
  variants: { default: { state: { state: Result }, methods: { read: method(undefined, Result) } } },
});
const Encoding = remote("test.promi.encoding", {
  version: 1, input: Type.Object({ failSnapshot: Type.Boolean() }), host: hostNamed("server"),
  variants: { default: { state: { state: Result }, methods: { read: method(undefined, Result) } } },
});

// The old Pi binary codec refused lone surrogates. Chord's JSON wire can represent them;
// do not retain that obsolete error expectation. Request isolation and resource cleanup remain.
describe("Chord response encoding and failed acquisition cleanup", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

  async function connected() {
    const server = createHost({ name: "server", self: {} });
    const client = createHost({ kind: "client", self: {} });
    const closed = vi.fn();
    let result: { text: string } = { text: `shell ${LONE_SURROGATE}` };
    server.serve(Encoding, (input, _principal, self) => {
      const resource = self.resource("state", {
        version: 1,
        open: () => new ChordStateMirror(replicatedState({ text: `open${LONE_SURROGATE}` }), (error) => { throw error; }),
        close: (state) => { state.close(); closed(); },
      });
      // Fail after one real resource has been acquired, as a snapshot preparation failure
      // would. Chord must retire the acquired resource instead of poisoning the connection.
      self.resource("snapshot-check", { version: 1, deps: [resource], open: () => {
        if (input.failSnapshot) throw new Error("Snapshot unavailable");
        return true;
      } });
      return { variant: "default", state: {
        get value() { return resource.value.value; },
        subscribe: (listener) => resource.value.subscribe(listener),
        events: (listener) => resource.value.events(listener),
      }, read: async () => result };
    });
    const sockets = new WebSocketServer({ host: "127.0.0.1", port: 0,
      maxPayload: MAX_INCOMING_FRAME_BYTES, perMessageDeflate: false });
    cleanups.push(async () => {
      await client.close(); await server.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
    });
    sockets.on("connection", (socket) => {
      socket.on("error", () => socket.terminate());
      server.accept(webSocketLink(boundedWebSocket(socket), { compress: false, acceptPacked: false }),
        { principal: {}, kind: "client" });
    });
    await new Promise<void>((resolve, reject) => { sockets.once("listening", resolve); sockets.once("error", reject); });
    const address = sockets.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
    socket.on("error", () => {});
    const link = webSocketLink(socket, { compress: false, acceptPacked: false });
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    client.connect(link, { principal: {} });
    return { client, link, closed, setResult: (next: { text: string }) => { result = next; } };
  }

  it("round-trips lone surrogates in snapshots and method responses without reconnecting", async () => {
    const { client, link, setResult } = await connected();
    const ref = await client.get(Encoding, { failSnapshot: false });
    expect(ref.state.value.text).toBe(`open${LONE_SURROGATE}`);
    expect(await ref.read()).toEqual({ text: `shell ${LONE_SURROGATE}` });
    setResult({ text: "shell 🐚" });
    expect(await ref.read()).toEqual({ text: "shell 🐚" });
    expect(link.closed).toBe(false);
    ref.release();
  });

  it("isolates a response preparation failure and permits the next call", async () => {
    const { client, link, setResult } = await connected();
    const ref = await client.get(Encoding, { failSnapshot: false });
    // A structurally typed result whose property cannot be read: no unsafe type cast,
    // surrogate payload substitution, or fake service transport is involved.
    setResult({ get text(): string { throw new Error("Cannot prepare response"); } });
    await expect(ref.read()).rejects.toThrow();
    expect(link.closed).toBe(false);
    setResult({ text: "retry" });
    expect(await ref.read()).toEqual({ text: "retry" });
    ref.release();
  });

  // Exercise the REAL packMessage -> JSON.stringify -> non-enumerable toJSON path.
  // TypeBox sees a valid {text:string}; no fake transport error or pre-send validator
  // stands in for the serializer failure. The hook is intentionally a host bug.
  function poisoned(failure: Error, serialized: () => void): { text: string } {
    return Object.defineProperty({ text: "valid schema value" }, "toJSON", {
      enumerable: false, value: () => { serialized(); throw failure; },
    });
  }

  async function encodingPeers(options: { throwReporter?: boolean; failFallback?: boolean; throwCloseCallback?: boolean; maxOutgoingFrameBytes?: number } = {}) {
    const reports: unknown[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    const server = createHost({ name: "server", self: {}, onError: (error) => {
      reports.push(error);
      if (options.throwReporter) throw new Error("diagnostic callback failed");
    } });
    const results = new Map<string, { text: string }>();
    const snapshots = new Map<string, { text: string }>();
    const released: string[] = [];
    const subscribed = new Set<string>();
    server.serve(WireFault, (input, _principal, self) => {
      const resource = self.resource("state", { version: 1,
        open: () => {
          const value = snapshots.get(input.key) ?? { text: "snapshot" };
          return new ChordStateMirror({ value, subscribe(listener) {
            subscribed.add(input.key); listener(value);
            return () => { subscribed.delete(input.key); };
          } }, (error) => { throw error; });
        },
        close: (mirror) => { mirror.close(); released.push(input.key); },
      });
      return { variant: "default", state: {
        get value() { return resource.value.value; },
        subscribe: (listener) => resource.value.subscribe(listener),
        events: (listener) => resource.value.events(listener),
      }, read: async () => results.get(input.key) ?? { text: "healthy" } };
    });
    const sockets = new WebSocketServer({ host: "127.0.0.1", port: 0,
      maxPayload: MAX_INCOMING_FRAME_BYTES, perMessageDeflate: false });
    const peers: Array<{ client: { close(): Promise<void> }; link: Link }> = [];
    const serverLinks: Link[] = [];
    const serverSockets: WebSocket[] = [];
    const wires: string[] = [];
    const closeCallbacks = vi.fn();
    cleanups.push(async () => {
      try {
        for (const peer of peers) await peer.client.close();
        await server.close();
        for (const socket of sockets.clients) socket.terminate();
        await new Promise<void>((resolve) => sockets.close(() => resolve()));
      } finally { process.off("unhandledRejection", onUnhandled); }
    });
    sockets.on("connection", (socket) => {
      socket.on("error", () => socket.terminate());
      serverSockets.push(socket);
      const bounded = boundedWebSocket(socket);
      const wireSocket: WebSocketLike = {
        get readyState() { return bounded.readyState; },
        addEventListener: bounded.addEventListener.bind(bounded),
        close: (code, reason) => bounded.close(code, reason),
        send(data) {
          if (typeof data === "string") {
            wires.push(data);
            // A separate transport failure while attempting the safe error reply.
            // The triggering error remains a real serialization failure above.
            if (options.failFallback && data.includes('"unencodable_response"'))
              throw new Error("private fallback transport failure");
          }
          bounded.send(data);
        },
      };
      const link = webSocketLink(wireSocket, {
        acceptPacked: false, compress: false, maxOutgoingFrameBytes: options.maxOutgoingFrameBytes,
      });
      serverLinks.push(link);
      if (options.throwCloseCallback) link.onClose(() => { throw new Error("private close callback failure"); });
      link.onClose(() => closeCallbacks());
      server.accept(link, { principal: {}, kind: "client" });
    });
    await new Promise<void>((resolve, reject) => { sockets.once("listening", resolve); sockets.once("error", reject); });
    const address = sockets.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const port = address.port;
    async function peer() {
      const client = createHost({ kind: "client", self: {} });
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      socket.on("error", () => {});
      const link = webSocketLink(socket, { compress: false, acceptPacked: false });
      await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
      client.connect(link, { principal: {} });
      peers.push({ client, link });
      return { client, link };
    }
    async function assertQuiet() {
      // Allow Node to deliver any orphan result-continuation rejection, without timers.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    }
    return { peer, results, snapshots, released, subscribed, reports, wires, serverLinks, serverSockets, closeCallbacks, assertQuiet };
  }

  it.each([false, true])("isolates a real result serialization failure, reports once, and keeps both peers usable (throwing reporter: %s)", async (throwReporter) => {
    const fixture = await encodingPeers({ throwReporter });
    const a = await fixture.peer(); const b = await fixture.peer();
    const first = await a.client.get(WireFault, { key: "a" });
    const second = await b.client.get(WireFault, { key: "b" });
    const failure = new Error("credential=secret-token /private/encoding/profile");
    const serialized = vi.fn();
    fixture.results.set("a", poisoned(failure, serialized));
    await expect(first.read()).rejects.toThrow("unencodable_response");
    expect(serialized).toHaveBeenCalledTimes(1);
    expect(fixture.reports).toHaveLength(1);
    expect(fixture.reports[0]).toMatchObject({ name: "FrameEncodingError", cause: failure });
    expect(a.link.closed).toBe(false); expect(b.link.closed).toBe(false);
    fixture.results.set("a", { text: "retry" });
    expect(await first.read()).toEqual({ text: "retry" });
    expect(await second.read()).toEqual({ text: "healthy" });
    expect(fixture.wires.join("\n")).not.toContain("secret-token");
    expect(fixture.wires.join("\n")).not.toContain("/private/");
    expect(fixture.wires.join("\n")).not.toContain("diagnostic callback failed");
    await fixture.assertQuiet();
    first.release(); second.release();
    await a.client.close(); await b.client.close();
    await vi.waitFor(() => expect(fixture.subscribed.size).toBe(0));
    expect(fixture.released.sort()).toEqual(["a", "b"]);
  });

  it("rejects oversized valid JSON results locally and preserves both peers and their resources", async () => {
    const fixture = await encodingPeers({ maxOutgoingFrameBytes: 1024 });
    const a = await fixture.peer(); const b = await fixture.peer();
    const first = await a.client.get(WireFault, { key: "large" });
    const second = await b.client.get(WireFault, { key: "other" });
    // Fewer than 1024 UTF-16 code units, but over 1024 UTF-8 bytes even before the envelope.
    fixture.results.set("large", { text: "🐚".repeat(300) });
    await expect(first.read()).rejects.toThrow("unencodable_response");
    expect(fixture.reports).toHaveLength(1);
    expect(fixture.reports[0]).toMatchObject({ name: "FrameEncodingError" });
    expect(fixture.wires.every((wire) => Buffer.byteLength(wire, "utf8") <= 1024)).toBe(true);
    expect(fixture.wires.join("\n")).not.toContain("🐚");
    expect(a.link.closed).toBe(false); expect(b.link.closed).toBe(false);
    expect(fixture.released).toEqual([]);
    fixture.results.set("large", { text: "retry" });
    expect(await first.read()).toEqual({ text: "retry" });
    expect(await second.read()).toEqual({ text: "healthy" });
    await fixture.assertQuiet();
    first.release(); second.release();
    await a.client.close(); await b.client.close();
    await vi.waitFor(() => expect(fixture.subscribed.size).toBe(0));
    expect(fixture.released.sort()).toEqual(["large", "other"]);
  });

  it("releases an oversized valid JSON initial snapshot hold and permits same-peer retry", async () => {
    const fixture = await encodingPeers({ maxOutgoingFrameBytes: 1024 });
    const a = await fixture.peer(); const b = await fixture.peer();
    const other = await b.client.get(WireFault, { key: "other" });
    fixture.snapshots.set("large", { text: "🐚".repeat(300) });
    await expect(a.client.get(WireFault, { key: "large" })).rejects.toThrow("unencodable_response");
    expect(fixture.reports).toHaveLength(1);
    expect(fixture.reports[0]).toMatchObject({ name: "FrameEncodingError" });
    await vi.waitFor(() => expect(fixture.released).toEqual(["large"]));
    expect(fixture.subscribed.has("large")).toBe(false);
    expect(fixture.subscribed.has("other")).toBe(true);
    expect(fixture.wires.every((wire) => Buffer.byteLength(wire, "utf8") <= 1024)).toBe(true);
    expect(a.link.closed).toBe(false); expect(b.link.closed).toBe(false);
    fixture.snapshots.delete("large");
    const retry = await a.client.get(WireFault, { key: "large" });
    expect(retry.state.value).toEqual({ text: "snapshot" });
    expect(await retry.read()).toEqual({ text: "healthy" });
    expect(await other.read()).toEqual({ text: "healthy" });
    await fixture.assertQuiet();
    retry.release(); other.release();
    await a.client.close(); await b.client.close();
    await vi.waitFor(() => expect(fixture.subscribed.size).toBe(0));
    expect(fixture.released.sort()).toEqual(["large", "large", "other"]);
  });

  it("rejects a payload erased by toJSON instead of transmitting invalid JSON", async () => {
    const fixture = await encodingPeers();
    const { client, link } = await fixture.peer();
    const ref = await client.get(WireFault, { key: "erased" });
    const serialized = vi.fn(() => undefined);
    fixture.results.set("erased", Object.defineProperty({ text: "valid schema value" }, "toJSON", {
      enumerable: false, value: serialized,
    }));
    await expect(ref.read()).rejects.toThrow("unencodable_response");
    expect(serialized).toHaveBeenCalledTimes(1);
    expect(fixture.reports).toHaveLength(1);
    expect(link.closed).toBe(false);
    for (const frame of fixture.wires) expect(() => JSON.parse(frame)).not.toThrow();
    fixture.results.delete("erased");
    expect(await ref.read()).toEqual({ text: "healthy" });
    await fixture.assertQuiet();
    ref.release();
  });

  it("releases a genuinely unencodable snapshot hold, preserves other holds, and permits retry", async () => {
    const fixture = await encodingPeers({ throwReporter: true });
    const a = await fixture.peer(); const b = await fixture.peer();
    const other = await b.client.get(WireFault, { key: "other" });
    const serialized = vi.fn();
    const failure = new Error("private snapshot secret-token");
    fixture.snapshots.set("broken", poisoned(failure, serialized));
    await expect(a.client.get(WireFault, { key: "broken" })).rejects.toThrow("unencodable_response");
    expect(serialized).toHaveBeenCalledTimes(1);
    expect(fixture.reports).toHaveLength(1);
    await vi.waitFor(() => expect(fixture.released).toEqual(["broken"]));
    expect(fixture.subscribed.has("broken")).toBe(false);
    expect(a.link.closed).toBe(false); expect(b.link.closed).toBe(false);
    fixture.snapshots.delete("broken");
    const retry = await a.client.get(WireFault, { key: "broken" });
    expect(retry.state.value).toEqual({ text: "snapshot" });
    expect(await retry.read()).toEqual({ text: "healthy" });
    expect(await other.read()).toEqual({ text: "healthy" });
    expect(fixture.wires.join("\n")).not.toContain("secret-token");
    await fixture.assertQuiet();
    retry.release(); other.release();
  });

  it("fences only the failed peer when its safe error reply cannot be sent, and runs every close callback", async () => {
    const fixture = await encodingPeers({ throwReporter: true, failFallback: true, throwCloseCallback: true });
    const a = await fixture.peer(); const b = await fixture.peer();
    const first = await a.client.get(WireFault, { key: "broken" });
    const second = await b.client.get(WireFault, { key: "healthy" });
    const serialized = vi.fn();
    fixture.results.set("broken", poisoned(new Error("private encoding secret-token"), serialized));
    await expect(first.read()).rejects.toThrow();
    await vi.waitFor(() => expect(a.link.closed).toBe(true));
    await vi.waitFor(() => expect(fixture.released).toContain("broken"));
    expect(fixture.subscribed.has("broken")).toBe(false);
    expect(fixture.subscribed.has("healthy")).toBe(true);
    expect(b.link.closed).toBe(false);
    expect(await second.read()).toEqual({ text: "healthy" });
    expect(serialized).toHaveBeenCalledTimes(1);
    expect(fixture.reports).toHaveLength(1);
    expect(fixture.closeCallbacks).toHaveBeenCalledTimes(1);
    const failedLink = fixture.serverLinks[0];
    expect(failedLink?.closed).toBe(true);
    expect(() => failedLink?.onClose(() => { throw new Error("late close callback"); })).not.toThrow();
    expect(fixture.wires.join("\n")).not.toContain("secret-token");
    expect(fixture.wires.join("\n")).not.toContain("private fallback");
    expect(fixture.wires.join("\n")).not.toContain("private close");
    await fixture.assertQuiet();
    first.release(); second.release();
  });

  it("still terminates only the congested transport and releases its holds rather than reporting an encoding error", async () => {
    const fixture = await encodingPeers({ maxOutgoingFrameBytes: 1024 });
    const a = await fixture.peer(); const b = await fixture.peer();
    const first = await a.client.get(WireFault, { key: "congested" });
    const second = await b.client.get(WireFault, { key: "healthy" });
    const socket = fixture.serverSockets[0];
    if (!socket) throw new Error("Expected server socket");
    // Deterministically model a full transport queue; sends and termination still use
    // the real ws socket and production boundedWebSocket, not an encoding-error stub.
    Object.defineProperty(socket, "bufferedAmount", { configurable: true, get: () => MAX_PENDING_BYTES });
    await expect(first.read()).rejects.toThrow();
    await vi.waitFor(() => expect(a.link.closed).toBe(true));
    await vi.waitFor(() => expect(fixture.released).toContain("congested"));
    expect(fixture.subscribed.has("congested")).toBe(false);
    expect(fixture.reports).toEqual([]);
    expect(fixture.wires.join("\n")).not.toContain("unencodable_response");
    expect(b.link.closed).toBe(false);
    expect(await second.read()).toEqual({ text: "healthy" });
    await fixture.assertQuiet();
    first.release(); second.release();
  });

  it("releases acquired resources after snapshot preparation fails and permits a fresh hold", async () => {
    const { client, link, closed } = await connected();
    await expect(client.get(Encoding, { failSnapshot: true })).rejects.toThrow("Snapshot unavailable");
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(link.closed).toBe(false);
    const ref = await client.get(Encoding, { failSnapshot: false });
    expect(ref.state.value.text).toBe(`open${LONE_SURROGATE}`);
    ref.release();
    await client.close();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(2));
  });
});
